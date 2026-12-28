/**
 * Local game session: the controller/intent layer behind the bots and
 * pass-and-play UI. Human intents and bot steps go through the same
 * validated dispatch, so tests can script a full local game exactly the
 * way the UI drives it.
 */

import { botAction } from './bots'
import {
  awaitingPlayerId,
  chooseTarget,
  createEngineGame,
  hit,
  startRound,
  stay,
  toPublicState,
  type Card,
  type GameState,
  type PlayerSeed,
  type PublicGameState,
  type Rng,
} from './engine'

export interface LocalGameConfig {
  players: PlayerSeed[]
  targetScore: number
  passAndPlay: boolean
}

export type LocalIntent =
  | { playerId: string; action: 'hit' | 'stay' }
  | { playerId: string; action: 'target'; targetId: string }
  | { action: 'nextRound' }
  | { action: 'rematch' }

export class LocalSession {
  readonly config: LocalGameConfig
  private readonly rng?: Rng
  private readonly deckOverride?: Card[]
  private engine: GameState

  constructor(config: LocalGameConfig, options: { rng?: Rng; deckOverride?: Card[] } = {}) {
    this.config = config
    this.rng = options.rng
    this.deckOverride = options.deckOverride
    this.engine = this.freshGame()
  }

  private freshGame(): GameState {
    return startRound(
      createEngineGame(this.config.players, this.config.targetScore),
      this.rng,
      this.deckOverride,
    )
  }

  get state(): GameState {
    return this.engine
  }

  get publicState(): PublicGameState {
    return toPublicState(this.engine)
  }

  get localPlayerIds(): ReadonlySet<string> {
    return new Set(this.config.players.filter((p) => !p.isBot).map((p) => p.id))
  }

  /** Whose input the game is waiting on, if anyone. */
  get awaitingId(): string | null {
    return awaitingPlayerId(this.engine)
  }

  get awaitingBot(): boolean {
    const id = this.awaitingId
    return id !== null && Boolean(this.engine.players.find((p) => p.id === id)?.isBot)
  }

  /** Apply a human intent. Throws on illegal moves (wrong turn/target). */
  dispatch(intent: LocalIntent): void {
    switch (intent.action) {
      case 'hit':
        this.engine = hit(this.engine, intent.playerId, this.rng)
        break
      case 'stay':
        this.engine = stay(this.engine, intent.playerId, this.rng)
        break
      case 'target':
        this.engine = chooseTarget(this.engine, intent.playerId, intent.targetId, this.rng)
        break
      case 'nextRound':
        this.engine = startRound(this.engine, this.rng)
        break
      case 'rematch':
        this.engine = this.freshGame()
        break
    }
  }

  /** Advance one bot action. Returns false if no bot is to act. */
  botStep(): boolean {
    const id = this.awaitingId
    if (!id || !this.awaitingBot) return false
    const action = botAction(this.engine, id)
    if (!action) return false
    if (action.type === 'hit') this.dispatch({ playerId: id, action: 'hit' })
    else if (action.type === 'stay') this.dispatch({ playerId: id, action: 'stay' })
    else this.dispatch({ playerId: id, action: 'target', targetId: action.targetId })
    return true
  }
}
