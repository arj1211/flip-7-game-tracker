import { useEffect, useMemo, useState } from 'react'
import Celebration from './Celebration'
import {
  addPlayer,
  addRound,
  allTimeWins,
  createGame,
  DEFAULT_TARGET,
  deleteRound,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PLAYER_COLORS,
  removePlayer,
  renamePlayer,
  runningTotals,
  setContinued,
  setTargetScore,
  standings,
  updateRound,
  winner,
  type Game,
} from './domain'
import { loadState, saveState, type AppState } from './storage'
import './App.css'

function parseScores(
  game: Game,
  raw: Record<string, string>,
  busts: ReadonlySet<string>,
): Record<string, number> {
  const scores: Record<string, number> = {}
  for (const player of game.players) {
    if (busts.has(player.id)) {
      scores[player.id] = 0
      continue
    }
    const value = (raw[player.id] ?? '').trim()
    if (value === '') {
      scores[player.id] = 0
      continue
    }
    const points = Number(value)
    if (!Number.isInteger(points) || points < 0 || points > 500) {
      throw new Error(`${player.name}'s points must be a whole number between 0 and 500.`)
    }
    scores[player.id] = points
  }
  return scores
}

export default function Tracker({ onExit }: { onExit: () => void }) {
  const [state, setState] = useState<AppState>(loadState)
  const [showSetup, setShowSetup] = useState(state.games.length === 0)
  const [setupNames, setSetupNames] = useState<string[]>(['', '', '', ''])
  const [setupTarget, setSetupTarget] = useState(String(DEFAULT_TARGET))
  const [entry, setEntry] = useState<Record<string, string>>({})
  const [busts, setBusts] = useState<ReadonlySet<string>>(new Set())
  const [editingRoundId, setEditingRoundId] = useState<string | null>(null)
  const [editEntry, setEditEntry] = useState<Record<string, string>>({})
  const [newPlayerName, setNewPlayerName] = useState('')
  const [targetDraft, setTargetDraft] = useState('')
  const [burstKey, setBurstKey] = useState(0)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => saveState(state), [state])

  const game = useMemo(
    () => state.games.find((g) => g.id === state.activeGameId) ?? state.games[0] ?? null,
    [state],
  )
  const gameStandings = useMemo(() => (game ? standings(game) : []), [game])
  const gameWinner = useMemo(() => (game ? winner(game) : null), [game])
  const wins = useMemo(() => allTimeWins(state.games), [state.games])

  // Reset per-game drafts when switching games (render-time state adjustment).
  const [draftGameId, setDraftGameId] = useState<string | null>(null)
  if ((game?.id ?? null) !== draftGameId) {
    setDraftGameId(game?.id ?? null)
    setTargetDraft(game ? String(game.targetScore) : '')
    setEntry({})
    setBusts(new Set())
    setEditingRoundId(null)
  }

  const run = (action: () => void) => {
    try {
      setError(null)
      action()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
    }
  }

  const replaceGame = (updated: Game) =>
    setState((prev) => ({
      ...prev,
      games: prev.games.map((g) => (g.id === updated.id ? updated : g)),
    }))

  const startGame = (names: string[], target: number) =>
    run(() => {
      const created = createGame(names, target)
      setState((prev) => ({ games: [...prev.games, created], activeGameId: created.id }))
      setShowSetup(false)
    })

  const submitSetup = () =>
    startGame(
      setupNames.map((n) => n.trim()).filter(Boolean),
      Number(setupTarget),
    )

  const submitRound = () => {
    if (!game) return
    run(() => {
      replaceGame(addRound(game, parseScores(game, entry, busts)))
      setEntry({})
      setBusts(new Set())
    })
  }

  const toggleBust = (playerId: string) =>
    setBusts((prev) => {
      const next = new Set(prev)
      if (next.has(playerId)) next.delete(playerId)
      else next.add(playerId)
      return next
    })

  const beginEditRound = (roundId: string) => {
    if (!game) return
    const round = game.rounds.find((r) => r.id === roundId)
    if (!round) return
    setEditingRoundId(roundId)
    setEditEntry(
      Object.fromEntries(game.players.map((p) => [p.id, String(round.scores[p.id] ?? 0)])),
    )
  }

  const saveEditRound = () => {
    if (!game || !editingRoundId) return
    run(() => {
      replaceGame(updateRound(game, editingRoundId, parseScores(game, editEntry, new Set())))
      setEditingRoundId(null)
    })
  }

  return (
    <>
      <header className="app-header">
        <div>
          <h1>Flip 7 Tracker</h1>
          <p>Players, rounds, scores, and running totals — first to the target wins.</p>
        </div>
        <div className="actions" style={{ marginTop: 0 }}>
          <button type="button" className="ghost" onClick={onExit}>
            Home
          </button>
          {game && !showSetup && (
            <button type="button" className="ghost" onClick={() => setShowSetup(true)}>
              New game
            </button>
          )}
        </div>
      </header>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {showSetup ? (
        <section className="card" aria-label="Set up a game">
          <h2>New game</h2>
          <div className="setup-names">
            {setupNames.map((name, index) => (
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
                    setSetupNames((prev) => prev.map((n, i) => (i === index ? e.target.value : n)))
                  }
                />
                {setupNames.length > MIN_PLAYERS && (
                  <button
                    type="button"
                    className="ghost small"
                    aria-label={`Remove player ${index + 1}`}
                    onClick={() => setSetupNames((prev) => prev.filter((_, i) => i !== index))}
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
          {setupNames.length < MAX_PLAYERS && (
            <button
              type="button"
              className="ghost"
              onClick={() => setSetupNames((prev) => [...prev, ''])}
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
              value={setupTarget}
              onChange={(e) => setSetupTarget(e.target.value)}
            />
          </label>
          <div className="actions">
            <button type="button" className="primary" onClick={submitSetup}>
              Start game
            </button>
            {game && (
              <button type="button" className="ghost" onClick={() => setShowSetup(false)}>
                Back to current game
              </button>
            )}
          </div>
        </section>
      ) : game ? (
        <>
          {gameWinner && (
            <section className="winner-stage" aria-label="Winner">
              <Celebration burstKey={burstKey} />
              <div className="beam beam-left" aria-hidden="true" />
              <div className="beam beam-center" aria-hidden="true" />
              <div className="beam beam-right" aria-hidden="true" />
              <div className="winner-content">
                <div className="winner-star" aria-hidden="true">
                  ★
                </div>
                <p className="winner-label">Winner</p>
                <h2 className="winner-name">{gameWinner.player.name}</h2>
                <p className="winner-total">
                  {gameWinner.total} points in {game.rounds.length}{' '}
                  {game.rounds.length === 1 ? 'round' : 'rounds'}
                </p>
                <div className="actions center">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => setBurstKey((k) => k + 1)}
                  >
                    More fireworks
                  </button>
                  <button
                    type="button"
                    className="ghost light"
                    onClick={() =>
                      startGame(
                        game.players.map((p) => p.name),
                        game.targetScore,
                      )
                    }
                  >
                    Rematch
                  </button>
                  <button
                    type="button"
                    className="ghost light"
                    onClick={() => run(() => replaceGame(setContinued(game, true)))}
                  >
                    Keep playing
                  </button>
                  <button type="button" className="ghost light" onClick={() => setShowSetup(true)}>
                    New players
                  </button>
                </div>
              </div>
              <div className="pool-of-light" aria-hidden="true" />
            </section>
          )}

          <section className="card" aria-label="Leaderboard">
            <div className="card-heading">
              <h2>Leaderboard</h2>
              <span className="muted">
                Round {game.rounds.length + (gameWinner ? 0 : 1)} · target {game.targetScore}
              </span>
            </div>
            <ol className="leaderboard">
              {gameStandings.map((standing, index) => (
                <li
                  key={standing.player.id}
                  className={gameWinner?.player.id === standing.player.id ? 'winner-row' : ''}
                >
                  <span className="rank">{index + 1}</span>
                  <span
                    className="dot"
                    style={{
                      background: PLAYER_COLORS[standing.player.colorIndex % PLAYER_COLORS.length],
                    }}
                  />
                  <div className="standing-main">
                    <div className="standing-top">
                      <strong>{standing.player.name}</strong>
                      <span className="total">{standing.total}</span>
                    </div>
                    <div
                      className="progress"
                      role="progressbar"
                      aria-valuenow={Math.min(standing.total, game.targetScore)}
                      aria-valuemax={game.targetScore}
                      aria-label={`${standing.player.name} progress to ${game.targetScore}`}
                    >
                      <div
                        style={{
                          width: `${Math.min(100, (standing.total / game.targetScore) * 100)}%`,
                          background:
                            PLAYER_COLORS[standing.player.colorIndex % PLAYER_COLORS.length],
                        }}
                      />
                    </div>
                    <p className="muted small-text">
                      {standing.pointsToWin > 0 ? `${standing.pointsToWin} to win` : 'Target reached'}{' '}
                      · best {standing.bestRound} · {standing.busts}{' '}
                      {standing.busts === 1 ? 'bust' : 'busts'} · avg {standing.average.toFixed(1)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {!gameWinner && (
            <section className="card" aria-label="Enter round scores">
              <h2>Round {game.rounds.length + 1} points</h2>
              <p className="muted">Leave a score blank for 0, or tap Bust.</p>
              <div className="entry-grid">
                {game.players.map((player) => (
                  <div className="entry-row" key={player.id}>
                    <span
                      className="dot"
                      style={{ background: PLAYER_COLORS[player.colorIndex % PLAYER_COLORS.length] }}
                    />
                    <label htmlFor={`points-${player.id}`}>{player.name}</label>
                    <input
                      id={`points-${player.id}`}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={500}
                      placeholder="0"
                      disabled={busts.has(player.id)}
                      value={busts.has(player.id) ? '' : (entry[player.id] ?? '')}
                      onChange={(e) => setEntry((prev) => ({ ...prev, [player.id]: e.target.value }))}
                    />
                    <button
                      type="button"
                      className={busts.has(player.id) ? 'bust active' : 'bust'}
                      aria-pressed={busts.has(player.id)}
                      onClick={() => toggleBust(player.id)}
                    >
                      Bust
                    </button>
                  </div>
                ))}
              </div>
              <button type="button" className="primary big" onClick={submitRound}>
                Save round
              </button>
            </section>
          )}

          {game.rounds.length > 0 && (
            <section className="card" aria-label="Round history">
              <h2>Rounds</h2>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">#</th>
                      {game.players.map((player) => (
                        <th scope="col" key={player.id}>
                          {player.name}
                        </th>
                      ))}
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {game.rounds.map((round, roundIndex) => {
                      const running = runningTotals(game)[roundIndex]
                      const editing = editingRoundId === round.id
                      return (
                        <tr key={round.id}>
                          <th scope="row">{roundIndex + 1}</th>
                          {game.players.map((player) => (
                            <td key={player.id}>
                              {editing ? (
                                <input
                                  className="edit-points"
                                  type="number"
                                  inputMode="numeric"
                                  min={0}
                                  max={500}
                                  aria-label={`${player.name} points in round ${roundIndex + 1}`}
                                  value={editEntry[player.id] ?? ''}
                                  onChange={(e) =>
                                    setEditEntry((prev) => ({ ...prev, [player.id]: e.target.value }))
                                  }
                                />
                              ) : (
                                <>
                                  {round.scores[player.id] ?? 0}
                                  <span className="running"> ({running[player.id]})</span>
                                </>
                              )}
                            </td>
                          ))}
                          <td className="row-actions">
                            {editing ? (
                              <>
                                <button type="button" className="ghost small" onClick={saveEditRound}>
                                  Save
                                </button>
                                <button
                                  type="button"
                                  className="ghost small"
                                  onClick={() => setEditingRoundId(null)}
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="ghost small"
                                  onClick={() => beginEditRound(round.id)}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  className="ghost small danger"
                                  onClick={() => {
                                    if (window.confirm(`Delete round ${roundIndex + 1}?`)) {
                                      run(() => replaceGame(deleteRound(game, round.id)))
                                    }
                                  }}
                                >
                                  Delete
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <p className="muted small-text">Numbers in parentheses are running totals.</p>
            </section>
          )}

          <section className="card" aria-label="Game settings">
            <h2>Players &amp; target</h2>
            <div className="manage-list">
              {game.players.map((player) => (
                <div className="manage-row" key={player.id}>
                  <span
                    className="dot"
                    style={{ background: PLAYER_COLORS[player.colorIndex % PLAYER_COLORS.length] }}
                  />
                  <input
                    defaultValue={player.name}
                    maxLength={30}
                    aria-label={`Rename ${player.name}`}
                    onBlur={(e) => {
                      if (e.target.value.trim() && e.target.value.trim() !== player.name) {
                        run(() => replaceGame(renamePlayer(game, player.id, e.target.value)))
                      }
                    }}
                  />
                  {game.players.length > MIN_PLAYERS && (
                    <button
                      type="button"
                      className="ghost small danger"
                      onClick={() => {
                        if (window.confirm(`Remove ${player.name} and all their scores?`)) {
                          run(() => replaceGame(removePlayer(game, player.id)))
                        }
                      }}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
            {game.players.length < MAX_PLAYERS && (
              <div className="inline-form">
                <input
                  value={newPlayerName}
                  placeholder="New player name"
                  maxLength={30}
                  onChange={(e) => setNewPlayerName(e.target.value)}
                />
                <button
                  type="button"
                  className="ghost"
                  onClick={() =>
                    run(() => {
                      replaceGame(addPlayer(game, newPlayerName))
                      setNewPlayerName('')
                    })
                  }
                >
                  Add player
                </button>
              </div>
            )}
            <div className="inline-form">
              <label htmlFor="target-score">Target score</label>
              <input
                id="target-score"
                type="number"
                inputMode="numeric"
                min={10}
                max={10000}
                value={targetDraft}
                onChange={(e) => setTargetDraft(e.target.value)}
              />
              <button
                type="button"
                className="ghost"
                onClick={() => run(() => replaceGame(setTargetScore(game, Number(targetDraft))))}
              >
                Apply
              </button>
            </div>
          </section>
        </>
      ) : null}

      {state.games.length > 0 && (
        <section className="card" aria-label="Past games">
          <h2>Games</h2>
          {wins.length > 0 && (
            <p className="muted">
              All-time wins: {wins.map((w) => `${w.name} ${w.wins}`).join(' · ')}
            </p>
          )}
          <ul className="games-list">
            {[...state.games].reverse().map((past) => {
              const pastWinner = winner(past)
              const summary = standings(past)
                .map((s) => `${s.player.name} ${s.total}`)
                .join(' · ')
              return (
                <li key={past.id} className={past.id === game?.id ? 'active-game' : ''}>
                  <div>
                    <strong>
                      {pastWinner ? `${pastWinner.player.name} won` : 'In progress'} ·{' '}
                      {new Date(past.createdAt).toLocaleDateString()}
                    </strong>
                    <p className="muted small-text">{summary}</p>
                  </div>
                  <div className="row-actions">
                    {past.id !== game?.id && (
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => {
                          setState((prev) => ({ ...prev, activeGameId: past.id }))
                          setShowSetup(false)
                        }}
                      >
                        Open
                      </button>
                    )}
                    <button
                      type="button"
                      className="ghost small danger"
                      onClick={() => {
                        if (window.confirm('Delete this game and all its scores?')) {
                          setState((prev) => {
                            const games = prev.games.filter((g) => g.id !== past.id)
                            return {
                              games,
                              activeGameId:
                                prev.activeGameId === past.id
                                  ? (games[games.length - 1]?.id ?? null)
                                  : prev.activeGameId,
                            }
                          })
                        }
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <footer className="muted small-text">
        Scores are stored only in this browser (localStorage). Clearing site data deletes them.
      </footer>
    </>
  )
}
