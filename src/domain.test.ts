import { describe, expect, it } from 'vitest'
import {
  addPlayer,
  addRound,
  allTimeWins,
  createGame,
  deleteRound,
  removePlayer,
  runningTotals,
  setContinued,
  standings,
  totals,
  updateRound,
  winner,
} from './domain'

function gameWithRounds() {
  let game = createGame(['Maya', 'Ruth', 'Sam'], 200)
  const [priya, amma, arjun] = game.players
  game = addRound(game, { [priya.id]: 25, [amma.id]: 65, [arjun.id]: 0 })
  game = addRound(game, { [priya.id]: 59, [amma.id]: 0, [arjun.id]: 36 })
  game = addRound(game, { [priya.id]: 53, [amma.id]: 73, [arjun.id]: 38 })
  return { game, priya, amma, arjun }
}

describe('createGame', () => {
  it('creates players with colors and no rounds', () => {
    const game = createGame(['A', 'B'])
    expect(game.players).toHaveLength(2)
    expect(game.rounds).toHaveLength(0)
    expect(game.targetScore).toBe(200)
  })

  it('rejects too few players and blank names', () => {
    expect(() => createGame(['Solo'])).toThrow()
    expect(() => createGame(['A', '  '])).toThrow()
  })
})

describe('totals and standings', () => {
  it('derives totals from round scores', () => {
    const { game, priya, amma, arjun } = gameWithRounds()
    expect(totals(game)).toEqual({ [priya.id]: 137, [amma.id]: 138, [arjun.id]: 74 })
  })

  it('ranks by total and derives stats', () => {
    const { game } = gameWithRounds()
    const [first, second, third] = standings(game)
    expect(first.player.name).toBe('Ruth')
    expect(first.pointsToWin).toBe(62)
    expect(first.bestRound).toBe(73)
    expect(first.busts).toBe(1)
    expect(second.player.name).toBe('Maya')
    expect(third.average).toBeCloseTo(74 / 3)
  })

  it('treats missing scores as busts', () => {
    let game = createGame(['A', 'B'])
    game = addRound(game, { [game.players[0].id]: 30 })
    expect(totals(game)[game.players[1].id]).toBe(0)
    expect(standings(game)[1].busts).toBe(1)
  })

  it('rejects out-of-range points', () => {
    const game = createGame(['A', 'B'])
    expect(() => addRound(game, { [game.players[0].id]: -1 })).toThrow()
    expect(() => addRound(game, { [game.players[0].id]: 501 })).toThrow()
    expect(() => addRound(game, { [game.players[0].id]: 12.5 })).toThrow()
  })
})

describe('editing history', () => {
  it('updates and deletes rounds, keeping totals derived', () => {
    const { game, priya } = gameWithRounds()
    const edited = updateRound(game, game.rounds[0].id, { [priya.id]: 100 })
    expect(totals(edited)[priya.id]).toBe(212)

    const deleted = deleteRound(game, game.rounds[2].id)
    expect(totals(deleted)[priya.id]).toBe(84)
  })

  it('computes running totals per round', () => {
    const { game, priya } = gameWithRounds()
    expect(runningTotals(game).map((row) => row[priya.id])).toEqual([25, 84, 137])
  })
})

describe('winner', () => {
  it('is null until someone crosses the target', () => {
    const { game } = gameWithRounds()
    expect(winner(game)).toBeNull()
  })

  it('crowns the highest total once the target is crossed', () => {
    let { game, priya, amma } = gameWithRounds()
    game = addRound(game, { [priya.id]: 66, [amma.id]: 50 })
    expect(winner(game)?.player.name).toBe('Maya')
    expect(winner(game)?.total).toBe(203)
  })

  it('stays null when the table keeps playing', () => {
    let { game, priya } = gameWithRounds()
    game = addRound(game, { [priya.id]: 100 })
    game = setContinued(game, true)
    expect(winner(game)).toBeNull()
  })
})

describe('players', () => {
  it('adds a player mid-game starting on 0', () => {
    const { game } = gameWithRounds()
    const withNew = addPlayer(game, 'Nina')
    expect(withNew.players).toHaveLength(4)
    expect(totals(withNew)[withNew.players[3].id]).toBe(0)
  })

  it('removes a player and their scores', () => {
    const { game, arjun } = gameWithRounds()
    const removed = removePlayer(game, arjun.id)
    expect(removed.players).toHaveLength(2)
    expect(removed.rounds[0].scores[arjun.id]).toBeUndefined()
  })
})

describe('allTimeWins', () => {
  it('tallies wins by name across finished games', () => {
    let first = createGame(['Maya', 'Sam'], 50)
    first = addRound(first, { [first.players[0].id]: 60, [first.players[1].id]: 10 })
    let second = createGame(['Maya', 'Sam'], 50)
    second = addRound(second, { [second.players[0].id]: 55, [second.players[1].id]: 20 })
    const unfinished = createGame(['Maya', 'Sam'], 50)
    expect(allTimeWins([first, second, unfinished])).toEqual([{ name: 'Maya', wins: 2 }])
  })
})
