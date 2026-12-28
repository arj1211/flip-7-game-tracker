/**
 * Pure Flip 7 game engine: deck, dealing, turns, action cards, scoring.
 *
 * State is plain serializable data. Public functions clone the state,
 * mutate the clone through a small "advance" loop, and return it, so
 * callers can treat transitions as immutable. The RNG is injectable
 * (defaults to Math.random) and tests can inject an exact deck order,
 * which keeps every rule deterministically testable.
 *
 * Pending decisions: whenever a player must choose a target (Freeze,
 * Flip Three, passing a Second Chance) the engine pauses with
 * `state.pending` set. Dealing, Flip Three draws, queued actions from
 * inside a Flip Three, and turn advancement all resume automatically
 * once `chooseTarget` resolves the decision.
 */

export type Card =
  | { kind: 'number'; value: number }
  | { kind: 'plus'; value: number }
  | { kind: 'times2' }
  | { kind: 'freeze' }
  | { kind: 'flipThree' }
  | { kind: 'secondChance' }

export type PlayerStatus = 'active' | 'stayed' | 'busted' | 'frozen'
export type Phase = 'dealing' | 'playing' | 'roundEnd' | 'gameEnd'
export type DecisionType = 'freeze' | 'flipThree' | 'secondChancePass'

export interface EnginePlayer {
  id: string
  name: string
  colorIndex: number
  isBot: boolean
  connected: boolean
  status: PlayerStatus
  numbers: number[]
  /** Plus modifiers and the x2, in the order drawn. */
  modifiers: Card[]
  secondChance: boolean
  /** Duplicate number card that busted this player; shown in hand. Null otherwise. */
  bustCard: number | null
  total: number
  /** Banked score for the current round once out of it; null while active. */
  roundScore: number | null
}

export interface PendingDecision {
  type: DecisionType
  chooserId: string
  validTargetIds: string[]
}

interface FlipThreeContext {
  targetId: string
  remaining: number
}

interface QueuedAction {
  type: 'freeze' | 'flipThree'
  chooserId: string
}

export interface GameState {
  targetScore: number
  players: EnginePlayer[]
  deck: Card[]
  discard: Card[]
  round: number
  phase: Phase
  /** Index into players of whose turn it is (playing phase). */
  turnIndex: number
  pending: PendingDecision | null
  log: string[]
  lastRoundScores: Record<string, number> | null
  flip7PlayerId: string | null
  winnerId: string | null
  // --- internal flow bookkeeping (serializable, safe to broadcast) ---
  startIndex: number
  dealOrder: number[]
  dealIndex: number | null
  flipThree: FlipThreeContext | null
  queuedActions: QueuedAction[]
  turnAdvanceFromId: string | null
}

/** State as broadcast to online guests: deck order never leaves the host. */
export type PublicGameState = Omit<GameState, 'deck'> & { deckCount: number }

export type Rng = () => number

export const FLIP7_BONUS = 15

/** Deterministic RNG for tests (mulberry32). */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function buildDeck(): Card[] {
  const deck: Card[] = []
  for (let value = 0; value <= 12; value++) {
    const copies = value === 0 ? 1 : value
    for (let i = 0; i < copies; i++) deck.push({ kind: 'number', value })
  }
  for (const value of [2, 4, 6, 8, 10]) deck.push({ kind: 'plus', value })
  deck.push({ kind: 'times2' })
  for (let i = 0; i < 3; i++) deck.push({ kind: 'freeze' })
  for (let i = 0; i < 3; i++) deck.push({ kind: 'flipThree' })
  for (let i = 0; i < 3; i++) deck.push({ kind: 'secondChance' })
  return deck
}

export function shuffle<T>(items: T[], rng: Rng): T[] {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

export function cardLabel(card: Card): string {
  switch (card.kind) {
    case 'number':
      return String(card.value)
    case 'plus':
      return `+${card.value}`
    case 'times2':
      return 'x2'
    case 'freeze':
      return 'Freeze'
    case 'flipThree':
      return 'Flip Three'
    case 'secondChance':
      return 'Second Chance'
  }
}

/** Points the hand would bank right now (before any Flip 7 bonus). */
export function handScore(player: EnginePlayer): number {
  const numberSum = player.numbers.reduce((sum, n) => sum + n, 0)
  const doubled = player.modifiers.some((c) => c.kind === 'times2') ? numberSum * 2 : numberSum
  const plus = player.modifiers.reduce((sum, c) => (c.kind === 'plus' ? sum + c.value : sum), 0)
  return doubled + plus
}

export interface PlayerSeed {
  id: string
  name: string
  isBot?: boolean
}

export function createEngineGame(players: PlayerSeed[], targetScore = 200): GameState {
  if (players.length < 2 || players.length > 12) {
    throw new Error('A game needs between 2 and 12 players.')
  }
  return {
    targetScore,
    players: players.map((p, i) => ({
      id: p.id,
      name: p.name,
      colorIndex: i % 12,
      isBot: Boolean(p.isBot),
      connected: true,
      status: 'active',
      numbers: [],
      modifiers: [],
      secondChance: false,
      bustCard: null,
      total: 0,
      roundScore: null,
    })),
    deck: [],
    discard: [],
    round: 0,
    phase: 'dealing',
    turnIndex: 0,
    pending: null,
    log: [],
    lastRoundScores: null,
    flip7PlayerId: null,
    winnerId: null,
    startIndex: 0,
    dealOrder: [],
    dealIndex: null,
    flipThree: null,
    queuedActions: [],
    turnAdvanceFromId: null,
  }
}

function clone(state: GameState): GameState {
  return structuredClone(state)
}

function log(state: GameState, message: string): void {
  state.log = [...state.log.slice(-119), message]
}

function playerById(state: GameState, id: string): EnginePlayer {
  const player = state.players.find((p) => p.id === id)
  if (!player) throw new Error(`Unknown player ${id}.`)
  return player
}

function activePlayers(state: GameState): EnginePlayer[] {
  return state.players.filter((p) => p.status === 'active')
}

/** Cards currently held in hands, used to rebuild the deck on exhaustion. */
function cardsInHands(state: GameState): Card[] {
  const held: Card[] = []
  for (const player of state.players) {
    for (const value of player.numbers) held.push({ kind: 'number', value })
    held.push(...player.modifiers)
    if (player.secondChance) held.push({ kind: 'secondChance' })
    if (player.bustCard !== null) held.push({ kind: 'number', value: player.bustCard })
  }
  return held
}

function drawCard(state: GameState, rng: Rng): Card {
  if (state.deck.length === 0) {
    // Rebuild from a full deck minus whatever is currently in hands
    // (this covers both reshuffling discards and long 12-player rounds).
    const held = cardsInHands(state)
    const rebuilt = buildDeck()
    for (const card of held) {
      const index = rebuilt.findIndex((c) => cardLabel(c) === cardLabel(card) && c.kind === card.kind)
      if (index >= 0) rebuilt.splice(index, 1)
    }
    state.deck = shuffle(rebuilt, rng)
    state.discard = []
    log(state, 'Deck reshuffled.')
  }
  const card = state.deck.shift()
  if (!card) throw new Error('No cards left to draw.')
  return card
}

/**
 * Resolve a card drawn by `player`. `inFlipThree` queues Freeze/Flip
 * Three instead of asking for a target immediately.
 */
function resolveDraw(state: GameState, player: EnginePlayer, card: Card, inFlipThree: boolean): void {
  switch (card.kind) {
    case 'number': {
      if (player.numbers.includes(card.value)) {
        if (player.secondChance) {
          player.secondChance = false
          state.discard.push(card, { kind: 'secondChance' })
          log(state, `${player.name} drew a duplicate ${card.value}. Second Chance saves them!`)
        } else {
          player.status = 'busted'
          player.roundScore = 0
          player.bustCard = card.value
          log(state, `${player.name} drew a duplicate ${card.value} and busts!`)
        }
        return
      }
      player.numbers.push(card.value)
      log(state, `${player.name} drew ${card.value}.`)
      if (player.numbers.length >= 7) {
        log(state, `${player.name} has 7 unique numbers. FLIP 7!`)
        endRound(state, player.id)
      }
      return
    }
    case 'plus':
    case 'times2': {
      player.modifiers.push(card)
      log(state, `${player.name} drew ${cardLabel(card)}.`)
      return
    }
    case 'secondChance': {
      if (!player.secondChance) {
        player.secondChance = true
        log(state, `${player.name} drew a Second Chance.`)
        return
      }
      const targets = activePlayers(state).filter((p) => p.id !== player.id && !p.secondChance)
      if (targets.length === 0) {
        state.discard.push(card)
        log(state, `${player.name} drew a second Second Chance. Nobody can take it, so it is discarded.`)
        return
      }
      log(state, `${player.name} drew a Second Chance but already holds one and must pass it.`)
      state.pending = {
        type: 'secondChancePass',
        chooserId: player.id,
        validTargetIds: targets.map((p) => p.id),
      }
      return
    }
    case 'freeze':
    case 'flipThree': {
      state.discard.push(card)
      if (inFlipThree) {
        state.queuedActions.push({ type: card.kind, chooserId: player.id })
        log(state, `${player.name} drew ${cardLabel(card)} , which resolves after the Flip Three.`)
        return
      }
      log(state, `${player.name} drew ${cardLabel(card)}.`)
      state.pending = {
        type: card.kind,
        chooserId: player.id,
        validTargetIds: activePlayers(state).map((p) => p.id),
      }
      return
    }
  }
}

function endRound(state: GameState, flip7PlayerId: string | null): void {
  state.flip7PlayerId = flip7PlayerId
  state.pending = null
  state.flipThree = null
  state.queuedActions = []
  state.dealIndex = null
  state.turnAdvanceFromId = null
  const scores: Record<string, number> = {}
  for (const player of state.players) {
    const score =
      player.status === 'busted'
        ? 0
        : handScore(player) + (flip7PlayerId === player.id ? FLIP7_BONUS : 0)
    scores[player.id] = score
    player.roundScore = score
    player.total += score
  }
  state.lastRoundScores = scores
  const top = Math.max(...state.players.map((p) => p.total))
  const leaders = state.players.filter((p) => p.total === top)
  if (top >= state.targetScore && leaders.length === 1) {
    state.phase = 'gameEnd'
    state.winnerId = leaders[0].id
    log(state, `${leaders[0].name} wins the game with ${top} points!`)
  } else {
    state.phase = 'roundEnd'
    if (top >= state.targetScore) {
      log(state, `Tied at ${top}. Another round decides it.`)
    } else {
      log(state, `Round ${state.round} over.`)
    }
  }
}

/** Move the turn to the next active player after `fromId`; end round if none. */
function advanceTurn(state: GameState, fromId: string): void {
  const fromIndex = state.players.findIndex((p) => p.id === fromId)
  for (let step = 1; step <= state.players.length; step++) {
    const index = (fromIndex + step) % state.players.length
    if (state.players[index].status === 'active') {
      state.turnIndex = index
      return
    }
  }
  endRound(state, null)
}

/**
 * The flow loop. Runs until the game needs a human/bot decision
 * (pending target choice, or a player's Hit/Stay turn) or the round ends.
 */
function advance(state: GameState, rng: Rng): void {
  for (;;) {
    if (state.phase === 'roundEnd' || state.phase === 'gameEnd' || state.pending) return

    if (state.flipThree) {
      const target = playerById(state, state.flipThree.targetId)
      if (state.flipThree.remaining > 0 && target.status === 'active') {
        state.flipThree.remaining -= 1
        resolveDraw(state, target, drawCard(state, rng), true)
        continue
      }
      // Flip Three finished (or target busted): queued actions only
      // resolve if the target survived.
      if (target.status === 'busted') state.queuedActions = []
      state.flipThree = null
      continue
    }

    if (state.queuedActions.length > 0) {
      const queued = state.queuedActions.shift()!
      const chooser = playerById(state, queued.chooserId)
      if (activePlayers(state).length === 0) {
        endRound(state, null)
        return
      }
      log(state, `${chooser.name} now resolves the queued ${queued.type === 'freeze' ? 'Freeze' : 'Flip Three'}.`)
      state.pending = {
        type: queued.type,
        chooserId: queued.chooserId,
        validTargetIds: activePlayers(state).map((p) => p.id),
      }
      return
    }

    if (state.dealIndex !== null) {
      if (state.dealIndex < state.dealOrder.length) {
        const player = state.players[state.dealOrder[state.dealIndex]]
        state.dealIndex += 1
        if (player.status === 'active') {
          resolveDraw(state, player, drawCard(state, rng), false)
        }
        continue
      }
      state.dealIndex = null
      state.phase = 'playing'
      const first = state.players[state.startIndex]
      if (first.status === 'active') {
        state.turnIndex = state.startIndex
      } else {
        advanceTurn(state, first.id)
      }
      return
    }

    if (state.turnAdvanceFromId) {
      const fromId = state.turnAdvanceFromId
      state.turnAdvanceFromId = null
      advanceTurn(state, fromId)
      return
    }

    return
  }
}

export function startRound(state: GameState, rng: Rng = Math.random, deckOverride?: Card[]): GameState {
  const next = clone(state)
  next.round += 1
  next.phase = 'dealing'
  next.pending = null
  next.flipThree = null
  next.queuedActions = []
  next.turnAdvanceFromId = null
  next.flip7PlayerId = null
  next.lastRoundScores = null
  next.deck = deckOverride ? [...deckOverride] : shuffle(buildDeck(), rng)
  next.discard = []
  next.startIndex = (next.round - 1) % next.players.length
  next.dealOrder = next.players.map((_, i) => (next.startIndex + i) % next.players.length)
  next.dealIndex = 0
  next.turnIndex = next.startIndex
  for (const player of next.players) {
    player.status = 'active'
    player.numbers = []
    player.modifiers = []
    player.secondChance = false
    player.bustCard = null
    player.roundScore = null
  }
  log(next, `Round ${next.round}: dealing.`)
  advance(next, rng)
  return next
}

function requireTurn(state: GameState, playerId: string): EnginePlayer {
  if (state.phase !== 'playing') throw new Error('Not in the playing phase.')
  if (state.pending) throw new Error('A target choice is pending.')
  const current = state.players[state.turnIndex]
  if (current.id !== playerId) throw new Error(`It is not ${playerId}'s turn.`)
  if (current.status !== 'active') throw new Error('That player is out of the round.')
  return current
}

export function hit(state: GameState, playerId: string, rng: Rng = Math.random): GameState {
  const next = clone(state)
  const player = requireTurn(next, playerId)
  next.turnAdvanceFromId = playerId
  resolveDraw(next, player, drawCard(next, rng), false)
  advance(next, rng)
  return next
}

export function stay(state: GameState, playerId: string, rng: Rng = Math.random): GameState {
  const next = clone(state)
  const player = requireTurn(next, playerId)
  player.status = 'stayed'
  player.roundScore = handScore(player)
  log(next, `${player.name} stays with ${player.roundScore}.`)
  advanceTurn(next, playerId)
  advance(next, rng)
  return next
}

export function chooseTarget(
  state: GameState,
  chooserId: string,
  targetId: string,
  rng: Rng = Math.random,
): GameState {
  const next = clone(state)
  const pending = next.pending
  if (!pending) throw new Error('No target choice is pending.')
  if (pending.chooserId !== chooserId) throw new Error('That player is not choosing a target.')
  if (!pending.validTargetIds.includes(targetId)) throw new Error('Invalid target.')
  const chooser = playerById(next, chooserId)
  const target = playerById(next, targetId)
  next.pending = null
  switch (pending.type) {
    case 'freeze': {
      target.status = 'frozen'
      target.roundScore = handScore(target)
      log(next, `${chooser.name} freezes ${target.name} at ${target.roundScore}.`)
      break
    }
    case 'flipThree': {
      log(next, `${chooser.name} plays Flip Three on ${target.name}.`)
      next.flipThree = { targetId, remaining: 3 }
      break
    }
    case 'secondChancePass': {
      target.secondChance = true
      log(next, `${chooser.name} passes the Second Chance to ${target.name}.`)
      break
    }
  }
  advance(next, rng)
  return next
}

/**
 * A player leaves mid-round (online disconnect): they auto-stay with
 * whatever they have. A pending decision of theirs resolves with a safe
 * default (Freeze/Flip Three on themselves, Second Chance to the first
 * valid player) so the game can continue.
 */
export function forceStay(state: GameState, playerId: string, rng: Rng = Math.random): GameState {
  let next = clone(state)
  const player = playerById(next, playerId)
  player.connected = false
  if (next.phase === 'roundEnd' || next.phase === 'gameEnd') return next

  if (next.pending?.chooserId === playerId) {
    const pending = next.pending
    const fallback =
      pending.type === 'secondChancePass'
        ? pending.validTargetIds[0]
        : pending.validTargetIds.includes(playerId)
          ? playerId
          : pending.validTargetIds[0]
    next = chooseTarget(next, playerId, fallback, rng)
    playerById(next, playerId).connected = false
  }

  const current = playerById(next, playerId)
  if (current.status === 'active') {
    current.status = 'stayed'
    current.roundScore = handScore(current)
    log(next, `${current.name} disconnected and auto-stays with ${current.roundScore}.`)
  }
  if (next.phase === 'playing' && !next.pending && next.players[next.turnIndex].id === playerId) {
    advanceTurn(next, playerId)
  }
  if (next.phase === 'playing' && activePlayers(next).length === 0) {
    endRound(next, null)
  }
  advance(next, rng)
  return next
}

export function markConnected(state: GameState, playerId: string, connected: boolean): GameState {
  const next = clone(state)
  playerById(next, playerId).connected = connected
  return next
}

export function toPublicState(state: GameState): PublicGameState {
  const { deck, ...rest } = state
  return { ...structuredClone(rest), deckCount: deck.length }
}

/** Whose input the game is waiting on, if anyone. */
export function awaitingPlayerId(state: PublicGameState | GameState): string | null {
  if (state.phase === 'roundEnd' || state.phase === 'gameEnd') return null
  if (state.pending) return state.pending.chooserId
  if (state.phase === 'playing') return state.players[state.turnIndex]?.id ?? null
  return null
}
