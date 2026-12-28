import { useState } from 'react'
import Tracker from './Tracker'
import LocalGame, { type LocalGameConfig } from './game/LocalGame'
import OnlineGame from './game/Online'
import { DEFAULT_TARGET, MAX_PLAYERS, MIN_PLAYERS, PLAYER_COLORS } from './domain'
import './App.css'
import './game/game.css'

type Screen = 'home' | 'tracker' | 'bots-setup' | 'local-setup' | 'local-game' | 'online'

const BOT_NAMES = [
  'Nova', 'Pixel', 'Echo', 'Bolt', 'Vega', 'Orbit',
  'Zippy', 'Comet', 'Astro', 'Robo', 'Turbo',
]

function roomCodeFromUrl(): string | undefined {
  const code = new URLSearchParams(window.location.search).get('room')
  return code ? code.toUpperCase() : undefined
}

export default function App() {
  const [initialRoom] = useState(roomCodeFromUrl)
  const [screen, setScreen] = useState<Screen>(initialRoom ? 'online' : 'home')
  const [localConfig, setLocalConfig] = useState<LocalGameConfig | null>(null)

  // Bot setup
  const [botPlayerName, setBotPlayerName] = useState('')
  const [botCount, setBotCount] = useState(3)
  const [botTarget, setBotTarget] = useState(String(DEFAULT_TARGET))

  // Local multiplayer setup
  const [localNames, setLocalNames] = useState<string[]>(['', '', '', ''])
  const [localTarget, setLocalTarget] = useState(String(DEFAULT_TARGET))
  const [setupError, setSetupError] = useState<string | null>(null)

  const parseTarget = (raw: string): number | null => {
    const value = Number(raw)
    return Number.isInteger(value) && value >= 10 && value <= 10000 ? value : null
  }

  const startBotGame = () => {
    const target = parseTarget(botTarget)
    if (target === null) {
      setSetupError('Target score must be a whole number between 10 and 10000.')
      return
    }
    setSetupError(null)
    setLocalConfig({
      players: [
        { id: 'human', name: botPlayerName.trim() || 'You' },
        ...BOT_NAMES.slice(0, botCount).map((name, i) => ({
          id: `bot-${i + 1}`,
          name,
          isBot: true,
        })),
      ],
      targetScore: target,
      passAndPlay: false,
    })
    setScreen('local-game')
  }

  const startLocalGame = () => {
    const names = localNames.map((n) => n.trim()).filter(Boolean)
    const target = parseTarget(localTarget)
    if (names.length < MIN_PLAYERS) {
      setSetupError(`Enter at least ${MIN_PLAYERS} player names.`)
      return
    }
    if (target === null) {
      setSetupError('Target score must be a whole number between 10 and 10000.')
      return
    }
    setSetupError(null)
    setLocalConfig({
      players: names.map((name, i) => ({ id: `local-${i + 1}`, name })),
      targetScore: target,
      passAndPlay: true,
    })
    setScreen('local-game')
  }

  return (
    <main className="app">
      {screen !== 'tracker' && (
        <header className="app-header">
          <div>
            <h1>Flip 7</h1>
            <p>Track a real game, or play right here — vs bots, pass-and-play, or online.</p>
          </div>
          {screen !== 'home' && (
            <button type="button" className="ghost" onClick={() => setScreen('home')}>
              Home
            </button>
          )}
        </header>
      )}

      {setupError && screen !== 'home' && (
        <p className="error" role="alert">
          {setupError}
        </p>
      )}

      {screen === 'home' && (
        <div className="mode-grid">
          <button type="button" className="mode-card" onClick={() => setScreen('tracker')}>
            <strong>Score tracker</strong>
            <span>
              Playing with real cards? Enter each round's points and watch running totals,
              leaderboards, and the winner celebration.
            </span>
          </button>
          <button type="button" className="mode-card" onClick={() => setScreen('bots-setup')}>
            <strong>Play vs bots</strong>
            <span>Play a full game against 1–11 computer opponents.</span>
          </button>
          <button type="button" className="mode-card" onClick={() => setScreen('local-setup')}>
            <strong>Local multiplayer</strong>
            <span>2–12 players sharing this device, pass-and-play.</span>
          </button>
          <button type="button" className="mode-card" onClick={() => setScreen('online')}>
            <strong>Online multiplayer</strong>
            <span>Create a room, share the code, and play with friends on their own devices.</span>
          </button>
        </div>
      )}

      {screen === 'tracker' && <Tracker onExit={() => setScreen('home')} />}

      {screen === 'bots-setup' && (
        <section className="card" aria-label="Play vs bots setup">
          <h2>Play vs bots</h2>
          <div className="setup-names">
            <div className="setup-row">
              <span className="dot" style={{ background: PLAYER_COLORS[0] }} />
              <input
                value={botPlayerName}
                placeholder="Your name"
                maxLength={30}
                onChange={(e) => setBotPlayerName(e.target.value)}
              />
            </div>
          </div>
          <label className="target-field">
            Bots (1–11)
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={11}
              value={botCount}
              onChange={(e) =>
                setBotCount(Math.max(1, Math.min(11, Number(e.target.value) || 1)))
              }
            />
          </label>
          <label className="target-field">
            Target score
            <input
              type="number"
              inputMode="numeric"
              min={10}
              max={10000}
              value={botTarget}
              onChange={(e) => setBotTarget(e.target.value)}
            />
          </label>
          <div className="actions">
            <button type="button" className="primary" onClick={startBotGame}>
              Start game
            </button>
          </div>
        </section>
      )}

      {screen === 'local-setup' && (
        <section className="card" aria-label="Local multiplayer setup">
          <h2>Local multiplayer</h2>
          <p className="muted">Everyone plays on this device — pass it to whoever's turn it is.</p>
          <div className="setup-names">
            {localNames.map((name, index) => (
              <div className="setup-row" key={index}>
                <span
                  className="dot"
                  style={{ background: PLAYER_COLORS[index % PLAYER_COLORS.length] }}
                />
                <input
                  value={name}
                  placeholder={`Player ${index + 1}`}
                  maxLength={30}
                  onChange={(e) =>
                    setLocalNames((prev) => prev.map((n, i) => (i === index ? e.target.value : n)))
                  }
                />
                {localNames.length > MIN_PLAYERS && (
                  <button
                    type="button"
                    className="ghost small"
                    aria-label={`Remove player ${index + 1}`}
                    onClick={() => setLocalNames((prev) => prev.filter((_, i) => i !== index))}
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
          {localNames.length < MAX_PLAYERS && (
            <button
              type="button"
              className="ghost"
              onClick={() => setLocalNames((prev) => [...prev, ''])}
            >
              + Add player
            </button>
          )}
          <label className="target-field">
            Target score
            <input
              type="number"
              inputMode="numeric"
              min={10}
              max={10000}
              value={localTarget}
              onChange={(e) => setLocalTarget(e.target.value)}
            />
          </label>
          <div className="actions">
            <button type="button" className="primary" onClick={startLocalGame}>
              Start game
            </button>
          </div>
        </section>
      )}

      {screen === 'local-game' && localConfig && (
        <LocalGame config={localConfig} onExit={() => setScreen('home')} />
      )}

      {screen === 'online' && (
        <OnlineGame initialRoomCode={initialRoom} onExit={() => setScreen('home')} />
      )}
    </main>
  )
}
