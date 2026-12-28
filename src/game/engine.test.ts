import { describe, expect, it } from 'vitest'
import {
  buildDeck,
  chooseTarget,
  createEngineGame,
  handScore,
  hit,
  seededRng,
  startRound,
  stay,
  toPublicState,
  type Card,
  type GameState,
} from './engine'
import { botAction, botChooseTarget, botShouldHit } from './bots'

const n = (value: number): Card => ({ kind: 'number', value })
const plus = (value: number): Card => ({ kind: 'plus', value })
const x2: Card = { kind: 'times2' }
const freeze: Card = { kind: 'freeze' }
const flipThree: Card = { kind: 'flipThree' }
const secondChance: Card = { kind: 'secondChance' }

function game(deck: Card[], target = 200, names = ['Ana', 'Ben']): GameState {
  const seeds = names.map((name, i) => ({ id: `p${i + 1}`, name }))
  return startRound(createEngineGame(seeds, target), seededRng(1), deck)
}

const byId = (state: GameState, id: string) => state.players.find((p) => p.id === id)!

describe('deck', () => {
  it('has 94 cards with official counts', () => {
    const deck = buildDeck()
    expect(deck).toHaveLength(94)
    const count = (pred: (c: Card) => boolean) => deck.filter(pred).length
    for (let value = 0; value <= 12; value++) {
      expect(count((c) => c.kind === 'number' && c.value === value)).toBe(value === 0 ? 1 : value)
    }
    expect(count((c) => c.kind === 'number')).toBe(79)
    expect(count((c) => c.kind === 'plus')).toBe(5)
    expect(count((c) => c.kind === 'times2')).toBe(1)
    expect(count((c) => c.kind === 'freeze')).toBe(3)
    expect(count((c) => c.kind === 'flipThree')).toBe(3)
    expect(count((c) => c.kind === 'secondChance')).toBe(3)
  })
})

describe('busting and Second Chance', () => {
  it('busts on a duplicate number and scores 0', () => {
    let state = game([n(5), n(9), n(5)])
    state = hit(state, 'p1')
    expect(byId(state, 'p1').status).toBe('busted')
    expect(byId(state, 'p1').bustCard).toBe(5)
    expect(byId(state, 'p2').bustCard).toBeNull()
    state = stay(state, 'p2')
    expect(state.phase).toBe('roundEnd')
    expect(state.lastRoundScores).toEqual({ p1: 0, p2: 9 })
  })

  it('Second Chance discards the duplicate and saves the player', () => {
    let state = game([secondChance, n(9), n(5), n(3), n(5)])
    expect(byId(state, 'p1').secondChance).toBe(true)
    state = hit(state, 'p1') // 5
    state = hit(state, 'p2') // 3
    state = hit(state, 'p1') // duplicate 5, saved
    const p1 = byId(state, 'p1')
    expect(p1.status).toBe('active')
    expect(p1.numbers).toEqual([5])
    expect(p1.secondChance).toBe(false)
    expect(p1.bustCard).toBeNull()
  })

  it('passes a Second Chance when already holding one', () => {
    let state = game([secondChance, n(9), secondChance])
    state = hit(state, 'p1')
    expect(state.pending).toEqual({
      type: 'secondChancePass',
      chooserId: 'p1',
      validTargetIds: ['p2'],
    })
    state = chooseTarget(state, 'p1', 'p2')
    expect(byId(state, 'p2').secondChance).toBe(true)
    expect(byId(state, 'p1').secondChance).toBe(true)
  })

  it('discards a Second Chance when nobody can take it', () => {
    let state = game([secondChance, secondChance, secondChance])
    state = hit(state, 'p1')
    expect(state.pending).toBeNull()
    expect(state.discard).toContainEqual(secondChance)
  })
})

describe('action cards', () => {
  it('Freeze banks the target and removes them from the round', () => {
    let state = game([n(6), n(9), freeze])
    state = hit(state, 'p1')
    expect(state.pending?.type).toBe('freeze')
    state = chooseTarget(state, 'p1', 'p2')
    expect(byId(state, 'p2').status).toBe('frozen')
    expect(byId(state, 'p2').roundScore).toBe(9)
    // Turn passes back to p1 because p2 is out.
    expect(state.players[state.turnIndex].id).toBe('p1')
    state = stay(state, 'p1')
    expect(state.lastRoundScores).toEqual({ p1: 6, p2: 9 })
  })

  it('an action dealt at the start pauses dealing until targeted', () => {
    let state = game([freeze, n(9)], 200)
    expect(state.phase).toBe('dealing')
    expect(state.pending?.chooserId).toBe('p1')
    state = chooseTarget(state, 'p1', 'p1') // self-freeze with no cards
    expect(byId(state, 'p1').status).toBe('frozen')
    expect(byId(state, 'p2').numbers).toEqual([9])
    expect(state.phase).toBe('playing')
    expect(state.players[state.turnIndex].id).toBe('p2')
  })

  it('Flip Three draws three cards for the target', () => {
    let state = game([n(5), n(9), flipThree, n(2), n(3), n(4)])
    state = hit(state, 'p1')
    state = chooseTarget(state, 'p1', 'p2')
    expect(byId(state, 'p2').numbers).toEqual([9, 2, 3, 4])
    expect(state.players[state.turnIndex].id).toBe('p2')
  })

  it('Flip Three stops early on bust and drops queued actions', () => {
    let state = game([n(5), n(9), flipThree, freeze, n(9), n(2)])
    state = hit(state, 'p1')
    state = chooseTarget(state, 'p1', 'p2')
    // p2 draws Freeze (queued), then duplicate 9 and busts: queue dropped.
    expect(byId(state, 'p2').status).toBe('busted')
    expect(state.pending).toBeNull()
    expect(state.queuedActions).toEqual([])
  })

  it('actions drawn inside Flip Three resolve after the three draws', () => {
    let state = game([n(5), n(9), flipThree, freeze, n(3), n(4)])
    state = hit(state, 'p1')
    state = chooseTarget(state, 'p1', 'p2')
    expect(byId(state, 'p2').numbers).toEqual([9, 3, 4])
    expect(state.pending).toMatchObject({ type: 'freeze', chooserId: 'p2' })
    state = chooseTarget(state, 'p2', 'p1')
    expect(byId(state, 'p1').status).toBe('frozen')
    expect(byId(state, 'p1').roundScore).toBe(5)
  })
})

describe('scoring', () => {
  it('Flip 7 ends the round immediately with a +15 bonus', () => {
    let state = game([n(0), n(12), n(1), n(2), n(3), n(4), n(5), n(6)])
    state = hit(state, 'p1') // 1
    state = stay(state, 'p2')
    for (let i = 0; i < 5; i++) state = hit(state, 'p1') // 2,3,4,5,6
    expect(state.phase).toBe('roundEnd')
    expect(state.flip7PlayerId).toBe('p1')
    expect(state.lastRoundScores).toEqual({ p1: 21 + 15, p2: 12 })
  })

  it('x2 doubles only the number sum, then plus modifiers add', () => {
    let state = game([plus(10), n(9), x2, n(5)])
    state = hit(state, 'p1') // x2
    state = stay(state, 'p2')
    state = hit(state, 'p1') // 5
    expect(handScore(byId(state, 'p1'))).toBe(5 * 2 + 10)
    state = stay(state, 'p1')
    expect(state.lastRoundScores).toEqual({ p1: 20, p2: 9 })
  })

  it('modifiers do not count toward the seven unique numbers', () => {
    let state = game([plus(2), n(12), n(1), n(2), n(3), n(4), n(5), n(6), n(7)])
    state = hit(state, 'p1')
    state = stay(state, 'p2')
    for (let i = 0; i < 5; i++) state = hit(state, 'p1')
    // Six unique numbers plus a modifier: not a Flip 7 yet.
    expect(state.phase).toBe('playing')
    state = hit(state, 'p1') // seventh unique number
    expect(state.phase).toBe('roundEnd')
    expect(state.flip7PlayerId).toBe('p1')
  })
})

describe('game end', () => {
  it('highest total at or over target wins at round end', () => {
    let state = game([n(12), n(9)], 10)
    state = stay(state, 'p1')
    state = stay(state, 'p2')
    expect(state.phase).toBe('gameEnd')
    expect(state.winnerId).toBe('p1')
  })

  it('a tie at the top over target plays another round', () => {
    let state = game([n(12), n(12)], 10)
    state = stay(state, 'p1')
    state = stay(state, 'p2')
    expect(state.phase).toBe('roundEnd')
    expect(state.winnerId).toBeNull()
    state = startRound(state, seededRng(2), [n(3), n(5)]) // p2 dealt 3, p1 dealt 5
    // Round 2 starts with p2.
    state = stay(state, 'p2')
    state = stay(state, 'p1')
    expect(state.phase).toBe('gameEnd')
    expect(state.winnerId).toBe('p1')
    expect(byId(state, 'p1').total).toBe(17)
  })
})

describe('deck exhaustion and public state', () => {
  it('reshuffles excluding cards in hands when the deck runs out', () => {
    let state = game([n(5), n(9)])
    state = hit(state, 'p1', seededRng(7))
    expect(state.log).toContain('Deck reshuffled.')
    expect(state.deck.length).toBeGreaterThan(0)
  })

  it('public state hides deck order but keeps the count', () => {
    const state = game([n(5), n(9), n(3)])
    const pub = toPublicState(state)
    expect('deck' in pub).toBe(false)
    expect(pub.deckCount).toBe(1)
    expect(pub.players).toHaveLength(2)
  })
})

describe('bots', () => {
  function botState(numbers: number[], extra: Partial<GameState['players'][number]> = {}) {
    const state = createEngineGame(
      ['Ana', 'Ben', 'Cid', 'Dee'].map((name, i) => ({ id: `p${i + 1}`, name })),
      200,
    )
    state.phase = 'playing'
    Object.assign(state.players[0], { numbers, ...extra })
    return state
  }

  it('hits below and stays at the 3-card threshold of 27', () => {
    expect(botShouldHit(botState([10, 9, 7]), 'p1')).toBe(true)
    expect(botShouldHit(botState([10, 9, 8]), 'p1')).toBe(false)
  })

  it('chases Flip 7 with 6 cards up to 38', () => {
    expect(botShouldHit(botState([12, 11, 8, 4, 2, 0]), 'p1')).toBe(true)
    expect(botShouldHit(botState([12, 11, 8, 4, 2, 1]), 'p1')).toBe(false)
  })

  it('always hits with a Second Chance', () => {
    expect(botShouldHit(botState([12, 11, 10], { secondChance: true }), 'p1')).toBe(true)
  })

  it('lowers the threshold with plus modifiers', () => {
    // Sum 24 with +10: threshold drops from 27 to 23, so stay.
    expect(botShouldHit(botState([12, 8, 4], { modifiers: [plus(10)] }), 'p1')).toBe(false)
    expect(botShouldHit(botState([12, 8, 4]), 'p1')).toBe(true)
  })

  it('must hit when staying loses to a banked score over target', () => {
    const state = botState([5], { total: 190 })
    Object.assign(state.players[1], { status: 'stayed', roundScore: 10, total: 195 })
    expect(botShouldHit(state, 'p1')).toBe(true)
  })

  it('stays when safely ahead over target', () => {
    const state = botState([10], { total: 195, secondChance: true })
    expect(botShouldHit(state, 'p1')).toBe(false)
  })

  it('freezes the projected leader and flip-threes the riskiest hand', () => {
    const state = botState([3])
    Object.assign(state.players[1], { numbers: [12, 11], total: 100 })
    Object.assign(state.players[2], { numbers: [12, 10, 9], total: 0 })
    state.pending = { type: 'freeze', chooserId: 'p1', validTargetIds: ['p1', 'p2', 'p3', 'p4'] }
    expect(botChooseTarget(state, 'p1')).toBe('p2')
    state.pending = { type: 'flipThree', chooserId: 'p1', validTargetIds: ['p1', 'p2', 'p3', 'p4'] }
    expect(botChooseTarget(state, 'p1')).toBe('p3')
    state.players[2].secondChance = true
    expect(botChooseTarget(state, 'p1')).toBe('p2')
  })

  it('plays a complete 6-player bot game to a winner without stalling', () => {
    const rng = seededRng(42)
    let state = startRound(
      createEngineGame(
        ['Ana', 'Ben', 'Cid', 'Dee', 'Eli', 'Fay'].map((name, i) => ({
          id: `p${i + 1}`,
          name,
          isBot: true,
        })),
        200,
      ),
      rng,
    )
    for (let step = 0; step < 5000 && state.phase !== 'gameEnd'; step++) {
      if (state.phase === 'roundEnd') {
        state = startRound(state, rng)
        continue
      }
      const actorId = state.pending?.chooserId ?? state.players[state.turnIndex].id
      const action = botAction(state, actorId)
      expect(action).not.toBeNull()
      if (!action) break
      if (action.type === 'hit') state = hit(state, actorId, rng)
      else if (action.type === 'stay') state = stay(state, actorId, rng)
      else state = chooseTarget(state, actorId, action.targetId, rng)
    }
    expect(state.phase).toBe('gameEnd')
    expect(state.winnerId).not.toBeNull()
    expect(byId(state, state.winnerId!).total).toBeGreaterThanOrEqual(200)
  })
})
