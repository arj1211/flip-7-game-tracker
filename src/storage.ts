import type { Game } from './domain'

/**
 * Persistence is localStorage only: the whole app state is one JSON document.
 * That keeps the tracker deployable as a static site (e.g. GitHub Pages)
 * with no backend. The domain layer in domain.ts is storage-agnostic, so
 * swapping this module for an API client would not change any game logic.
 */

const STORAGE_KEY = 'flip-7-game-tracker:v1'

export interface AppState {
  games: Game[]
  activeGameId: string | null
}

export const emptyState: AppState = { games: [], activeGameId: null }

function isGame(value: unknown): value is Game {
  if (typeof value !== 'object' || value === null) return false
  const game = value as Partial<Game>
  return (
    typeof game.id === 'string' &&
    typeof game.targetScore === 'number' &&
    Array.isArray(game.players) &&
    Array.isArray(game.rounds)
  )
}

export function loadState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return emptyState
    const parsed = JSON.parse(raw) as Partial<AppState>
    const games = Array.isArray(parsed.games) ? parsed.games.filter(isGame) : []
    const activeGameId =
      typeof parsed.activeGameId === 'string' && games.some((g) => g.id === parsed.activeGameId)
        ? parsed.activeGameId
        : (games[0]?.id ?? null)
    return { games, activeGameId }
  } catch {
    return emptyState
  }
}

export function saveState(state: AppState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Storage full or unavailable (private mode): the game still works
    // in memory for the session, it just will not survive a reload.
  }
}
