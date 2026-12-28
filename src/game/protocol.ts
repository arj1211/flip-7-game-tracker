/**
 * Online multiplayer protocol, transport-agnostic.
 *
 * The host is authoritative: the engine (including deck order) lives only
 * in the host session. Guests send intents; the host validates them
 * against the engine and broadcasts the public state (hands are public
 * in Flip 7; the deck is only ever a count).
 *
 * Real play uses PeerJS WebRTC connections adapted to TransportConnection
 * (see Online.tsx). Tests drive the exact same host/guest logic over an
 * in-memory transport — no WebRTC involved.
 */

import {
  chooseTarget,
  createEngineGame,
  forceStay,
  hit,
  startRound,
  stay,
  toPublicState,
  type Card,
  type GameState,
  type PublicGameState,
  type Rng,
} from './engine'

export interface LobbyPlayer {
  id: string
  name: string
  isHost: boolean
  connected: boolean
}

export type Message =
  | { type: 'join'; name: string }
  | { type: 'welcome'; playerId: string; roomCode: string }
  | { type: 'reject'; reason: string }
  | { type: 'lobby'; players: LobbyPlayer[]; targetScore: number }
  | { type: 'state'; state: PublicGameState }
  | { type: 'intent'; action: 'hit' | 'stay' | 'target'; targetId?: string }

export function isMessage(value: unknown): value is Message {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string'
  )
}

/** One bidirectional message channel to a single remote peer. */
export interface TransportConnection {
  send(message: Message): void
  onMessage(handler: (message: Message) => void): void
  onClose(handler: () => void): void
  close(): void
}

export const MAX_ONLINE_PLAYERS = 12
export const HOST_PLAYER_ID = 'p1'

export interface HostSessionOptions {
  roomCode: string
  hostName: string
  targetScore?: number
  rng?: Rng
  /** Test hook: exact deck order for the first round. */
  deckOverride?: Card[]
  onLobby?: (players: LobbyPlayer[], targetScore: number) => void
  onState?: (state: PublicGameState) => void
}

export class HostSession {
  readonly roomCode: string
  private readonly rng?: Rng
  private readonly deckOverride?: Card[]
  private readonly onLobby?: HostSessionOptions['onLobby']
  private readonly onState?: HostSessionOptions['onState']
  private readonly connections = new Map<string, TransportConnection>()
  private lobby: LobbyPlayer[]
  private targetScore: number
  private engine: GameState | null = null
  private nextPlayerNumber = 2
  private disposed = false

  constructor(options: HostSessionOptions) {
    this.roomCode = options.roomCode
    this.rng = options.rng
    this.deckOverride = options.deckOverride
    this.onLobby = options.onLobby
    this.onState = options.onState
    this.targetScore = options.targetScore ?? 200
    this.lobby = [
      { id: HOST_PLAYER_ID, name: options.hostName || 'Host', isHost: true, connected: true },
    ]
  }

  get players(): LobbyPlayer[] {
    return structuredClone(this.lobby)
  }

  get target(): number {
    return this.targetScore
  }

  get started(): boolean {
    return this.engine !== null
  }

  get publicState(): PublicGameState | null {
    return this.engine ? toPublicState(this.engine) : null
  }

  /** Wire up a newly connected guest transport. */
  attach(connection: TransportConnection): void {
    let playerId: string | null = null
    connection.onMessage((message) => {
      if (this.disposed) return
      if (message.type === 'join' && !playerId) {
        if (this.engine) {
          connection.send({ type: 'reject', reason: 'That game has already started.' })
          return
        }
        if (this.lobby.length >= MAX_ONLINE_PLAYERS) {
          connection.send({ type: 'reject', reason: 'That room is full (12 players).' })
          return
        }
        playerId = `p${this.nextPlayerNumber++}`
        this.connections.set(playerId, connection)
        this.lobby = [
          ...this.lobby,
          {
            id: playerId,
            name: message.name.trim().slice(0, 30) || 'Player',
            isHost: false,
            connected: true,
          },
        ]
        connection.send({ type: 'welcome', playerId, roomCode: this.roomCode })
        this.broadcastLobby()
      } else if (message.type === 'intent' && playerId) {
        this.handleIntent(playerId, message)
      }
    })
    connection.onClose(() => {
      if (!playerId || this.disposed) return
      this.connections.delete(playerId)
      if (this.engine) {
        // Mid-game disconnect: auto-stay for the round, mark disconnected.
        this.lobby = this.lobby.map((p) =>
          p.id === playerId ? { ...p, connected: false } : p,
        )
        try {
          this.engine = forceStay(this.engine, playerId, this.rng)
        } catch {
          // Player already out of the round; still publish fresh state.
        }
        this.publish()
        this.broadcastLobby()
      } else {
        this.lobby = this.lobby.filter((p) => p.id !== playerId)
        this.broadcastLobby()
      }
    })
  }

  setTargetScore(targetScore: number): void {
    if (!Number.isInteger(targetScore) || targetScore < 10 || targetScore > 10000) return
    this.targetScore = targetScore
    this.broadcastLobby()
  }

  startGame(): void {
    const seeds = this.lobby.map((p) => ({ id: p.id, name: p.name }))
    this.engine = startRound(
      createEngineGame(seeds, this.targetScore),
      this.rng,
      this.deckOverride,
    )
    this.publish()
  }

  nextRound(): void {
    if (!this.engine) return
    this.engine = startRound(this.engine, this.rng)
    this.publish()
  }

  /** Host's own actions, through the same validation as guest intents. */
  hostHit(): void {
    this.handleIntent(HOST_PLAYER_ID, { type: 'intent', action: 'hit' })
  }

  hostStay(): void {
    this.handleIntent(HOST_PLAYER_ID, { type: 'intent', action: 'stay' })
  }

  hostChooseTarget(targetId: string): void {
    this.handleIntent(HOST_PLAYER_ID, { type: 'intent', action: 'target', targetId })
  }

  /** End the room: every guest connection closes (they see "host left"). */
  dispose(): void {
    this.disposed = true
    for (const connection of this.connections.values()) connection.close()
    this.connections.clear()
  }

  private handleIntent(playerId: string, message: Extract<Message, { type: 'intent' }>): void {
    if (!this.engine) return
    try {
      if (message.action === 'hit') this.engine = hit(this.engine, playerId, this.rng)
      else if (message.action === 'stay') this.engine = stay(this.engine, playerId, this.rng)
      else if (message.action === 'target' && message.targetId) {
        this.engine = chooseTarget(this.engine, playerId, message.targetId, this.rng)
      } else return
    } catch {
      return // Illegal intent (not their turn / invalid target): rejected.
    }
    this.publish()
  }

  private broadcast(message: Message): void {
    for (const connection of this.connections.values()) connection.send(message)
  }

  private broadcastLobby(): void {
    this.onLobby?.(this.players, this.targetScore)
    this.broadcast({ type: 'lobby', players: this.players, targetScore: this.targetScore })
  }

  private publish(): void {
    if (!this.engine) return
    const state = toPublicState(this.engine)
    this.onState?.(state)
    this.broadcast({ type: 'state', state })
  }
}

export interface GuestSessionOptions {
  name: string
  onWelcome?: (playerId: string, roomCode: string) => void
  onLobby?: (players: LobbyPlayer[], targetScore: number) => void
  onState?: (state: PublicGameState) => void
  onReject?: (reason: string) => void
  onHostLeft?: () => void
}

export class GuestSession {
  playerId: string | null = null
  roomCode: string | null = null
  lobby: LobbyPlayer[] = []
  targetScore = 200
  state: PublicGameState | null = null
  hostLeft = false
  rejected: string | null = null

  private readonly connection: TransportConnection
  private readonly options: GuestSessionOptions
  private welcomed = false

  constructor(connection: TransportConnection, options: GuestSessionOptions) {
    this.connection = connection
    this.options = options
    connection.onMessage((message) => {
      switch (message.type) {
        case 'welcome':
          this.welcomed = true
          this.playerId = message.playerId
          this.roomCode = message.roomCode
          options.onWelcome?.(message.playerId, message.roomCode)
          break
        case 'reject':
          this.rejected = message.reason
          options.onReject?.(message.reason)
          break
        case 'lobby':
          this.lobby = message.players
          this.targetScore = message.targetScore
          options.onLobby?.(message.players, message.targetScore)
          break
        case 'state':
          this.state = message.state
          options.onState?.(message.state)
          break
        default:
          break
      }
    })
    connection.onClose(() => {
      if (this.welcomed && !this.hostLeft) {
        this.hostLeft = true
        options.onHostLeft?.()
      }
    })
  }

  /** Send the join request. Call once the transport is open. */
  join(): void {
    this.connection.send({ type: 'join', name: this.options.name || 'Player' })
  }

  hit(): void {
    this.connection.send({ type: 'intent', action: 'hit' })
  }

  stay(): void {
    this.connection.send({ type: 'intent', action: 'stay' })
  }

  chooseTarget(targetId: string): void {
    this.connection.send({ type: 'intent', action: 'target', targetId })
  }

  leave(): void {
    this.connection.close()
  }
}
