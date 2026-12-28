import { useEffect, useRef, useState } from 'react'
import type Peer from 'peerjs'
import type { DataConnection } from 'peerjs'
import { createPeer } from './peer'
import type { PublicGameState } from './engine'
import {
  GuestSession,
  HostSession,
  isMessage,
  type LobbyPlayer,
  type Message,
  type TransportConnection,
} from './protocol'
import GameTable from './GameTable'

/**
 * Online multiplayer UI: a thin PeerJS (WebRTC) adapter over the
 * transport-agnostic host/guest protocol in protocol.ts. No backend —
 * the public PeerJS broker only introduces peers; the host's tab runs
 * the authoritative engine and must stay open for the whole game.
 */

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const MAX_PLAYERS = 12

function makeRoomCode(): string {
  let code = ''
  for (let i = 0; i < 5; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]
  }
  return code
}

const peerIdForCode = (code: string) => `flip7-room-${code.toLowerCase()}`

/** Adapt a PeerJS data connection to the protocol transport interface. */
function adaptConnection(conn: DataConnection): TransportConnection {
  return {
    send: (message: Message) => {
      if (conn.open) conn.send(message)
    },
    onMessage: (handler) => {
      conn.on('data', (raw) => {
        if (isMessage(raw)) handler(raw)
      })
    },
    onClose: (handler) => {
      conn.on('close', handler)
      conn.on('error', handler)
    },
    close: () => conn.close(),
  }
}

export default function OnlineGame({
  initialRoomCode,
  onExit,
}: {
  initialRoomCode?: string
  onExit: () => void
}) {
  const [name, setName] = useState('')
  const [joinCode, setJoinCode] = useState(initialRoomCode ?? '')
  const [role, setRole] = useState<'host' | 'guest' | null>(null)
  const [roomCode, setRoomCode] = useState<string | null>(null)
  const [myPlayerId, setMyPlayerId] = useState<string | null>(null)
  const [lobby, setLobby] = useState<LobbyPlayer[]>([])
  const [targetScore, setTargetScore] = useState(200)
  const [gameState, setGameState] = useState<PublicGameState | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hostLeft, setHostLeft] = useState(false)
  const [copied, setCopied] = useState(false)

  const peerRef = useRef<Peer | null>(null)
  const hostRef = useRef<HostSession | null>(null)
  const guestRef = useRef<GuestSession | null>(null)

  const cleanup = () => {
    hostRef.current?.dispose()
    guestRef.current?.leave()
    hostRef.current = null
    guestRef.current = null
    peerRef.current?.destroy()
    peerRef.current = null
  }

  useEffect(() => cleanup, [])

  const leave = () => {
    cleanup()
    onExit()
  }

  const createRoom = (attempt = 0) => {
    setError(null)
    setStatus('Creating room…')
    const code = makeRoomCode()
    const peer = createPeer(peerIdForCode(code))
    peerRef.current = peer

    peer.on('open', () => {
      const host = new HostSession({
        roomCode: code,
        hostName: name.trim() || 'Host',
        targetScore,
        onLobby: (players, target) => {
          setLobby(players)
          setTargetScore(target)
        },
        onState: setGameState,
      })
      hostRef.current = host
      setRole('host')
      setRoomCode(code)
      setMyPlayerId('p1')
      setLobby(host.players)
      setStatus(null)
    })

    peer.on('error', (err) => {
      if (err.type === 'unavailable-id' && attempt < 8) {
        peer.destroy()
        createRoom(attempt + 1) // code collision: try another code
        return
      }
      setStatus(null)
      setError('Could not create a room. Check your connection and try again.')
    })

    peer.on('connection', (conn) => {
      conn.on('open', () => hostRef.current?.attach(adaptConnection(conn)))
    })
  }

  const joinRoom = () => {
    const code = joinCode.trim().toUpperCase()
    if (code.length < 4) {
      setError('Enter the room code from your host.')
      return
    }
    setError(null)
    setStatus(`Joining room ${code}…`)
    const peer = createPeer()
    peerRef.current = peer
    let welcomed = false

    const timeout = window.setTimeout(() => {
      if (!welcomed) {
        setStatus(null)
        setError(`Could not find room ${code}. Check the code and that the host is still there.`)
        cleanup()
      }
    }, 12000)

    peer.on('open', () => {
      const conn = peer.connect(peerIdForCode(code), { reliable: true })
      conn.on('open', () => {
        const guest = new GuestSession(adaptConnection(conn), {
          name: name.trim() || 'Player',
          onWelcome: (playerId, room) => {
            welcomed = true
            window.clearTimeout(timeout)
            setRole('guest')
            setRoomCode(room)
            setMyPlayerId(playerId)
            setStatus(null)
          },
          onLobby: (players, target) => {
            setLobby(players)
            setTargetScore(target)
          },
          onState: setGameState,
          onReject: (reason) => {
            window.clearTimeout(timeout)
            setStatus(null)
            setError(reason)
            cleanup()
          },
          onHostLeft: () => setHostLeft(true),
        })
        guestRef.current = guest
        guest.join()
      })
      conn.on('error', () => {
        if (!welcomed) {
          window.clearTimeout(timeout)
          setStatus(null)
          setError(`Could not join room ${code}.`)
        }
      })
    })

    peer.on('error', (err) => {
      if (!welcomed) {
        window.clearTimeout(timeout)
        setStatus(null)
        setError(
          err.type === 'peer-unavailable'
            ? `Room ${code} not found — the host may have left.`
            : 'Connection failed. Check your internet and try again.',
        )
      }
    })
  }

  const joinLink = roomCode
    ? `${window.location.origin}${window.location.pathname}?room=${roomCode}`
    : ''

  if (hostLeft) {
    return (
      <section className="card" aria-label="Host left">
        <h2>The host left the game</h2>
        <p className="muted">
          Online rooms run in the host's browser tab, so the game ends when they close it.
        </p>
        <div className="actions">
          <button type="button" className="primary" onClick={leave}>
            Back to home
          </button>
        </div>
      </section>
    )
  }

  if (gameState && myPlayerId) {
    const host = hostRef.current
    const guest = guestRef.current
    return (
      <GameTable
        state={gameState}
        localPlayerIds={new Set([myPlayerId])}
        onHit={() => (host ? host.hostHit() : guest?.hit())}
        onStay={() => (host ? host.hostStay() : guest?.stay())}
        onChooseTarget={(_chooser, target) =>
          host ? host.hostChooseTarget(target) : guest?.chooseTarget(target)
        }
        onNextRound={role === 'host' ? () => hostRef.current?.nextRound() : null}
        onRematch={role === 'host' ? () => hostRef.current?.startGame() : undefined}
        onExit={leave}
        exitLabel="Leave room"
      />
    )
  }

  if (role && roomCode) {
    return (
      <section className="card" aria-label="Online lobby">
        <h2>
          Room code: <span className="room-code">{roomCode}</span>
        </h2>
        {role === 'host' ? (
          <>
            <p className="muted">
              Share the code or link with your players. Keep this tab open — the game runs here,
              and closing it ends the room for everyone.
            </p>
            <div className="inline-form">
              <input readOnly value={joinLink} aria-label="Join link" onFocus={(e) => e.target.select()} />
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  void navigator.clipboard?.writeText(joinLink).then(() => setCopied(true))
                }}
              >
                {copied ? 'Copied!' : 'Copy link'}
              </button>
            </div>
            <label className="target-field">
              Target score
              <input
                type="number"
                inputMode="numeric"
                min={10}
                max={10000}
                value={targetScore}
                onChange={(e) => {
                  const value = Number(e.target.value)
                  setTargetScore(value)
                  hostRef.current?.setTargetScore(value)
                }}
              />
            </label>
          </>
        ) : (
          <p className="muted">You're in! Waiting for the host to start the game…</p>
        )}
        <h3>
          Players ({lobby.length}/{MAX_PLAYERS})
        </h3>
        <ul className="games-list">
          {lobby.map((player) => (
            <li key={player.id}>
              <div>
                <strong>{player.name}</strong>
                {player.isHost && <span className="badge"> host</span>}
                {player.id === myPlayerId && <span className="badge you"> you</span>}
                {!player.connected && <span className="badge disconnected"> disconnected</span>}
              </div>
            </li>
          ))}
        </ul>
        <div className="actions">
          {role === 'host' && (
            <button
              type="button"
              className="primary"
              disabled={lobby.length < 2}
              onClick={() => hostRef.current?.startGame()}
            >
              Start game{lobby.length < 2 ? ' (need 2+ players)' : ''}
            </button>
          )}
          <button type="button" className="ghost" onClick={leave}>
            Leave room
          </button>
        </div>
        <p className="muted small-text">First to {targetScore} wins.</p>
      </section>
    )
  }

  return (
    <section className="card" aria-label="Online multiplayer">
      <h2>Online multiplayer</h2>
      <p className="muted">
        One person hosts a room and shares the code; everyone else joins from their own device.
        The game runs in the host's browser tab, so the host needs to keep it open.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {status && <p className="muted">{status}</p>}
      <div className="setup-names">
        <div className="setup-row">
          <input
            value={name}
            placeholder="Your name"
            maxLength={30}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
      <div className="actions">
        <button type="button" className="primary" onClick={() => createRoom()}>
          Create room
        </button>
      </div>
      <div className="inline-form">
        <input
          value={joinCode}
          placeholder="Room code"
          maxLength={8}
          autoCapitalize="characters"
          onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
        />
        <button type="button" className="ghost" onClick={joinRoom}>
          Join room
        </button>
      </div>
      <div className="actions">
        <button type="button" className="ghost" onClick={leave}>
          Back
        </button>
      </div>
    </section>
  )
}
