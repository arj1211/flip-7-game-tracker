/**
 * Domain model and pure game logic for the Flip 7 tracker.
 *
 * Storage is deliberately boring: a game owns its players and rounds, and
 * each round owns a points value per player. Everything a user sees beyond
 * that — totals, rankings, the winner, per-player stats, all-time wins — is
 * derived from those rows, never stored, so editing or deleting a round can
 * never leave a cached total out of sync.
 */

export interface Player {
  id: string
  name: string
  colorIndex: number
}

export interface Round {
  id: string
  createdAt: string
  /** Points by player id. A missing entry means 0 (bust). */
  scores: Record<string, number>
}

export interface Game {
  id: string
  createdAt: string
  targetScore: number
  /** True when the table chose to keep playing after someone crossed the target. */
  continued: boolean
  players: Player[]
  rounds: Round[]
}

export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 12
export const MAX_NAME_LENGTH = 30
export const MIN_TARGET = 10
export const MAX_TARGET = 10_000
export const MAX_ROUND_POINTS = 500
export const DEFAULT_TARGET = 200

export const PLAYER_COLORS = [
  '#e4572e',
  '#2e86ab',
  '#f2b134',
  '#7fb069',
  '#9b5de5',
  '#ef476f',
  '#06d6a0',
  '#118ab2',
  '#ffd166',
  '#8ac926',
  '#ff70a6',
  '#4cc9f0',
] as const

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function cleanName(name: string): string {
  const trimmed = name.trim().slice(0, MAX_NAME_LENGTH)
  if (!trimmed) throw new Error('Player names cannot be empty.')
  return trimmed
}

function cleanTarget(targetScore: number): number {
  if (!Number.isInteger(targetScore) || targetScore < MIN_TARGET || targetScore > MAX_TARGET) {
    throw new Error(`Target score must be a whole number between ${MIN_TARGET} and ${MAX_TARGET}.`)
  }
  return targetScore
}

function cleanScores(game: Game, scores: Record<string, number>): Record<string, number> {
  const known = new Set(game.players.map((p) => p.id))
  const cleaned: Record<string, number> = {}
  for (const [playerId, points] of Object.entries(scores)) {
    if (!known.has(playerId)) continue
    if (!Number.isInteger(points) || points < 0 || points > MAX_ROUND_POINTS) {
      throw new Error(`Round points must be a whole number between 0 and ${MAX_ROUND_POINTS}.`)
    }
    cleaned[playerId] = points
  }
  return cleaned
}

export function createGame(playerNames: string[], targetScore: number = DEFAULT_TARGET): Game {
  const names = playerNames.map(cleanName)
  if (names.length < MIN_PLAYERS || names.length > MAX_PLAYERS) {
    throw new Error(`A game needs between ${MIN_PLAYERS} and ${MAX_PLAYERS} players.`)
  }
  return {
    id: newId(),
    createdAt: new Date().toISOString(),
    targetScore: cleanTarget(targetScore),
    continued: false,
    players: names.map((name, i) => ({ id: newId(), name, colorIndex: i % PLAYER_COLORS.length })),
    rounds: [],
  }
}

export function addPlayer(game: Game, name: string): Game {
  if (game.players.length >= MAX_PLAYERS) {
    throw new Error(`A game can have at most ${MAX_PLAYERS} players.`)
  }
  const player: Player = {
    id: newId(),
    name: cleanName(name),
    colorIndex: game.players.length % PLAYER_COLORS.length,
  }
  return { ...game, players: [...game.players, player] }
}

export function removePlayer(game: Game, playerId: string): Game {
  if (game.players.length <= MIN_PLAYERS) {
    throw new Error(`A game needs at least ${MIN_PLAYERS} players.`)
  }
  return {
    ...game,
    players: game.players.filter((p) => p.id !== playerId),
    rounds: game.rounds.map((round) => {
      const scores = { ...round.scores }
      delete scores[playerId]
      return { ...round, scores }
    }),
  }
}

export function renamePlayer(game: Game, playerId: string, name: string): Game {
  const cleaned = cleanName(name)
  return {
    ...game,
    players: game.players.map((p) => (p.id === playerId ? { ...p, name: cleaned } : p)),
  }
}

export function setTargetScore(game: Game, targetScore: number): Game {
  return { ...game, targetScore: cleanTarget(targetScore) }
}

export function setContinued(game: Game, continued: boolean): Game {
  return { ...game, continued }
}

export function addRound(game: Game, scores: Record<string, number>): Game {
  const round: Round = {
    id: newId(),
    createdAt: new Date().toISOString(),
    scores: cleanScores(game, scores),
  }
  return { ...game, rounds: [...game.rounds, round] }
}

export function updateRound(game: Game, roundId: string, scores: Record<string, number>): Game {
  const cleaned = cleanScores(game, scores)
  return {
    ...game,
    rounds: game.rounds.map((round) => (round.id === roundId ? { ...round, scores: cleaned } : round)),
  }
}

export function deleteRound(game: Game, roundId: string): Game {
  return { ...game, rounds: game.rounds.filter((round) => round.id !== roundId) }
}

/** Total points per player id, derived from round scores. */
export function totals(game: Game): Record<string, number> {
  const result: Record<string, number> = {}
  for (const player of game.players) result[player.id] = 0
  for (const round of game.rounds) {
    for (const player of game.players) {
      result[player.id] += round.scores[player.id] ?? 0
    }
  }
  return result
}

export interface Standing {
  player: Player
  total: number
  pointsToWin: number
  bestRound: number
  busts: number
  average: number
}

/** Players ranked by total, highest first, with derived per-player stats. */
export function standings(game: Game): Standing[] {
  const totalByPlayer = totals(game)
  return game.players
    .map((player) => {
      const perRound = game.rounds.map((round) => round.scores[player.id] ?? 0)
      const total = totalByPlayer[player.id]
      return {
        player,
        total,
        pointsToWin: Math.max(0, game.targetScore - total),
        bestRound: perRound.length ? Math.max(...perRound) : 0,
        busts: perRound.filter((points) => points === 0).length,
        average: perRound.length ? total / perRound.length : 0,
      }
    })
    .sort((a, b) => b.total - a.total)
}

/**
 * The winner, once someone has crossed the target: the highest total.
 * Returns null while the game is still live, or after the table chose to
 * keep playing past the target.
 */
export function winner(game: Game): Standing | null {
  if (game.continued || game.rounds.length === 0) return null
  const [leader] = standings(game)
  return leader && leader.total >= game.targetScore ? leader : null
}

/** Running total per player after each round, aligned with game.rounds. */
export function runningTotals(game: Game): Record<string, number>[] {
  const running: Record<string, number> = {}
  for (const player of game.players) running[player.id] = 0
  return game.rounds.map((round) => {
    for (const player of game.players) {
      running[player.id] += round.scores[player.id] ?? 0
    }
    return { ...running }
  })
}

/** Wins per player name across every finished game, most wins first. */
export function allTimeWins(games: Game[]): { name: string; wins: number }[] {
  const wins = new Map<string, number>()
  for (const game of games) {
    const gameWinner = winner(game)
    if (gameWinner) wins.set(gameWinner.player.name, (wins.get(gameWinner.player.name) ?? 0) + 1)
  }
  return [...wins.entries()]
    .map(([name, count]) => ({ name, wins: count }))
    .sort((a, b) => b.wins - a.wins)
}
