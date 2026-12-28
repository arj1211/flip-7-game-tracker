/**
 * Online multiplayer transport: relayed MQTT over secure WebSockets.
 *
 * Why not WebRTC: peer-to-peer data channels need NAT traversal, and
 * free TURN relays proved unreliable — guests in other households timed
 * out joining. MQTT pub/sub through a public broker needs only an
 * outbound WSS connection from each browser, which works across
 * households/NATs with no traversal. The host stays authoritative
 * (protocol.ts); the broker only relays small JSON envelopes.
 *
 * Topics (room code is the only secret — casual play):
 *   flip7/v1/<CODE>/to-host                 guests -> host (envelope.from = guest id)
 *   flip7/v1/<CODE>/to-guest/<guestId>      host -> one guest
 *   flip7/v1/<CODE>/host-presence           retained online/offline (+ host LWT)
 *   flip7/v1/<CODE>/guest-presence/<id>     guest online/offline (+ guest LWT)
 *
 * Host and guest must land on the same broker: the host takes the first
 * broker that connects (and where the code is free); the guest cycles
 * the broker list, sending its join on each, until the host welcomes it.
 */

import mqtt from 'mqtt'
import { isMessage, type Message, type TransportConnection } from './protocol'

export const MQTT_BROKERS = [
  // Port-443 brokers first: many networks/proxies block outbound WSS to
  // nonstandard ports (8084/8884), but 443 looks like ordinary HTTPS.
  // Verified live 2026-12-28 (round-trip + retained + LWT): Coreflux
  // anonymous, Shiftr with its public shared credentials.
  'wss://iot.coreflux.cloud:443/mqtt',
  'wss://public:public@public.cloud.shiftr.io:443/mqtt',
  // Nonstandard-port fallbacks (proven from unrestricted networks).
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
] as const

const TOPIC_PREFIX = 'flip7/v1'
const QOS = 1 as const

export const topicsFor = (code: string) => {
  const base = `${TOPIC_PREFIX}/${code.toUpperCase()}`
  return {
    toHost: `${base}/to-host`,
    toGuest: (guestId: string) => `${base}/to-guest/${guestId}`,
    hostPresence: `${base}/host-presence`,
    guestPresence: (guestId: string) => `${base}/guest-presence/${guestId}`,
    guestPresenceWildcard: `${base}/guest-presence/+`,
  }
}

type Envelope =
  | { v: 1; from: string; kind: 'msg'; body: Message }
  | { v: 1; from: string; kind: 'leave' }
  | { v: 1; from: string; kind: 'presence'; state: 'online' | 'offline' }

const encode = (envelope: Envelope) => JSON.stringify(envelope)

function decode(raw: string): Envelope | null {
  try {
    const value = JSON.parse(raw) as Envelope
    if (value?.v !== 1 || typeof value.from !== 'string') return null
    if (value.kind === 'msg' && !isMessage(value.body)) return null
    if (value.kind !== 'msg' && value.kind !== 'leave' && value.kind !== 'presence') return null
    return value
  } catch {
    return null
  }
}

const randomId = () =>
  Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6)

/** Minimal structural subset of an mqtt.js client (mockable in tests). */
export interface MqttClientLike {
  on(event: 'connect', handler: () => void): unknown
  on(event: 'message', handler: (topic: string, payload: { toString(): string }) => void): unknown
  on(event: 'error' | 'close' | 'offline', handler: (err?: Error) => void): unknown
  subscribe(topic: string, options: { qos: typeof QOS }, callback?: (err?: Error | null) => void): unknown
  publish(
    topic: string,
    payload: string,
    options: { qos: typeof QOS; retain?: boolean },
    callback?: (err?: Error | null) => void,
  ): unknown
  end(force?: boolean, callback?: () => void): unknown
}

export interface MqttConnectOptions {
  clientId: string
  clean: boolean
  connectTimeout: number
  reconnectPeriod: number
  keepalive: number
  will?: { topic: string; payload: string; qos: typeof QOS; retain: boolean }
}

export type MqttConnectFn = (url: string, options: MqttConnectOptions) => MqttClientLike

const defaultConnect: MqttConnectFn = (url, options) =>
  mqtt.connect(url, options) as unknown as MqttClientLike

export interface TransportOptions {
  brokers?: readonly string[]
  connectFn?: MqttConnectFn
  /** Per-broker connect timeout. */
  connectTimeoutMs?: number
  /** Guest: wait for welcome per broker before trying the next. */
  joinTimeoutMs?: number
  /** Host: how long to listen for an existing host presence. */
  collisionWaitMs?: number
}

export class RoomTakenError extends Error {}
export class BrokerUnreachableError extends Error {}
export class RoomNotFoundError extends Error {}

function connectOnce(
  url: string,
  options: MqttConnectOptions,
  connectFn: MqttConnectFn,
  timeoutMs: number,
): Promise<MqttClientLike> {
  return new Promise((resolve, reject) => {
    const client = connectFn(url, options)
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        client.end(true)
      } catch {
        /* already gone */
      }
      reject(new Error(`Timed out connecting to ${url}`))
    }, timeoutMs)
    client.on('connect', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(client)
    })
    client.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        client.end(true)
      } catch {
        /* already gone */
      }
      reject(err ?? new Error(`Could not connect to ${url}`))
    })
  })
}

function publishAsync(
  client: MqttClientLike,
  topic: string,
  payload: string,
  retain = false,
): Promise<void> {
  return new Promise((resolve) => {
    client.publish(topic, payload, { qos: QOS, retain }, () => resolve())
  })
}

function subscribeAsync(client: MqttClientLike, topic: string): Promise<void> {
  return new Promise((resolve, reject) => {
    client.subscribe(topic, { qos: QOS }, (err) => (err ? reject(err) : resolve()))
  })
}

/* ------------------------------------------------------------------ host */

export interface MqttHostTransport {
  brokerUrl: string
  /** Fires once per guest, with a TransportConnection to attach to HostSession. */
  onGuestConnection(handler: (connection: TransportConnection) => void): void
  close(): void
}

class HostGuestConnection implements TransportConnection {
  private messageHandlers: ((message: Message) => void)[] = []
  private closeHandlers: (() => void)[] = []
  private closed = false

  private readonly guestId: string
  private readonly sendEnvelope: (guestId: string, envelope: Envelope) => void
  private readonly forget: (guestId: string) => void

  constructor(
    guestId: string,
    sendEnvelope: (guestId: string, envelope: Envelope) => void,
    forget: (guestId: string) => void,
  ) {
    this.guestId = guestId
    this.sendEnvelope = sendEnvelope
    this.forget = forget
  }

  send(message: Message): void {
    if (this.closed) return
    this.sendEnvelope(this.guestId, { v: 1, from: 'host', kind: 'msg', body: message })
  }

  onMessage(handler: (message: Message) => void): void {
    this.messageHandlers.push(handler)
  }

  onClose(handler: () => void): void {
    this.closeHandlers.push(handler)
  }

  /** Host-initiated close (room ending): guests learn via host presence. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.forget(this.guestId)
  }

  deliver(message: Message): void {
    if (this.closed) return
    for (const handler of this.messageHandlers) handler(message)
  }

  /** Guest left or dropped (leave envelope, presence offline, or LWT). */
  remoteClosed(): void {
    if (this.closed) return
    this.closed = true
    this.forget(this.guestId)
    for (const handler of this.closeHandlers) handler()
  }
}

/**
 * Claim a room code on the first reachable broker. Throws RoomTakenError
 * if a live host already holds the code on every reachable broker, or
 * BrokerUnreachableError if no broker connects at all.
 */
export async function createHostTransport(
  code: string,
  options: TransportOptions = {},
): Promise<MqttHostTransport> {
  const brokers = options.brokers ?? MQTT_BROKERS
  const connectFn = options.connectFn ?? defaultConnect
  const connectTimeoutMs = options.connectTimeoutMs ?? 6000
  const collisionWaitMs = options.collisionWaitMs ?? 900
  const topics = topicsFor(code)
  const hostId = `host-${randomId()}`

  let reachedAnyBroker = false
  let lastError: Error | null = null

  for (const url of brokers) {
    let client: MqttClientLike
    try {
      client = await connectOnce(
        url,
        {
          clientId: `flip7-${randomId()}`,
          clean: true,
          connectTimeout: connectTimeoutMs,
          reconnectPeriod: 2000,
          keepalive: 30,
          will: {
            topic: topics.hostPresence,
            payload: encode({ v: 1, from: hostId, kind: 'presence', state: 'offline' }),
            qos: QOS,
            retain: true,
          },
        },
        connectFn,
        connectTimeoutMs,
      )
    } catch (err) {
      lastError = err as Error
      continue
    }
    reachedAnyBroker = true

    // Collision check: a retained "online" presence from another host
    // means the code is taken on this broker.
    const taken = await new Promise<boolean>((resolve) => {
      let done = false
      const finish = (value: boolean) => {
        if (!done) {
          done = true
          resolve(value)
        }
      }
      client.on('message', (topic, payload) => {
        if (topic !== topics.hostPresence) return
        const envelope = decode(payload.toString())
        if (envelope?.kind === 'presence' && envelope.state === 'online' && envelope.from !== hostId) {
          finish(true)
        }
      })
      void subscribeAsync(client, topics.hostPresence)
        .then(() => setTimeout(() => finish(false), collisionWaitMs))
        .catch(() => finish(false))
    })
    if (taken) {
      client.end(true)
      continue
    }

    // Claim the room and wire up guest routing.
    const connections = new Map<string, HostGuestConnection>()
    let guestHandler: ((connection: TransportConnection) => void) | null = null
    let closed = false

    const sendEnvelope = (guestId: string, envelope: Envelope) => {
      void publishAsync(client, topics.toGuest(guestId), encode(envelope))
    }
    const connectionFor = (guestId: string): HostGuestConnection => {
      let connection = connections.get(guestId)
      if (!connection) {
        connection = new HostGuestConnection(guestId, sendEnvelope, (id) =>
          connections.delete(id),
        )
        connections.set(guestId, connection)
        guestHandler?.(connection)
      }
      return connection
    }

    client.on('message', (topic, payload) => {
      if (closed) return
      const envelope = decode(payload.toString())
      if (!envelope) return
      if (topic === topics.toHost) {
        if (envelope.kind === 'msg') connectionFor(envelope.from).deliver(envelope.body)
        else if (envelope.kind === 'leave') connections.get(envelope.from)?.remoteClosed()
      } else if (topic.startsWith(`${topics.guestPresence('')}`)) {
        if (envelope.kind === 'presence' && envelope.state === 'offline') {
          connections.get(envelope.from)?.remoteClosed()
        }
      }
    })

    await subscribeAsync(client, topics.toHost)
    await subscribeAsync(client, topics.guestPresenceWildcard)
    await publishAsync(
      client,
      topics.hostPresence,
      encode({ v: 1, from: hostId, kind: 'presence', state: 'online' }),
      true,
    )

    return {
      brokerUrl: url,
      onGuestConnection(handler) {
        guestHandler = handler
      },
      close() {
        if (closed) return
        closed = true
        // Explicit offline presence (retained) so guests see host-left
        // immediately and the code frees up; then disconnect cleanly
        // (which also suppresses the LWT — same payload anyway).
        void publishAsync(
          client,
          topics.hostPresence,
          encode({ v: 1, from: hostId, kind: 'presence', state: 'offline' }),
          true,
        ).then(() => client.end(false))
        for (const connection of [...connections.values()]) connection.close()
        connections.clear()
      },
    }
  }

  if (reachedAnyBroker) throw new RoomTakenError(`Room ${code} is already hosted.`)
  throw new BrokerUnreachableError(
    `Could not reach any relay broker.${lastError ? ` (${lastError.message})` : ''}`,
  )
}

/* ----------------------------------------------------------------- guest */

export interface MqttGuestTransport {
  connection: TransportConnection
  /** Resolves with the broker that welcomed us; rejects RoomNotFound/BrokerUnreachable. */
  joined: Promise<{ brokerUrl: string }>
  close(): void
}

/**
 * Join a room, cycling brokers until the host welcomes us. The returned
 * connection is a stable facade: GuestSession sends its join through it,
 * and the facade re-sends that join on each broker attempt.
 */
export function createGuestTransport(
  code: string,
  options: TransportOptions = {},
): MqttGuestTransport {
  const brokers = options.brokers ?? MQTT_BROKERS
  const connectFn = options.connectFn ?? defaultConnect
  const connectTimeoutMs = options.connectTimeoutMs ?? 6000
  const joinTimeoutMs = options.joinTimeoutMs ?? 6000
  const topics = topicsFor(code)
  const guestId = `guest-${randomId()}`

  const messageHandlers: ((message: Message) => void)[] = []
  const closeHandlers: (() => void)[] = []
  let client: MqttClientLike | null = null
  let welcomed = false
  let closed = false
  let pendingJoin: Message | null = null
  let resolveJoined!: (value: { brokerUrl: string }) => void
  let rejectJoined!: (err: Error) => void
  const joined = new Promise<{ brokerUrl: string }>((resolve, reject) => {
    resolveJoined = resolve
    rejectJoined = reject
  })
  // Callers may attach handlers after a tick; avoid unhandled rejection noise.
  joined.catch(() => {})

  const fireClose = () => {
    if (closed) return
    closed = true
    for (const handler of closeHandlers) handler()
  }

  const connection: TransportConnection = {
    send(message) {
      if (closed) return
      if (message.type === 'join') pendingJoin = message
      if (client && welcomed) {
        void publishAsync(
          client,
          topics.toHost,
          encode({ v: 1, from: guestId, kind: 'msg', body: message }),
        )
      } else if (client && message.type === 'join') {
        void publishAsync(
          client,
          topics.toHost,
          encode({ v: 1, from: guestId, kind: 'msg', body: message }),
        )
      }
    },
    onMessage(handler) {
      messageHandlers.push(handler)
    },
    onClose(handler) {
      closeHandlers.push(handler)
    },
    close() {
      if (closed) return
      const active = client
      client = null
      if (active) {
        // Explicit leave + offline presence, then clean disconnect
        // (suppresses LWT; same effect for the host either way).
        void publishAsync(active, topics.toHost, encode({ v: 1, from: guestId, kind: 'leave' }))
          .then(() =>
            publishAsync(
              active,
              topics.guestPresence(guestId),
              encode({ v: 1, from: guestId, kind: 'presence', state: 'offline' }),
            ),
          )
          .then(() => active.end(false))
      }
      fireClose()
    },
  }

  const attempt = async (index: number, reachedAnyBroker: boolean): Promise<void> => {
    if (closed || welcomed) return
    if (index >= brokers.length) {
      rejectJoined(
        reachedAnyBroker
          ? new RoomNotFoundError(`Room ${code.toUpperCase()} not found — the host may have left.`)
          : new BrokerUnreachableError('Could not reach any relay broker.'),
      )
      return
    }
    const url = brokers[index]
    let attemptClient: MqttClientLike
    try {
      attemptClient = await connectOnce(
        url,
        {
          clientId: `flip7-${randomId()}`,
          clean: true,
          connectTimeout: connectTimeoutMs,
          reconnectPeriod: 2000,
          keepalive: 30,
          will: {
            topic: topics.guestPresence(guestId),
            payload: encode({ v: 1, from: guestId, kind: 'presence', state: 'offline' }),
            qos: QOS,
            retain: false,
          },
        },
        connectFn,
        connectTimeoutMs,
      )
    } catch {
      return attempt(index + 1, reachedAnyBroker)
    }
    if (closed) {
      attemptClient.end(true)
      return
    }
    client = attemptClient

    const joinTimer = setTimeout(() => {
      if (welcomed || closed) return
      // No host on this broker (or host on another broker): move on.
      if (client === attemptClient) client = null
      attemptClient.end(true)
      void attempt(index + 1, true)
    }, joinTimeoutMs)

    attemptClient.on('message', (topic, payload) => {
      if (closed) return
      const envelope = decode(payload.toString())
      if (!envelope) return
      if (topic === topics.toGuest(guestId) && envelope.kind === 'msg') {
        if (!welcomed && envelope.body.type === 'welcome') {
          welcomed = true
          clearTimeout(joinTimer)
          resolveJoined({ brokerUrl: url })
        }
        if (!welcomed && envelope.body.type === 'reject') {
          clearTimeout(joinTimer)
          rejectJoined(new RoomNotFoundError(envelope.body.reason))
        }
        for (const handler of messageHandlers) handler(envelope.body)
      } else if (topic === topics.hostPresence && envelope.kind === 'presence') {
        if (envelope.state === 'offline' && welcomed) {
          // Host left (clean leave or LWT).
          fireClose()
          attemptClient.end(true)
        }
      }
    })

    try {
      await subscribeAsync(attemptClient, topics.toGuest(guestId))
      await subscribeAsync(attemptClient, topics.hostPresence)
    } catch {
      clearTimeout(joinTimer)
      if (client === attemptClient) client = null
      attemptClient.end(true)
      return attempt(index + 1, true)
    }
    await publishAsync(
      attemptClient,
      topics.guestPresence(guestId),
      encode({ v: 1, from: guestId, kind: 'presence', state: 'online' }),
    )
    if (pendingJoin && !closed) {
      await publishAsync(
        attemptClient,
        topics.toHost,
        encode({ v: 1, from: guestId, kind: 'msg', body: pendingJoin }),
      )
    }
  }

  // Give GuestSession a tick to register handlers and call join() so the
  // join envelope is ready to send on the first broker attempt.
  queueMicrotask(() => void attempt(0, false))

  return {
    connection,
    joined,
    close: () => connection.close(),
  }
}
