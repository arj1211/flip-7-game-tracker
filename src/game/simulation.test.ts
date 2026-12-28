import { describe, expect, it } from 'vitest'
import { botAction } from './bots'
import {
  buildDeck,
  cardLabel,
  chooseTarget,
  createEngineGame,
  hit,
  seededRng,
  startRound,
  stay,
  type Card,
  type GameState,
} from './engine'
import { LocalSession } from './localSession'

/** Independent round-score recomputation (does not call engine scoring). */
function independentRoundScore(state: GameState, playerId: string): number {
  const player = state.players.find((p) => p.id === playerId)!
  if (player.status === 'busted') return 0
  const numberSum = player.numbers.reduce((s, n) => s + n, 0)
  const doubled = player.modifiers.some((c) => c.kind === 'times2') ? numberSum * 2 : numberSum
  const plus = player.modifiers.reduce((s, c) => (c.kind === 'plus' ? s + c.value : s), 0)
  return doubled + plus + (state.flip7PlayerId === playerId ? 15 : 0)
}

const COMPOSITION = new Map<string, number>()
for (const card of buildDeck()) {
  const key = `${card.kind}:${cardLabel(card)}`
  COMPOSITION.set(key, (COMPOSITION.get(key) ?? 0) + 1)
}

function assertInvariants(state: GameState): void {
  const fail = (message: string): never => {
    throw new Error(`Invariant violated: ${message}`)
  }
  for (const player of state.players) {
    if (new Set(player.numbers).size !== player.numbers.length) fail('duplicate numbers')
    if (player.numbers.length > 7) fail('more than 7 numbers')
    if (player.total < 0) fail('negative total')
    if (player.roundScore !== null && player.roundScore < 0) fail('negative round score')
    if (player.bustCard !== null && player.status !== 'busted') fail('bust card without bust')
    if (player.bustCard !== null && !player.numbers.includes(player.bustCard)) fail('bust card not a duplicate')
    const modifierLabels = player.modifiers.map(cardLabel)
    if (new Set(modifierLabels).size !== modifierLabels.length) fail('duplicate modifier')
  }
  const counts = new Map<string, number>()
  const countCard = (card: Card) => {
    const key = `${card.kind}:${cardLabel(card)}`
    const count = (counts.get(key) ?? 0) + 1
    if (count > (COMPOSITION.get(key) ?? 0)) fail(`too many ${key} in play`)
    counts.set(key, count)
  }
  for (const card of state.deck) countCard(card)
  for (const card of state.discard) countCard(card)
  for (const player of state.players) {
    for (const value of player.numbers) countCard({ kind: 'number', value })
    for (const card of player.modifiers) countCard(card)
    if (player.secondChance) countCard({ kind: 'secondChance' })
    if (player.bustCard !== null) countCard({ kind: 'number', value: player.bustCard })
  }
  if (state.pending) {
    if (state.pending.validTargetIds.length === 0) fail('pending with no targets')
    if (!state.players.some((p) => p.id === state.pending!.chooserId)) fail('pending chooser')
  }
}

function simulateBotGame(playerCount: number, seed: number, target = 200): GameState {
  const rng = seededRng(seed)
  const names = Array.from({ length: playerCount }, (_, i) => `Bot ${i + 1}`)
  let state = startRound(
    createEngineGame(
      names.map((name, i) => ({ id: `p${i + 1}`, name, isBot: true })),
      target,
    ),
    rng,
  )
  const roundScoreSums: Record<string, number> = {}
  for (const p of state.players) roundScoreSums[p.id] = 0
  let recordedRound = 0

  for (let step = 0; step < 20000; step++) {
    assertInvariants(state)
    if (state.phase === 'roundEnd' || state.phase === 'gameEnd') {
      if (recordedRound !== state.round) {
        recordedRound = state.round
        expect(state.lastRoundScores).not.toBeNull()
        for (const player of state.players) {
          const recorded = state.lastRoundScores![player.id]
          expect(recorded).toBe(independentRoundScore(state, player.id))
          roundScoreSums[player.id] += recorded
        }
      }
      if (state.phase === 'gameEnd') break
      state = startRound(state, rng)
      continue
    }
    const actorId = state.pending?.chooserId ?? state.players[state.turnIndex].id
    const action = botAction(state, actorId)
    expect(action, `no bot action for ${actorId} in phase ${state.phase}`).not.toBeNull()
    if (!action) break
    if (action.type === 'hit') state = hit(state, actorId, rng)
    else if (action.type === 'stay') state = stay(state, actorId, rng)
    else state = chooseTarget(state, actorId, action.targetId, rng)
  }

  expect(state.phase).toBe('gameEnd')
  const winner = state.players.find((p) => p.id === state.winnerId)!
  expect(winner.total).toBeGreaterThanOrEqual(target)
  expect(winner.total).toBe(Math.max(...state.players.map((p) => p.total)))
  // Totals equal the sum of independently recorded round scores.
  for (const player of state.players) {
    expect(player.total).toBe(roundScoreSums[player.id])
  }
  return state
}

describe('bot-vs-bot simulations', () => {
  for (const playerCount of [2, 4, 8, 12]) {
    it(
      `${playerCount} players: 50 seeded games all terminate legally`,
      () => {
        for (let seed = 1; seed <= 50; seed++) {
          simulateBotGame(playerCount, seed * 1000 + playerCount)
        }
      },
      60_000,
    )
  }

  it('short-target games also terminate', () => {
    for (let seed = 1; seed <= 20; seed++) {
      simulateBotGame(4, seed * 77, 50)
    }
  }, 60_000)
})

describe('local multiplayer session (scripted humans)', () => {
  it('plays a full pass-and-play game through the UI intent layer', () => {
    const session = new LocalSession(
      {
        players: [
          { id: 'a', name: 'Ana' },
          { id: 'b', name: 'Ben' },
          { id: 'c', name: 'Cid' },
        ],
        targetScore: 60,
        passAndPlay: true,
      },
      { rng: seededRng(1234) },
    )
    // Scripted human policy: hit while hand is small, otherwise stay;
    // target choices take the first valid target.
    for (let step = 0; step < 5000 && session.state.phase !== 'gameEnd'; step++) {
      const state = session.state
      if (state.phase === 'roundEnd') {
        session.dispatch({ action: 'nextRound' })
        continue
      }
      const actorId = session.awaitingId
      expect(actorId).not.toBeNull()
      if (!actorId) break
      if (state.pending) {
        session.dispatch({
          playerId: actorId,
          action: 'target',
          targetId: state.pending.validTargetIds[0],
        })
      } else {
        const actor = state.players.find((p) => p.id === actorId)!
        const sum = actor.numbers.reduce((s, n) => s + n, 0)
        session.dispatch({ playerId: actorId, action: sum < 18 ? 'hit' : 'stay' })
      }
    }
    expect(session.state.phase).toBe('gameEnd')
    expect(session.state.winnerId).not.toBeNull()
  })

  it('rejects out-of-turn human intents', () => {
    const session = new LocalSession(
      {
        players: [
          { id: 'a', name: 'Ana' },
          { id: 'b', name: 'Ben' },
        ],
        targetScore: 200,
        passAndPlay: true,
      },
      {
        rng: seededRng(1),
        deckOverride: [
          { kind: 'number', value: 5 },
          { kind: 'number', value: 9 },
        ],
      },
    )
    expect(session.awaitingId).toBe('a')
    expect(() => session.dispatch({ playerId: 'b', action: 'hit' })).toThrow()
    session.dispatch({ playerId: 'a', action: 'stay' })
    expect(session.awaitingId).toBe('b')
  })

  it('bots act through botStep in a vs-bots session', () => {
    const session = new LocalSession(
      {
        players: [
          { id: 'human', name: 'Ana' },
          { id: 'bot-1', name: 'Nova', isBot: true },
          { id: 'bot-2', name: 'Pixel', isBot: true },
        ],
        targetScore: 40,
        passAndPlay: false,
      },
      { rng: seededRng(99) },
    )
    for (let step = 0; step < 5000 && session.state.phase !== 'gameEnd'; step++) {
      if (session.state.phase === 'roundEnd') {
        session.dispatch({ action: 'nextRound' })
      } else if (session.awaitingBot) {
        expect(session.botStep()).toBe(true)
      } else {
        const actorId = session.awaitingId!
        if (session.state.pending) {
          session.dispatch({
            playerId: actorId,
            action: 'target',
            targetId: session.state.pending.validTargetIds[0],
          })
        } else {
          session.dispatch({ playerId: actorId, action: 'stay' })
        }
      }
    }
    expect(session.state.phase).toBe('gameEnd')
  })
})
