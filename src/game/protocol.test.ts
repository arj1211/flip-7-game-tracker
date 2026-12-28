import { describe, expect, it } from 'vitest'
import { seededRng, type Card } from './engine'
import {
  GuestSession,
  HostSession,
  type Message,
  type TransportConnection,
} from './protocol'

const n = (value: number): Card => ({ kind: 'number', value })
const freeze: Card = { kind: 'freeze' }

/**
 * In-memory transport pair: synchronous delivery, close notifies the
 * other end. Captures every message for wire-format assertions.
 */
class MemoryConnection implements TransportConnection {
  peer: MemoryConnection | null = null
  sent: Message[] = []
  private messageHandlers: ((message: Message) => void)[] = []
  private closeHandlers: (() => void)[] = []
  private closed = false

  send(message: Message): void {
    if (this.closed) return
    const wire = structuredClone(message)
    this.sent.push(wire)
    this.peer?.deliver(wire)
  }

  deliver(message: Message): void {
    if (this.closed) return
    for (const handler of this.messageHandlers) handler(message)
  }

  onMessage(handler: (message: Message) => void): void {
    this.messageHandlers.push(handler)
  }

  onClose(handler: () => void): void {
    this.closeHandlers.push(handler)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const handler of this.peer?.closeHandlers ?? []) handler()
  }
}

function connectGuest(host: HostSession, name: string) {
  const hostEnd = new MemoryConnection()
  const guestEnd = new MemoryConnection()
  hostEnd.peer = guestEnd
  guestEnd.peer = hostEnd
  host.attach(hostEnd)
  const guest = new GuestSession(guestEnd, { name })
  guest.join()
  return { guest, hostEnd, guestEnd }
}

function makeHost(deckOverride?: Card[]) {
  const lobbyUpdates: string[][] = []
  const host = new HostSession({
    roomCode: 'TEST1',
    hostName: 'Host',
    rng: seededRng(5),
    deckOverride,
    onLobby: (players) => lobbyUpdates.push(players.map((p) => p.name)),
  })
  return { host, lobbyUpdates }
}

describe('online protocol over in-memory transport', () => {
  it('join and lobby sync: guests get ids and everyone sees the lobby', () => {
    const { host } = makeHost()
    const a = connectGuest(host, 'Ana')
    const b = connectGuest(host, 'Ben')
    expect(a.guest.playerId).toBe('p2')
    expect(b.guest.playerId).toBe('p3')
    expect(a.guest.roomCode).toBe('TEST1')
    expect(host.players.map((p) => p.name)).toEqual(['Host', 'Ana', 'Ben'])
    expect(a.guest.lobby.map((p) => p.name)).toEqual(['Host', 'Ana', 'Ben'])
    expect(b.guest.lobby.map((p) => p.name)).toEqual(['Host', 'Ana', 'Ben'])
    host.setTargetScore(100)
    expect(a.guest.targetScore).toBe(100)
    expect(b.guest.targetScore).toBe(100)
  })

  it('host start broadcasts identical public state to all guests, deck order never sent', () => {
    const { host } = makeHost([n(5), n(9), n(3), n(4)])
    const a = connectGuest(host, 'Ana')
    const b = connectGuest(host, 'Ben')
    host.startGame()
    expect(a.guest.state).not.toBeNull()
    expect(JSON.stringify(a.guest.state)).toBe(JSON.stringify(b.guest.state))
    expect(JSON.stringify(a.guest.state)).toBe(JSON.stringify(host.publicState))
    expect(a.guest.state!.deckCount).toBe(1)
    // Nothing on the wire contains a deck array.
    for (const end of [a.hostEnd, b.hostEnd, a.guestEnd, b.guestEnd]) {
      for (const message of end.sent) {
        expect(JSON.stringify(message)).not.toContain('"deck":')
      }
    }
  })

  it('turn validation: out-of-turn guest intent is rejected, legal intent applies', () => {
    const { host } = makeHost([n(5), n(9), n(3)])
    const a = connectGuest(host, 'Ana')
    host.startGame()
    // Host (p1) is to act first; guest hit must be ignored.
    const before = JSON.stringify(host.publicState)
    a.guest.hit()
    expect(JSON.stringify(host.publicState)).toBe(before)
    // Host stays; now the guest may act.
    host.hostStay()
    expect(host.publicState!.players[host.publicState!.turnIndex].id).toBe('p2')
    a.guest.hit() // draws 3
    const guestPlayer = a.guest.state!.players.find((p) => p.id === 'p2')!
    expect(guestPlayer.numbers).toEqual([9, 3])
    a.guest.stay()
    expect(a.guest.state!.phase).toBe('roundEnd')
    expect(a.guest.state!.lastRoundScores).toEqual({ p1: 5, p2: 12 })
  })

  it('target intents are validated against the pending decision', () => {
    const { host } = makeHost([n(6), n(9), freeze])
    const a = connectGuest(host, 'Ana')
    host.startGame()
    host.hostHit() // draws Freeze
    // Host must choose; guest target intent rejected.
    expect(host.publicState!.pending?.chooserId).toBe('p1')
    a.guest.chooseTarget('p1')
    expect(host.publicState!.pending).not.toBeNull()
    host.hostChooseTarget('p2')
    const guestPlayer = a.guest.state!.players.find((p) => p.id === 'p2')!
    expect(guestPlayer.status).toBe('frozen')
    expect(guestPlayer.roundScore).toBe(9)
  })

  it('guest disconnect mid-game auto-stays and is marked disconnected', () => {
    const { host } = makeHost([n(5), n(9), n(3)])
    const a = connectGuest(host, 'Ana')
    const b = connectGuest(host, 'Ben')
    host.startGame()
    a.guest.leave()
    const state = b.guest.state!
    const ana = state.players.find((p) => p.id === 'p2')!
    expect(ana.connected).toBe(false)
    expect(ana.status).toBe('stayed')
    expect(ana.roundScore).toBe(9)
    expect(host.players.find((p) => p.id === 'p2')!.connected).toBe(false)
    // Game continues for the remaining players.
    host.hostStay()
    b.guest.stay()
    expect(b.guest.state!.phase).toBe('roundEnd')
  })

  it('guest disconnect in the lobby removes them', () => {
    const { host } = makeHost()
    const a = connectGuest(host, 'Ana')
    const b = connectGuest(host, 'Ben')
    a.guest.leave()
    expect(host.players.map((p) => p.name)).toEqual(['Host', 'Ben'])
    expect(b.guest.lobby.map((p) => p.name)).toEqual(['Host', 'Ben'])
  })

  it('host leaving notifies guests', () => {
    const { host } = makeHost()
    const a = connectGuest(host, 'Ana')
    connectGuest(host, 'Ben')
    host.startGame()
    expect(a.guest.hostLeft).toBe(false)
    host.dispose()
    expect(a.guest.hostLeft).toBe(true)
  })

  it('joining after the game started is rejected', () => {
    const { host } = makeHost([n(5), n(9)])
    connectGuest(host, 'Ana')
    host.startGame()
    const late = connectGuest(host, 'Late')
    expect(late.guest.playerId).toBeNull()
    expect(late.guest.rejected).toMatch(/already started/)
  })

  it('a full room rejects additional guests', () => {
    const { host } = makeHost()
    for (let i = 0; i < 11; i++) connectGuest(host, `Guest ${i + 1}`)
    expect(host.players).toHaveLength(12)
    const extra = connectGuest(host, 'Extra')
    expect(extra.guest.rejected).toMatch(/full/)
  })

  it('plays a full online game to a winner with consistent guest views', () => {
    const { host } = makeHost()
    const guests = [connectGuest(host, 'Ana').guest, connectGuest(host, 'Ben').guest]
    host.setTargetScore(30)
    host.startGame()
    // Everyone stays every turn: deterministic, terminates quickly.
    for (let step = 0; step < 500; step++) {
      const state = host.publicState!
      if (state.phase === 'gameEnd') break
      if (state.phase === 'roundEnd') {
        host.nextRound()
        continue
      }
      const actorId = state.pending?.chooserId ?? state.players[state.turnIndex].id
      if (actorId === 'p1') {
        if (state.pending) host.hostChooseTarget(state.pending.validTargetIds[0])
        else host.hostStay()
      } else {
        const guest = guests.find((g) => g.playerId === actorId)!
        if (state.pending) guest.chooseTarget(state.pending.validTargetIds[0])
        else guest.stay()
      }
      for (const guest of guests) {
        expect(JSON.stringify(guest.state)).toBe(JSON.stringify(host.publicState))
      }
    }
    expect(host.publicState!.phase).toBe('gameEnd')
    expect(host.publicState!.winnerId).not.toBeNull()
  })
})
