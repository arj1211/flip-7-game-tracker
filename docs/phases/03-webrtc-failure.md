# Phase 3 — Online v1: WebRTC and the NAT wall

*Part 3 of a four-part build story. Previously: [the engine](02-engine.md).
Next: [the MQTT relay](04-mqtt-relay.md).*

This is the failure post. The design was sound, the tests were green, the
code shipped — and two people in different households could not play together,
which was the entire point. Everything I learned about this system, I learned
from that gap.

## The goal and the design

Online multiplayer: a host creates a room, gets a 5-character code and a
`?room=CODE` join link, guests join from their own devices, host starts,
2–12 players. The requirement I set explicitly: **two different households
must be able to play together** — not the same network, not the same Wi-Fi.

The architecture I chose, and would still defend on paper:

- **Host-authoritative.** The engine, including deck order, lives only in the
  host's browser tab. Guests send *intents* (hit / stay / choose target);
  the host validates each against authoritative state — is it really that
  player's turn, is that target legal — applies the engine, and broadcasts
  the public state.
- **Deck order never leaves the host.** Broadcasts carry `deckCount`, never
  the deck. Hands are public in Flip 7, so deck order is the only secret,
  and guests simply never receive it.
- **Full-state broadcast.** Every change sends the complete public state, a
  few KB of JSON. Self-healing by construction; no diff protocol to desync.
- **Transport-agnostic protocol.** `HostSession`/`GuestSession` in
  `protocol.ts` depend only on a `TransportConnection` interface
  (`send` / `onMessage` / `onClose` / `close`). The transport was PeerJS
  WebRTC data channels via the public PeerJS broker: host peer id derived
  from the room code, guests connect to it, host validates and broadcasts.
  Guest disconnect mid-game auto-stays and is marked disconnected; host
  disconnect ends the room with a clear message.

Why WebRTC? No backend to run or pay for, peer-to-peer latency, and the
signalling broker is free. For a static site on GitHub Pages, it felt like
the obvious zero-infrastructure answer. That feeling was the first mistake:
I optimized for *my* infrastructure cost and underweighted *the user's*
network reality.

## What the tests said

Everything passed. Protocol tests over an in-memory mock transport covered
join/lobby sync, identical guest state, deck order absent from wire
messages, out-of-turn intent rejection, target validation, disconnect
auto-stay, host-left, late-join and full-room rejection, and a full online
game with per-step guest-view consistency. 65/65 tests, 5/5 Playwright e2e,
CI green, merged, deployed. The mode-select screen verified live.

Notice what every one of those tests has in common: **the transport is fake,
or both ends are on friendly networks.** I had tested the protocol
exhaustively and the connectivity not at all.

## What actually happened

Live cross-network play-testing — host on one network, guest on another,
exactly the two-households scenario:

- Host creates a room: lobby perfect, code shown, start disabled below 2
  players. Everything looks healthy.
- Guest joins with the code: **"Could not find room CODE. Check the code
  and that the host is still there."** Every time. Both directions — swap
  host and guest, same failure. Host lobby sits at 1/12, no error, no
  warning, forever.

That error was my own 12-second join timeout firing: the PeerJS data
connection simply never opened. Signalling reached the broker (the host
registered fine), but the peer-to-peer data channel never established.

### Diagnosis 1: STUN-only ICE

WebRTC peers behind NATs need ICE to find a path. PeerJS's default config is
STUN-only: STUN helps peers discover their public addresses, which works for
many home NATs and fails for symmetric NATs and stricter setups, where the
only working path is a **TURN relay** — a server that forwards the traffic.
No TURN, no connection, and the failure mode is a silent timeout on the
guest while the host sees a perfectly healthy lobby.

Fix attempt (v2.0.1): explicit ICE servers — Google STUN plus the public
OpenRelay TURN endpoints on ports 80/443, TCP and TLS variants, wired into
both host and guest peer construction, with unit tests proving both sides
got the config. CI green, merged, deployed.

### Diagnosis 2: the credentials were dead

Cross-network retest: identical failure. Host lobby healthy, guest timeout.
This time I checked the assumption instead of the code: the widely
copy-pasted OpenRelay static credentials (`openrelayproject` /
`openrelayproject`, in countless WebRTC tutorials) are **stale**. Metered,
who runs OpenRelay, now requires signup and an API key; the static pair is
no longer documented or honored. The TURN servers were rejecting
authentication, ICE found no relay candidate, and the connection died the
same silent death as before — with better-looking config.

I want to be precise about the failure stack here, because each layer masked
the next:

1. The protocol was correct. Tests proved it.
2. The transport choice assumed free infrastructure (PeerJS broker + public
   TURN) would behave like a product. It behaves like a demo.
3. The error surface hid the cause. "Could not find room" conflated *room
   does not exist*, *host left*, and *network path impossible* into one
   message — my message, my conflation. Diagnosis required reading my own
   timeout code and testing both directions to rule out code bugs.
4. The healthy-looking host lobby was actively misleading. A room that
   nobody can join should not present as ready.

## Options at that point

- **Sign up for a real TURN service** (Metered free tier or similar) and
  embed API-key-derived credentials. Works, but: credentials in a public
  static site are extractable, free tiers have quotas, and I would be
  running production traffic on a key anyone can lift. Also still WebRTC's
  full NAT-traversal complexity for a turn-based card game moving KBs of
  JSON.
- **Run my own backend** (WebSocket server + rooms). The "proper" answer,
  and a real cost: hosting, deploys, uptime, abuse surface — for a family
  card game. Also the right answer eventually; see the scaling path in
  [architecture](../architecture.md#scaling-path).
- **Relay through a public message broker.** Both browsers make *outbound*
  connections to a broker — the same direction as loading a web page, which
  household NATs and firewalls already allow. No traversal, no inbound
  ports, no credentials of mine to leak. The broker only forwards small
  JSON envelopes; the host stays authoritative.

I picked the broker. That is [Phase 4](04-mqtt-relay.md). The decision is
recorded in [ADR 0004](../adr/0004-mqtt-relay-over-webrtc.md).

## What worked, even here

The layering. When the transport died, the blast radius was one adapter file
and a dependency. `protocol.ts`, the engine, the UI, and their tests did not
change — the protocol tests I had written against a mock transport became
the specification the new transport had to satisfy. Designing
`TransportConnection` as an interface was the single decision that turned a
rewrite into a swap. I did it for testability; it paid out as
replaceability.

Host-authoritative + intent validation + full-state broadcast also survived
unchanged, because none of those choices were ever about WebRTC.

## Performance notes

Irrelevant, and that is the point: the fastest transport that does not
connect has infinite latency. WebRTC's peer-to-peer latency advantage over a
broker relay is real and worthless for a turn-based game where a human takes
seconds per move and messages are a few KB.

## Lessons

1. **Test the acceptance criterion, not a proxy for it.** "Online works"
   meant two households. My tests proved "protocol works over a mock" and
   "lobby renders." The first real cross-network attempt failed in under a
   minute. If I had run that test before merging, Phase 3 would have been a
   spike, not a release.
2. **Free infrastructure is a dependency with no SLA and no changelog.**
   Public brokers and static TURN credentials can rot silently. If a
   critical path depends on one, verify it live and continuously — or
   design so its failure is visible and survivable.
3. **Error messages are diagnostics.** One message for three failure modes
   cost me a debugging cycle. The transport now has typed errors
   (broker-unreachable vs room-not-found vs room-taken), and the very next
   failure — blocked ports — was diagnosable from the UI text alone.
4. **A healthy-looking lobby that nobody can join is a lie.** Presence and
   reachability are different facts; the UI should not assert the second
   when it only knows the first.
5. **Choose boring transport for boring traffic.** Turn-based JSON does not
   need peer-to-peer anything. Outbound connections to a relay are the most
   NAT-compatible shape there is — it is how the web already works.
