import { useState } from 'react'
import Celebration from '../Celebration'
import { PLAYER_COLORS } from '../domain'
import {
  cardLabel,
  handScore,
  type Card,
  type EnginePlayer,
  type PublicGameState,
} from './engine'
import './game.css'

const NUMBER_COLORS = [
  '#8a93a3', '#7fb069', '#06d6a0', '#2e86ab', '#118ab2', '#4cc9f0', '#9b5de5',
  '#ef476f', '#ff70a6', '#e4572e', '#f2b134', '#d62828', '#6a040f',
]

function PlayingCard({ card, bust = false }: { card: Card; bust?: boolean }) {
  let className = bust ? 'playing-card bust-card' : 'playing-card'
  let style: React.CSSProperties | undefined
  if (card.kind === 'number') {
    style = { background: NUMBER_COLORS[card.value], color: card.value === 10 ? '#1c2430' : '#fff' }
  } else if (card.kind === 'plus' || card.kind === 'times2') {
    className += ' modifier'
  } else if (card.kind === 'freeze') {
    className += ' freeze'
  } else if (card.kind === 'flipThree') {
    className += ' flip-three'
  } else {
    className += ' second-chance'
  }
  return (
    <span
      className={className}
      style={style}
      title={bust ? `${cardLabel(card)} (duplicate — bust)` : cardLabel(card)}
      aria-label={bust ? `${cardLabel(card)}, duplicate bust card` : undefined}
    >
      {card.kind === 'secondChance' ? '2nd Chance' : cardLabel(card)}
    </span>
  )
}

const STATUS_LABEL: Record<EnginePlayer['status'], string> = {
  active: 'In',
  stayed: 'Stayed',
  busted: 'Busted',
  frozen: 'Frozen',
}

export interface GameTableProps {
  state: PublicGameState
  /** Players controlled from this device. */
  localPlayerIds: ReadonlySet<string>
  /** Show "pass the device" prompts (local multiplayer). */
  passAndPlay?: boolean
  onHit: (playerId: string) => void
  onStay: (playerId: string) => void
  onChooseTarget: (chooserId: string, targetId: string) => void
  /** Null hides the Next round button (e.g. online guests wait for host). */
  onNextRound: (() => void) | null
  onRematch?: () => void
  onExit: () => void
  exitLabel?: string
}

export default function GameTable({
  state,
  localPlayerIds,
  passAndPlay,
  onHit,
  onStay,
  onChooseTarget,
  onNextRound,
  onRematch,
  onExit,
  exitLabel = 'Leave game',
}: GameTableProps) {
  const [burstKey, setBurstKey] = useState(0)
  const pending = state.pending
  const turnPlayer = state.phase === 'playing' ? state.players[state.turnIndex] : null
  const actorId = pending?.chooserId ?? turnPlayer?.id ?? null
  const actor = actorId ? state.players.find((p) => p.id === actorId) : null
  const actorIsLocal = actorId !== null && localPlayerIds.has(actorId)
  const winner = state.winnerId ? state.players.find((p) => p.id === state.winnerId) : null
  const standings = [...state.players].sort((a, b) => b.total - a.total)

  const decisionText = pending
    ? pending.type === 'freeze'
      ? 'choose who to Freeze'
      : pending.type === 'flipThree'
        ? 'choose who flips three'
        : 'choose who receives the Second Chance'
    : null

  return (
    <>
      <div className="card-heading">
        <h2>
          Round {state.round} · target {state.targetScore}
        </h2>
        <span className="muted">
          {state.deckCount} cards left ·{' '}
          <button type="button" className="ghost small" onClick={onExit}>
            {exitLabel}
          </button>
        </span>
      </div>

      {state.phase === 'gameEnd' && winner && (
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
            <h2 className="winner-name">{winner.name}</h2>
            <p className="winner-total">
              {winner.total} points in {state.round} {state.round === 1 ? 'round' : 'rounds'}
            </p>
            <div className="actions center">
              <button type="button" className="primary" onClick={() => setBurstKey((k) => k + 1)}>
                More fireworks
              </button>
              {onRematch && (
                <button type="button" className="ghost light" onClick={onRematch}>
                  Rematch
                </button>
              )}
              <button type="button" className="ghost light" onClick={onExit}>
                Home
              </button>
            </div>
          </div>
          <div className="pool-of-light" aria-hidden="true" />
        </section>
      )}

      {(state.phase === 'roundEnd' || state.phase === 'gameEnd') && state.lastRoundScores && (
        <section className="card" aria-label="Round summary">
          <h2>
            Round {state.round} scores
            {state.flip7PlayerId &&
              ` — ${state.players.find((p) => p.id === state.flip7PlayerId)?.name} hit Flip 7 (+15)!`}
          </h2>
          <ol className="leaderboard">
            {standings.map((player, index) => (
              <li key={player.id} className={winner?.id === player.id ? 'winner-row' : ''}>
                <span className="rank">{index + 1}</span>
                <span
                  className="dot"
                  style={{ background: PLAYER_COLORS[player.colorIndex % PLAYER_COLORS.length] }}
                />
                <div className="standing-main">
                  <div className="standing-top">
                    <strong>{player.name}</strong>
                    <span className="total">{player.total}</span>
                  </div>
                  <p className="muted small-text">
                    +{state.lastRoundScores?.[player.id] ?? 0} this round
                    {player.status === 'busted' ? ' (busted)' : ''}
                  </p>
                </div>
              </li>
            ))}
          </ol>
          {state.phase === 'roundEnd' &&
            (onNextRound ? (
              <button type="button" className="primary big" onClick={onNextRound}>
                Next round
              </button>
            ) : (
              <p className="muted">Waiting for the host to start the next round…</p>
            ))}
        </section>
      )}

      {(state.phase === 'playing' || state.phase === 'dealing') && actor && (
        <section className="card turn-banner" aria-label="Current turn">
          {pending ? (
            <>
              <p>
                <strong>{actor.name}</strong> — {decisionText}:
              </p>
              {actorIsLocal ? (
                <div className="actions">
                  {pending.validTargetIds.map((targetId) => {
                    const target = state.players.find((p) => p.id === targetId)!
                    return (
                      <button
                        key={targetId}
                        type="button"
                        className="primary"
                        onClick={() => onChooseTarget(actor.id, targetId)}
                      >
                        {target.id === actor.id ? `${target.name} (self)` : target.name}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <p className="muted">Waiting for {actor.name} to choose…</p>
              )}
            </>
          ) : turnPlayer ? (
            <>
              <p>
                {passAndPlay && actorIsLocal ? (
                  <>
                    Pass the device to <strong>{turnPlayer.name}</strong> — your turn.
                  </>
                ) : (
                  <>
                    <strong>{turnPlayer.name}</strong>
                    {actorIsLocal ? ', your turn.' : ' is deciding…'}
                  </>
                )}{' '}
                <span className="muted">
                  Hand worth {handScore(turnPlayer)} · total {turnPlayer.total}
                  {handScore(turnPlayer) > 0 &&
                    ` → ${turnPlayer.total + handScore(turnPlayer)} with hand`}
                </span>
              </p>
              {actorIsLocal && (
                <div className="actions">
                  <button type="button" className="primary big-action" onClick={() => onHit(turnPlayer.id)}>
                    Hit
                  </button>
                  <button type="button" className="ghost big-action" onClick={() => onStay(turnPlayer.id)}>
                    Stay ({handScore(turnPlayer)})
                  </button>
                </div>
              )}
            </>
          ) : null}
        </section>
      )}

      <section className="players-grid" aria-label="Players">
        {state.players.map((player) => {
          const isActor = actorId === player.id && state.phase !== 'roundEnd' && state.phase !== 'gameEnd'
          return (
            <article
              key={player.id}
              className={`player-panel status-${player.status}${isActor ? ' is-actor' : ''}`}
            >
              <header>
                <span
                  className="dot"
                  style={{ background: PLAYER_COLORS[player.colorIndex % PLAYER_COLORS.length] }}
                />
                <strong>{player.name}</strong>
                {player.isBot && <span className="badge">bot</span>}
                {!passAndPlay && localPlayerIds.has(player.id) && state.players.length > 1 && (
                  <span className="badge you">you</span>
                )}
                {!player.connected && <span className="badge disconnected">disconnected</span>}
                <span className={`status-pill status-${player.status}`}>
                  {STATUS_LABEL[player.status]}
                </span>
              </header>
              <div className="hand" aria-label={`${player.name}'s cards`}>
                {player.numbers.map((value) => (
                  <PlayingCard key={`n${value}`} card={{ kind: 'number', value }} />
                ))}
                {player.modifiers.map((card, i) => (
                  <PlayingCard key={`m${i}`} card={card} />
                ))}
                {player.secondChance && <PlayingCard card={{ kind: 'secondChance' }} />}
                {player.bustCard !== null && (
                  <PlayingCard card={{ kind: 'number', value: player.bustCard }} bust />
                )}
                {player.numbers.length === 0 &&
                  player.modifiers.length === 0 &&
                  !player.secondChance &&
                  player.bustCard === null && (
                    <span className="muted small-text">No cards yet</span>
                  )}
              </div>
              <footer>
                {(() => {
                  const roundPoints =
                    player.status === 'busted'
                      ? 0
                      : player.status === 'active'
                        ? handScore(player)
                        : (player.roundScore ?? handScore(player))
                  const roundInProgress =
                    state.phase === 'playing' || state.phase === 'dealing'
                  return (
                    <>
                      <span>
                        Round: <strong>{roundPoints}</strong>
                      </span>
                      <span>
                        Total: <strong>{player.total}</strong>
                        {roundInProgress && roundPoints > 0 && (
                          <span className="muted">
                            {' '}
                            (+{roundPoints} hand = {player.total + roundPoints})
                          </span>
                        )}
                      </span>
                    </>
                  )
                })()}
                {player.numbers.length > 0 && (
                  <span className="muted">{player.numbers.length}/7 numbers</span>
                )}
              </footer>
            </article>
          )
        })}
      </section>

      <section className="card" aria-label="Game log">
        <h2>Game log</h2>
        <ul className="game-log">
          {[...state.log].slice(-10).reverse().map((entry, i) => (
            <li key={`${state.log.length - i}-${entry}`}>{entry}</li>
          ))}
        </ul>
      </section>
    </>
  )
}
