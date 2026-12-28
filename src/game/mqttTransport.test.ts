import { describe, expect, it } from 'vitest'
import { seededRng } from './engine'
import {
  BrokerUnreachableError,
  RoomNotFoundError,
  RoomTakenError,
  createGuestTransport,
  createHostTransport,
  type MqttClientLike,
  type MqttConnectFn,
  type MqttConnectOptions,
  type TransportOptions,
} from './mqttTransport'
import { GuestSession, HostSession } from './protocol'

/**
 * In-memory fake MQTT broker: topic routing with `+` wildcards, retained
 * messages, and last-will delivery when a client drops ungracefully.
 * Each broker URL gets its own isolated FakeBroker, like the real thing.
 */
class FakeBroker {
  clients = new Set<FakeClient>()
  retained = new Map<string, string>()

  publish(from: FakeClient | null, topic: string, payload: string, retain: boolean): void {
    if (retain) {
      if (payload) this.retained.set(topic, payload)
      else this.retained.delete(topic)
    }
    for (const client of [...this.clients]) {
      if (client.matches(topic)) client.deliver(topic, payload)
    }
    void from
  }
}

class FakeClient implements MqttClientLike {
  subscriptions = new Set<string>()
  private handlers = new Map<string, ((...args: never[]) => void)[]>()
  private ended = false

  private readonly broker: FakeBroker
  readonly options: MqttConnectOptions

  constructor(broker: FakeBroker, options: MqttConnectOptions, failConnect: boolean) {
    this.broker = broker
    this.options = options
    queueMicrotask(() => {
      if (this.ended) return
      if (failConnect) {
        this.emit('error', new Error('connect failed'))
      } else {
        broker.clients.add(this)
        this.emit('connect')
      }
    })
  }

  on(event: string, handler: (...args: never[]) => void): this {
    const list = this.handlers.get(event) ?? []
    list.push(handler)
    this.handlers.set(event, list)
    return this
  }

  private emit(event: string, ...args: unknown[]): void {
    for (const handler of this.handlers.get(event) ?? []) {
      ;(handler as (...a: unknown[]) => void)(...args)
    }
  }

  matches(topic: string): boolean {
    for (const sub of this.subscriptions) {
      const subParts = sub.split('/')
      const topicParts = topic.split('/')
      if (subParts.length !== topicParts.length) continue
      if (subParts.every((part, i) => part === '+' || part === topicParts[i])) return true
    }
    return false
  }

  deliver(topic: string, payload: string): void {
    if (this.ended) return
    queueMicrotask(() => {
      if (!this.ended) this.emit('message', topic, Buffer.from(payload))
    })
  }

  subscribe(topic: string, _options: { qos: 1 }, callback?: (err?: Error | null) => void): this {
    this.subscriptions.add(topic)
    for (const [retainedTopic, payload] of this.broker.retained) {
      if (this.matches(retainedTopic)) this.deliver(retainedTopic, payload)
    }
    queueMicrotask(() => callback?.(null))
    return this
  }

  publish(
    topic: string,
    payload: string,
    options: { qos: 1; retain?: boolean },
    callback?: (err?: Error | null) => void,
  ): this {
    if (!this.ended) this.broker.publish(this, topic, payload, options.retain ?? false)
    queueMicrotask(() => callback?.(null))
    return this
  }

  end(force?: boolean, callback?: () => void): this {
    if (this.ended) return this
    this.ended = true
    this.broker.clients.delete(this)
    if (force && this.options.will) {
      // Ungraceful disconnect: broker publishes the last will.
      this.broker.publish(null, this.options.will.topic, this.options.will.payload, this.options.will.retain)
    }
    queueMicrotask(() => callback?.())
    return this
  }

  /** Simulate a network drop: will fires, close event emits. */
  drop(): void {
    if (this.ended) return
    this.ended = true
    this.broker.clients.delete(this)
    if (this.options.will) {
      this.broker.publish(null, this.options.will.topic, this.options.will.payload, this.options.will.retain)
    }
    this.emit('close')
  }
}

function makeNetwork(failUrls: string[] = []) {
  const brokers = new Map<string, FakeBroker>()
  const clients: { url: string; client: FakeClient }[] = []
  const connectFn: MqttConnectFn = (url, options) => {
    if (!brokers.has(url)) brokers.set(url, new FakeBroker())
    const client = new FakeClient(brokers.get(url)!, options, failUrls.includes(url))
    clients.push({ url, client })
    return client
  }
  return { connectFn, clients, brokers }
}

const BROKER_A = 'wss://a.example/mqtt'
const BROKER_B = 'wss://b.example/mqtt'

function opts(connectFn: MqttConnectFn, brokers: string[] = [BROKER_A]): TransportOptions {
  return { brokers, connectFn, connectTimeoutMs: 500, joinTimeoutMs: 400, collisionWaitMs: 10 }
}

const flush = async (times = 6) => {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 5))
}

async function hostWithSession(connectFn: MqttConnectFn, code = 'ROOM1', brokers = [BROKER_A]) {
  const transport = await createHostTransport(code, opts(connectFn, brokers))
  const host = new HostSession({ roomCode: code, hostName: 'Host', rng: seededRng(7) })
  transport.onGuestConnection((connection) => host.attach(connection))
  return { transport, host }
}

function guestJoining(connectFn: MqttConnectFn, name: string, code = 'ROOM1', brokers = [BROKER_A]) {
  const transport = createGuestTransport(code, opts(connectFn, brokers))
  const guest = new GuestSession(transport.connection, { name })
  guest.join()
  return { transport, guest }
}

describe('MQTT transport over fake broker', () => {
  it('host + 2 guests: lobby sync, game flow, identical public state', async () => {
    const { connectFn } = makeNetwork()
    const { transport: hostTransport, host } = await hostWithSession(connectFn)
    const a = guestJoining(connectFn, 'Ana')
    const b = guestJoining(connectFn, 'Ben')
    await Promise.all([a.transport.joined, b.transport.joined])
    await flush()
    expect(host.players.map((p) => p.name)).toEqual(['Host', 'Ana', 'Ben'])
    expect(a.guest.lobby.map((p) => p.name)).toEqual(['Host', 'Ana', 'Ben'])
    expect(b.guest.playerId).toBe('p3')

    host.setTargetScore(30)
    host.startGame()
    await flush()
    expect(JSON.stringify(a.guest.state)).toBe(JSON.stringify(host.publicState))
    expect(JSON.stringify(b.guest.state)).toBe(JSON.stringify(host.publicState))

    // Play to completion: everyone stays; guests act through MQTT.
    for (let step = 0; step < 500 && host.publicState!.phase !== 'gameEnd'; step++) {
      const state = host.publicState!
      if (state.phase === 'roundEnd') host.nextRound()
      else {
        const actorId = state.pending?.chooserId ?? state.players[state.turnIndex].id
        if (actorId === 'p1') {
          if (state.pending) host.hostChooseTarget(state.pending.validTargetIds[0])
          else host.hostStay()
        } else {
          const guest = actorId === a.guest.playerId ? a.guest : b.guest
          if (state.pending) guest.chooseTarget(state.pending.validTargetIds[0])
          else guest.stay()
        }
      }
      await flush(2)
      expect(JSON.stringify(a.guest.state)).toBe(JSON.stringify(host.publicState))
      expect(JSON.stringify(b.guest.state)).toBe(JSON.stringify(host.publicState))
    }
    expect(host.publicState!.phase).toBe('gameEnd')
    hostTransport.close()
    a.transport.close()
    b.transport.close()
  })

  it('guest network drop (LWT) auto-stays and marks disconnected', async () => {
    const { connectFn, clients } = makeNetwork()
    const { host } = await hostWithSession(connectFn)
    const a = guestJoining(connectFn, 'Ana')
    const b = guestJoining(connectFn, 'Ben')
    await Promise.all([a.transport.joined, b.transport.joined])
    host.startGame()
    await flush()
    // Drop Ana's underlying MQTT client ungracefully: her will fires.
    const anaClient = clients.filter((c) => c.client.options.will?.topic.includes('guest-presence'))[0]
    anaClient.client.drop()
    await flush()
    const ana = b.guest.state!.players.find((p) => p.id === a.guest.playerId)!
    expect(ana.connected).toBe(false)
    expect(host.players.find((p) => p.id === a.guest.playerId)!.connected).toBe(false)
  })

  it('clean guest leave removes them from the lobby', async () => {
    const { connectFn } = makeNetwork()
    const { host } = await hostWithSession(connectFn)
    const a = guestJoining(connectFn, 'Ana')
    const b = guestJoining(connectFn, 'Ben')
    await Promise.all([a.transport.joined, b.transport.joined])
    await flush()
    a.transport.close()
    await flush()
    expect(host.players.map((p) => p.name)).toEqual(['Host', 'Ben'])
    expect(b.guest.lobby.map((p) => p.name)).toEqual(['Host', 'Ben'])
  })

  it('host network drop (LWT) notifies guests host-left', async () => {
    const { connectFn, clients } = makeNetwork()
    const { host } = await hostWithSession(connectFn)
    const a = guestJoining(connectFn, 'Ana')
    await a.transport.joined
    host.startGame()
    await flush()
    expect(a.guest.hostLeft).toBe(false)
    const hostClient = clients.find((c) => c.client.options.will?.topic.includes('host-presence'))!
    hostClient.client.drop()
    await flush()
    expect(a.guest.hostLeft).toBe(true)
  })

  it('clean host close notifies guests and frees the code', async () => {
    const { connectFn } = makeNetwork()
    const first = await hostWithSession(connectFn)
    const a = guestJoining(connectFn, 'Ana')
    await a.transport.joined
    await flush()
    first.transport.close()
    await flush()
    expect(a.guest.hostLeft).toBe(true)
    // Same code can be claimed again after the retained offline presence.
    const second = await createHostTransport('ROOM1', opts(connectFn))
    second.close()
  })

  it('room code collision is detected via retained host presence', async () => {
    const { connectFn } = makeNetwork()
    const { transport } = await hostWithSession(connectFn)
    await expect(createHostTransport('ROOM1', opts(connectFn))).rejects.toBeInstanceOf(
      RoomTakenError,
    )
    // A different code on the same broker works (Online retries with it).
    const other = await createHostTransport('ROOM2', opts(connectFn))
    other.close()
    transport.close()
  })

  it('broker fallback: host and guest skip a dead broker and meet on the next', async () => {
    const { connectFn } = makeNetwork([BROKER_A])
    const { transport: hostTransport, host } = await hostWithSession(connectFn, 'ROOM1', [
      BROKER_A,
      BROKER_B,
    ])
    expect(hostTransport.brokerUrl).toBe(BROKER_B)
    const a = guestJoining(connectFn, 'Ana', 'ROOM1', [BROKER_A, BROKER_B])
    const joined = await a.transport.joined
    expect(joined.brokerUrl).toBe(BROKER_B)
    await flush()
    expect(host.players.map((p) => p.name)).toEqual(['Host', 'Ana'])
    hostTransport.close()
    a.transport.close()
  })

  it('guest cycles brokers until it finds the host', async () => {
    const { connectFn } = makeNetwork()
    // Host only on broker B; guest tries A first (no host there), then B.
    const { transport: hostTransport, host } = await hostWithSession(connectFn, 'ROOM1', [BROKER_B])
    const a = guestJoining(connectFn, 'Ana', 'ROOM1', [BROKER_A, BROKER_B])
    const joined = await a.transport.joined
    expect(joined.brokerUrl).toBe(BROKER_B)
    await flush()
    expect(host.players.map((p) => p.name)).toEqual(['Host', 'Ana'])
    hostTransport.close()
    a.transport.close()
  })

  it('distinguishes room-not-found from broker-unreachable', async () => {
    const { connectFn } = makeNetwork([BROKER_B])
    const noRoom = guestJoining(connectFn, 'Ana', 'NOPE1', [BROKER_A])
    await expect(noRoom.transport.joined).rejects.toBeInstanceOf(RoomNotFoundError)
    const noBroker = guestJoining(connectFn, 'Ana', 'ROOM1', [BROKER_B])
    await expect(noBroker.transport.joined).rejects.toBeInstanceOf(BrokerUnreachableError)
    await expect(createHostTransport('ROOM9', opts(connectFn, [BROKER_B]))).rejects.toBeInstanceOf(
      BrokerUnreachableError,
    )
  })
})
