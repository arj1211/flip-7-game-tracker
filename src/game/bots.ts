/**
 * Bot policy for Flip 7, based on stay thresholds by number-card sum and
 * hand size, with modifier, Second Chance, and endgame adjustments.
 */

import { handScore, type EnginePlayer, type GameState } from './engine'

/** Stay thresholds (number-card sum) at 4 players, by unique number count. */
function baseThreshold(numberCount: number): number {
  if (numberCount <= 3) return 27
  if (numberCount === 4) return 28
  if (numberCount === 5) return 30
  return 38 // 6 cards: one more can earn the +15 Flip 7 bonus
}

export function stayThreshold(state: GameState, player: EnginePlayer): number {
  let threshold = baseThreshold(player.numbers.length)
  threshold += state.players.length - 4
  const plusSum = player.modifiers.reduce(
    (sum, c) => (c.kind === 'plus' ? sum + c.value : sum),
    0,
  )
  threshold -= Math.round(plusSum * 0.4)
  if (player.modifiers.some((c) => c.kind === 'times2')) threshold -= 1
  return threshold
}

/** Projected final total if the round ended now (busted players get 0). */
function projectedTotal(player: EnginePlayer): number {
  if (player.status === 'busted') return player.total
  if (player.status === 'active') return player.total + handScore(player)
  return player.total + (player.roundScore ?? handScore(player))
}

export function botShouldHit(state: GameState, playerId: string): boolean {
  const player = state.players.find((p) => p.id === playerId)
  if (!player || player.status !== 'active') return false
  const myProjected = projectedTotal(player)
  const others = state.players.filter((p) => p.id !== playerId)
  const bestOther = Math.max(...others.map(projectedTotal))

  // Endgame lock: safely over the target and ahead of everyone, so bank it.
  if (myProjected >= state.targetScore && myProjected > bestOther) return false
  // Must hit: someone is already at/over the target (banked, or from a
  // tied previous round) and staying would leave us behind them.
  const bankedThreat = others.some(
    (p) => p.status !== 'active' && projectedTotal(p) >= state.targetScore,
  )
  if ((bankedThreat || bestOther >= state.targetScore) && myProjected <= bestOther) return true

  // Second Chance makes hitting nearly free.
  if (player.secondChance) return true

  const numberSum = player.numbers.reduce((sum, n) => sum + n, 0)
  return numberSum < stayThreshold(state, player)
}

/** Approximate bust risk: duplicate copies still unseen, roughly. */
function bustRisk(player: EnginePlayer): number {
  const sum = player.numbers.reduce((s, n) => s + n, 0)
  const nonzero = player.numbers.filter((n) => n > 0).length
  return sum - nonzero
}

export function botChooseTarget(state: GameState, chooserId: string): string {
  const pending = state.pending
  if (!pending || pending.chooserId !== chooserId) {
    throw new Error('Bot is not choosing a target.')
  }
  const targets = pending.validTargetIds
    .map((id) => state.players.find((p) => p.id === id)!)
    .filter(Boolean)
  const others = targets.filter((p) => p.id !== chooserId)

  switch (pending.type) {
    case 'freeze': {
      // Freeze the highest projected total with upside; prefer not self.
      const pool = others.length > 0 ? others : targets
      return [...pool].sort((a, b) => projectedTotal(b) - projectedTotal(a))[0].id
    }
    case 'flipThree': {
      // Flip Three the highest bust-risk hand without a Second Chance.
      const pool = others.length > 0 ? others : targets
      const unprotected = pool.filter((p) => !p.secondChance)
      const choices = unprotected.length > 0 ? unprotected : pool
      return [...choices].sort((a, b) => bustRisk(b) - bustRisk(a))[0].id
    }
    case 'secondChancePass': {
      // Give it to whoever it helps least: lowest projected total.
      return [...targets].sort((a, b) => projectedTotal(a) - projectedTotal(b))[0].id
    }
  }
}

export type BotAction =
  | { type: 'hit' }
  | { type: 'stay' }
  | { type: 'target'; targetId: string }

/** The bot's next action, or null if the game is not waiting on this bot. */
export function botAction(state: GameState, playerId: string): BotAction | null {
  if (state.phase === 'roundEnd' || state.phase === 'gameEnd') return null
  if (state.pending) {
    return state.pending.chooserId === playerId
      ? { type: 'target', targetId: botChooseTarget(state, playerId) }
      : null
  }
  if (state.phase === 'playing' && state.players[state.turnIndex]?.id === playerId) {
    return botShouldHit(state, playerId) ? { type: 'hit' } : { type: 'stay' }
  }
  return null
}
