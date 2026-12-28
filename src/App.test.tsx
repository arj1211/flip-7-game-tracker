// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import GameTable from './game/GameTable'
import type { PublicGameState } from './game/engine'

/**
 * Play tests: drive the real UI (mode select, setups, Hit/Stay, target
 * picker, round summary) the way a player would.
 */

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** Click through whatever the game asks (target picker / Stay) until the
 * round summary appears, advancing bot timers along the way. */
function playUntilRoundSummary(maxSteps = 200): void {
  for (let step = 0; step < maxSteps; step++) {
    if (screen.queryByText(/Round \d+ scores/)) return
    const stay = screen.queryByRole('button', { name: /^Stay/ })
    if (stay) {
      fireEvent.click(stay)
      continue
    }
    // Target picker buttons live in the turn banner.
    const banner = screen.queryByLabelText('Current turn')
    const targetButton = banner?.querySelector('button')
    if (targetButton) {
      fireEvent.click(targetButton)
      continue
    }
    act(() => {
      vi.advanceTimersByTime(800) // let a bot act
    })
  }
  throw new Error('Round summary never appeared')
}

describe('mode select', () => {
  it('shows all four modes and opens the score tracker', () => {
    render(<App />)
    expect(screen.getByRole('button', { name: /Score tracker/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Play vs bots/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Local multiplayer/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Online multiplayer/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Score tracker/ }))
    expect(screen.getByRole('heading', { name: 'New game' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    expect(screen.getByRole('button', { name: /Play vs bots/ })).toBeTruthy()
  })

  it('opens the online screen with create/join controls', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: /Online multiplayer/ }))
    expect(screen.getByRole('button', { name: 'Create room' })).toBeTruthy()
    expect(screen.getByPlaceholderText('Room code')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Join room' })).toBeTruthy()
  })
})

describe('play vs bots (UI)', () => {
  it('sets up, plays a round with Hit/Stay, and reaches the round summary', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: /Play vs bots/ }))
    fireEvent.change(screen.getByPlaceholderText('Your name'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByLabelText(/Bots/), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }))

    expect(screen.getByText(/Round 1 · target 200/)).toBeTruthy()
    expect(screen.getAllByText('Ana').length).toBeGreaterThan(0)
    // Exactly one YOU badge: the human, never the bots.
    expect(screen.getAllByText('you')).toHaveLength(1)
    expect(screen.getByLabelText('Game log')).toBeTruthy()

    // Hit once if it's our turn, then stay through to the summary.
    const hit = screen.queryByRole('button', { name: 'Hit' })
    if (hit) fireEvent.click(hit)
    playUntilRoundSummary()
    expect(screen.getByRole('button', { name: 'Next round' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Next round' }))
    expect(screen.getByText(/Round 2 · target 200/)).toBeTruthy()
  })
})

describe('local multiplayer (UI)', () => {
  it('sets up named players, pass-and-play to the round summary', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: /Local multiplayer/ }))
    fireEvent.change(screen.getByPlaceholderText('Player 1'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByPlaceholderText('Player 2'), { target: { value: 'Ben' } })
    fireEvent.change(screen.getByPlaceholderText('Player 3'), { target: { value: '' } })
    fireEvent.change(screen.getByPlaceholderText('Player 4'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }))

    expect(screen.getByText(/Round 1 · target 200/)).toBeTruthy()
    // Pass-and-play: nobody is "you" — the turn banner names the player.
    expect(screen.queryAllByText('you')).toHaveLength(0)
    playUntilRoundSummary()
    expect(screen.getByText(/Round 1 scores/)).toBeTruthy()
  })

  it('requires at least two names', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: /Local multiplayer/ }))
    fireEvent.change(screen.getByPlaceholderText('Player 1'), { target: { value: 'Ana' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }))
    expect(screen.getByRole('alert').textContent).toMatch(/at least 2/)
  })
})

describe('game table target picker', () => {
  function craftedState(overrides: Partial<PublicGameState> = {}): PublicGameState {
    return {
      targetScore: 200,
      players: [
        {
          id: 'a', name: 'Ana', colorIndex: 0, isBot: false, connected: true,
          status: 'active', numbers: [6], modifiers: [], secondChance: false, bustCard: null,
          total: 0, roundScore: null,
        },
        {
          id: 'b', name: 'Ben', colorIndex: 1, isBot: false, connected: true,
          status: 'active', numbers: [9], modifiers: [], secondChance: false, bustCard: null,
          total: 0, roundScore: null,
        },
      ],
      discard: [],
      round: 1,
      phase: 'playing',
      turnIndex: 0,
      pending: { type: 'freeze', chooserId: 'a', validTargetIds: ['a', 'b'] },
      log: ['Ana drew Freeze.'],
      lastRoundScores: null,
      flip7PlayerId: null,
      winnerId: null,
      startIndex: 0,
      dealOrder: [0, 1],
      dealIndex: null,
      flipThree: null,
      queuedActions: [],
      turnAdvanceFromId: 'a',
      deckCount: 80,
      ...overrides,
    }
  }

  it('resolves a Freeze target choice through the picker', () => {
    const onChooseTarget = vi.fn()
    render(
      <GameTable
        state={craftedState()}
        localPlayerIds={new Set(['a'])}
        onHit={vi.fn()}
        onStay={vi.fn()}
        onChooseTarget={onChooseTarget}
        onNextRound={vi.fn()}
        onExit={vi.fn()}
      />,
    )
    expect(screen.getByText(/choose who to Freeze/)).toBeTruthy()
    // Banked total vs current hand is explicit: Ana total 0, hand +6.
    expect(screen.getByText(/\(\+6 hand = 6\)/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ben' }))
    expect(onChooseTarget).toHaveBeenCalledWith('a', 'b')
  })

  it('shows Hit/Stay only to the local player whose turn it is', () => {
    const onHit = vi.fn()
    const onStay = vi.fn()
    render(
      <GameTable
        state={craftedState({ pending: null })}
        localPlayerIds={new Set(['a'])}
        onHit={onHit}
        onStay={onStay}
        onChooseTarget={vi.fn()}
        onNextRound={vi.fn()}
        onExit={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Hit' }))
    expect(onHit).toHaveBeenCalledWith('a')
    fireEvent.click(screen.getByRole('button', { name: /Stay \(6\)/ }))
    expect(onStay).toHaveBeenCalledWith('a')
  })

  it('hides controls from a remote player and shows the round summary', () => {
    render(
      <GameTable
        state={craftedState({
          pending: null,
          phase: 'roundEnd',
          lastRoundScores: { a: 6, b: 0 },
          players: [
            {
              id: 'a', name: 'Ana', colorIndex: 0, isBot: false, connected: true,
              status: 'stayed', numbers: [6], modifiers: [], secondChance: false, bustCard: null,
              total: 6, roundScore: 6,
            },
            {
              id: 'b', name: 'Ben', colorIndex: 1, isBot: false, connected: true,
              status: 'busted', numbers: [9], modifiers: [], secondChance: false, bustCard: 9,
              total: 0, roundScore: 0,
            },
          ],
        })}
        localPlayerIds={new Set(['b'])}
        onHit={vi.fn()}
        onStay={vi.fn()}
        onChooseTarget={vi.fn()}
        onNextRound={null}
        onExit={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Hit' })).toBeNull()
    // The duplicate that busted Ben is shown in his hand, marked as bust.
    expect(screen.getByLabelText('9, duplicate bust card')).toBeTruthy()
    expect(screen.getByText(/Round 1 scores/)).toBeTruthy()
    expect(screen.getByText(/Waiting for the host/)).toBeTruthy()
  })
})
