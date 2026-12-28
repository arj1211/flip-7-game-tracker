# Architecture

I built Flip 7 in four phases — a score tracker, a playable game, an online
mode that failed across households, and a relay transport that fixed it. This
document describes the system as it stands at v2.1.1. The phase documents
explain how it got here and what each step taught me:

1. [Phase 1 — The tracker](phases/01-tracker.md)
2. [Phase 2 — The engine](phases/02-engine.md)
3. [Phase 3 — WebRTC and the NAT wall](phases/03-webrtc-failure.md)
4. [Phase 4 — The MQTT relay](phases/04-mqtt-relay.md)

The one-sentence version: **the game rules live in one pure, framework-free
engine, and every mode — bots, pass-and-play, online — is just a different way
of feeding intents into it.** There is no backend I operate. The app is a
static site on GitHub Pages; online play relays small JSON messages through
public MQTT brokers, with the host's browser tab as the authority.

## Layers

Dependencies point down only. The engine knows nothing about React, MQTT, or
bots. The transport knows nothing about Flip 7. That separation is not
aesthetic — it is the reason I could delete the entire WebRTC transport and
replace it with MQTT without touching game logic, protocol logic, or the UI.

```mermaid
flowchart TD
    UI["UI (React)<br/>App · Tracker · GameTable · Online · LocalGame · Celebration"]
    SESS["Sessions — intent validation + state ownership<br/>LocalSession · HostSession · GuestSession"]
    TRANS["Transport (online only)<br/>mqttTransport.ts → public MQTT brokers over WSS"]
    ENG["Engine — pure rules, no I/O<br/>engine.ts"]
    BOTS["Bots — policy over engine state<br/>bots.ts"]
    TRACK["Tracker domain + persistence<br/>domain.ts · storage.ts (localStorage)"]

    UI --> SESS
    UI --> TRACK
    SESS --> TRANS
    SESS --> ENG
    SESS --> BOTS
    BOTS --> ENG
```

ASCII fallback:

```text
┌──────────────────────────────────────────────────────────────┐
│ UI (React)   App.tsx · Tracker.tsx · GameTable.tsx           │
│              Online.tsx · LocalGame.tsx · Celebration.tsx    │
├──────────────────────────────────────────────────────────────┤
│ Sessions     LocalSession (bots / pass-and-play)             │
│              HostSession / GuestSession (online)             │
├──────────────────────────────────────────────────────────────┤
│ Transport    mqttTransport.ts (online only)                  │
│              public MQTT brokers over secure WebSockets      │
├──────────────────────────────────────────────────────────────┤
│ Engine       engine.ts — pure rules, no I/O, no React        │
│ Bots         bots.ts — policy over engine state              │
│ Tracker      domain.ts + storage.ts (localStorage)           │
└──────────────────────────────────────────────────────────────┘
```

### File map

| File | Lines | Responsibility |
| --- | ---: | --- |
| `src/game/engine.ts` | 587 | Pure rules: deck, dealing, turns, action cards, pending decisions, scoring, seeded RNG |
| `src/game/mqttTransport.ts` | 574 | MQTT-over-WSS relay: brokers, topics, presence, last will, broker cycling |
| `src/Tracker.tsx` | 624 | Score tracker UI |
| `src/game/Online.tsx` | 334 | Online setup/lobby UI; thin adapter over protocol + transport |
| `src/game/GameTable.tsx` | 330 | Shared table UI for all playable modes |
| `src/game/protocol.ts` | 318 | Transport-agnostic host/guest sessions and message types |
| `src/App.tsx` | 246 | Mode select, setup screens, `?room=CODE` deep link |
| `src/domain.ts` | 241 | Tracker model, validation, derived stats |
| `src/Celebration.tsx` | 209 | Canvas confetti/fireworks, CSS spotlights |
| `src/game/bots.ts` | 112 | Bot hit/stay thresholds and target choices |
| `src/game/localSession.ts` | 111 | Intent layer for bots + pass-and-play |
| `src/storage.ts` | 53 | Shape-guarded `localStorage` persistence |

Runtime dependencies are exactly three: `react`, `react-dom`, `mqtt`. The
production bundle is ~608 kB of JavaScript, most of it MQTT.js — the one
wart I would fix next (see [Interview Q&A](interview-qa.md#why-is-the-bundle-608-kb)).

## The engine

`engine.ts` is pure functions over plain serializable state. Every action
clones the state, mutates the clone through a small "advance" loop, and
returns it, so callers treat transitions as immutable:

```ts
createEngineGame(players, targetScore) → GameState
startRound(state, rng, deckOverride?)  → GameState
hit(state, playerId, rng)              → GameState
stay(state, playerId, rng)             → GameState
chooseTarget(state, chooserId, targetId, rng) → GameState
forceStay(state, playerId, rng)        → GameState   // disconnects
toPublicState(state)                   → PublicGameState
```

Three decisions carry the design:

**Pending decisions are explicit state.** When a Freeze, Flip Three, or
Second Chance pass needs a human choice, the engine does not block, throw, or
invoke a callback. It sets `state.pending = { type, chooserId, validTargetIds }`
and returns. The game is paused in that state until `chooseTarget` resolves
it. The advance loop then resumes whatever was interrupted: dealing, a Flip
Three mid-draw, queued actions drawn inside a Flip Three, turn advancement.
One mechanism handles every interruption, including nesting — a Flip Three
that draws another Flip Three queues it, and the queued action resolves after,
only if the target has not busted. The UI renders "who must choose what"
directly from state. There are no special cases in the UI because the engine
already enumerated the legal targets.

**Randomness is injected.** Every function that shuffles or draws takes an
`rng` parameter (default `Math.random`). Tests pass `seededRng(seed)`
(mulberry32) or an exact `deckOverride`. That is what makes 200 simulated
full games and precise rule tests — "Flip Three drawing a Freeze queues it
and it resolves only if the target survives" — deterministic.

**Public state is a projection, not a filter at send time.**
`toPublicState` returns `Omit<GameState, 'deck'> & { deckCount: number }`.
Hands are public information in Flip 7, so the only secret in the system is
deck order, and it never leaves the host's tab. Guests cannot cheat by
inspecting network traffic; the information is not there. A protocol test
asserts deck order never appears in captured wire messages.

Scoring is one function, `handScore`: number sum, doubled if ×2 is held
(×2 applies to the number sum only), plus plus-modifiers, plus the +15 Flip 7
bonus at round end. Busted is 0 regardless of modifiers held.

### State model

```ts
interface GameState {
  targetScore: number
  players: EnginePlayer[]   // hand, modifiers, status, total, bustCard, connected
  deck: Card[]              // host-only; never broadcast
  discard: Card[]
  round: number
  phase: 'dealing' | 'playing' | 'roundEnd' | 'gameEnd'
  turnIndex: number
  pending: PendingDecision | null
  log: string[]             // human-readable event feed
  lastRoundScores: Record<string, number> | null
  flip7PlayerId: string | null
  winnerId: string | null
  // internal flow bookkeeping — serializable, safe to broadcast
  startIndex: number
  dealOrder: number[]
  dealIndex: number | null
  flipThree: { targetId: string; remaining: number } | null
  queuedActions: { type: 'freeze' | 'flipThree'; chooserId: string }[]
  turnAdvanceFromId: string | null
}
```

The internal bookkeeping fields look inelegant, and they are the honest price
of the pending-decision design: if the engine can pause mid-deal or
mid-Flip-Three and resume later, everything needed to resume must live in
state, not on a call stack. I chose serializable explicitness over a generator
or continuation trick, because the state has to cross a network boundary
anyway.

## Sessions: the intent layer

A session owns state, accepts **intents** ("player X wants to hit"), validates
them (is it X's turn? is a pending decision waiting on someone else?), applies
the engine, and emits new public state to subscribers.

- **`LocalSession`** — bots and pass-and-play. Intents come from clicks and a
  ~700 ms bot timer. Validation still runs, so a UI bug cannot corrupt state.
- **`HostSession`** — online host. Intents arrive from guests over the
  transport; each is validated against authoritative state before applying.
  Out-of-turn or illegal intents are dropped. After every change, the full
  public state is broadcast.
- **`GuestSession`** — online guest. Holds no engine. Sends intents up,
  renders whatever public state the host broadcasts. Controls exist in the
  DOM only when the host says it is your turn or your decision.

Full-state broadcast instead of diffs is deliberate. State is a few KB of
JSON; every message is a complete, self-healing snapshot. A guest that misses
a message is repaired by the next one. Diffing would buy bandwidth I do not
need and cost a whole class of desync bugs. See
[ADR 0003](adr/0003-host-authoritative-full-state-broadcast.md).

## Dataflow per mode

### Score tracker

```text
Tracker.tsx ──► domain.ts pure functions ──► new Game ──► storage.ts
     ▲                                                        │
     └──────────── derived: totals, standings, winner ◄───────┘
                   (computed on render, never stored)
```

The stored document is players + rounds + per-round points. Totals, rankings,
points-to-win, best round, bust counts, averages, winner, and all-time wins
are all derived. Editing or deleting a past round therefore cannot leave a
cached total stale — there is no cached total. See
[ADR 0001](adr/0001-derived-state.md).

### Vs bots / pass-and-play

```text
click / bot timer ──► LocalSession.intent ──► validate ──► engine
                                                            │
GameTable.tsx ◄──────────── public state ◄──────────────────┘
```

### Online

```mermaid
sequenceDiagram
    participant G as Guest browser
    participant B as Public MQTT broker (WSS)
    participant H as Host browser (authoritative)

    H->>B: connect, subscribe flip7/v1/CODE/to-host
    H->>B: publish retained host-presence = online (LWT: offline)
    G->>B: connect, subscribe flip7/v1/CODE/to-guest/GUEST_ID
    G->>B: publish to-host { join, name }
    B->>H: join
    H->>B: publish to-guest/GUEST_ID { welcome, playerId }
    H->>B: broadcast lobby / state to every guest topic
    G->>B: publish to-host { intent: hit }
    B->>H: intent
    H->>H: validate turn, apply engine
    H->>B: broadcast full public state (deckCount only)
    B->>G: state
```

Topics, all namespaced by the 5-character room code:

| Topic | Direction | Purpose |
| --- | --- | --- |
| `flip7/v1/<CODE>/to-host` | guests → host | join + intents, envelope carries `from` guest id |
| `flip7/v1/<CODE>/to-guest/<guestId>` | host → one guest | welcome, lobby, state broadcasts |
| `flip7/v1/<CODE>/host-presence` | host → all | retained online/offline; host last will publishes offline |
| `flip7/v1/<CODE>/guest-presence/<guestId>` | guest → host | online/offline; guest last will publishes offline |

Messages are wrapped in an envelope `{ v: 1, from, kind, body }` so routing
metadata never pollutes protocol messages. Game messages use QoS 1
(at-least-once). Duplicates are harmless: intents are validated against
current state, so a redelivered "hit" from last turn is out-of-turn by the
time it arrives.

**Broker selection.** Brokers are tried in order — Coreflux (WSS 443),
Shiftr (WSS 443), EMQX (8084), HiveMQ (8884). The host claims its room on
the first broker it can reach where the code is free. A guest cycles the
list, sending its join on each broker and waiting for a welcome, until one
answers. That cycling is the same-broker guarantee: host and guests meet on
whichever broker both households can reach. Port 443 comes first because
restrictive networks block outbound connections to nonstandard ports but
treat 443 as ordinary HTTPS. See [ADR 0005](adr/0005-port-443-brokers.md).

**Presence without heartbeats.** Disconnect detection uses MQTT retained
messages and last wills, not application-level pings. Host tab closes
ungracefully → broker publishes the host's will → guests see host-left.
Guest drops → host sees guest-presence offline → `forceStay` + mark
disconnected. Clean exits publish explicit leave/offline first, so they are
instant rather than waiting for keepalive expiry. Room-code collision uses
the same primitive: before claiming, the host subscribes to host-presence
and listens ~900 ms; a retained "online" means the code is taken, so it
retries with a fresh code.

**Typed errors.** The transport distinguishes `BrokerUnreachableError`,
`RoomNotFoundError`, and `RoomTakenError`. That taxonomy is what let me
diagnose the port-blocking failure from the UI error alone: "could not reach
the relay service" (no broker answered) is a different failure from "room not
found" (broker fine, host absent), and conflating them would have sent me
debugging the wrong layer.

## Security model

Honest version, because the limits are real:

- **Deck order** never leaves the host. Guests cannot peek at future cards.
- **Intent validation** on the host means a modified guest client cannot act
  out of turn, target illegally, or fabricate scores. The host engine is the
  only writer of game state.
- **The host can cheat.** The host runs the engine and could modify their
  client to stack the deck. This is a trust-your-friends model, same as
  dealing physical cards. Fixing it requires a server authority or
  commit-reveal shuffling — both out of scope for casual play, both discussed
  in the [Q&A](interview-qa.md#how-do-you-prevent-cheating).
- **The room code is the only secret.** 5 characters from an unambiguous
  alphabet. Anyone who knows or guesses it can subscribe to the room topics
  and watch names, hands, and scores. Public brokers are anonymous shared
  test services; the broker operator can also see message contents. Fine for
  a card game with friends; I say so in the README rather than implying
  privacy I do not provide.
- **No accounts, no PII.** Player names are free text chosen per session.
  Tracker data stays in the browser's `localStorage`.

## Performance notes

- Engine transitions clone state (structured clone of a few KB) — trivially
  cheap at human turn rates; 200 simulated full games run inside a ~6 s test
  suite.
- A state broadcast is a few KB of JSON per action, fanned out to at most 11
  guest topics. Bandwidth is a non-issue; latency is one broker round trip,
  dominated by geography to the public broker. In the cross-network
  acceptance test, joins completed in seconds and turn sync felt immediate.
- The real performance cost is the bundle: ~608 kB JS, mostly MQTT.js,
  loaded even for tracker-only users. Code-splitting the online mode behind a
  dynamic import is the obvious fix; an earlier attempt broke a jsdom UI test
  and I reverted it rather than fight the test setup mid-incident. It is
  documented technical debt, not a surprise.

## Testing strategy

Layered, each layer testing the real code of the layer below it:

- **Unit** (`engine.test.ts`, `domain.test.ts`) — forced decks for exact
  rule scenarios; bot thresholds and targeting.
- **Simulation** (`simulation.test.ts`) — 200 seeded bot-vs-bot full games
  (2/4/8/12 players) asserting termination, winner ≥ target, totals equal
  independently recomputed round scores, and invariants at every step: no
  duplicate numbers in live hands, card counts never exceed deck composition,
  no negative scores.
- **Protocol** (`protocol.test.ts`) — host/guest over an in-memory mock
  transport: lobby sync, out-of-turn rejection, identical guest state, deck
  order absent from wire messages, disconnect auto-stay, host-left, late-join
  and full-room rejection.
- **Transport** (`mqttTransport.test.ts`) — the real MQTT adapter over an
  in-memory fake broker implementing topic routing with `+` wildcards,
  retained messages, and last wills: full online game, LWT disconnect paths,
  collision, broker fallback and guest cycling, error taxonomy.
- **UI** (`App.test.tsx`) — Testing Library play tests: mode navigation,
  vs-bots and local games clicked through to round summary, target picker.
- **E2E** (`tests/e2e/play.spec.ts`) — Playwright against the production
  build, including the `?room=` deep link.
- **Live verification** — the layer that caught what tests could not:
  cross-network host/guest play tests against the deployed site. Both online
  failures (WebRTC NAT, blocked ports) were invisible to every automated
  test and obvious within a minute of real cross-household play. That gap is
  the subject of [Phase 3](phases/03-webrtc-failure.md).

CI on every PR: lint (oxlint), typecheck, coverage, build, and Playwright
e2e as separate checks; deploy to GitHub Pages is gated on the same checks.
One operational note: the automation I used to push code could not push
`.github/workflows/` files (the GitHub App lacks workflows permission, a
separate grant from contents), so workflow files were added manually. The
proposed workflow sources live in `docs/ci/` for that reason.

## Scaling path

What breaks first, and what I would do about it, in order:

1. **Public broker dependence.** No SLA, shared rate limits, operator
   visibility. First move: my own MQTT broker or a WebSocket service. Because
   sessions depend only on the `TransportConnection` interface, this is a
   transport swap, not a rewrite.
2. **Host tab as single point of failure.** Move authority server-side:
   rooms become server objects, host becomes a role rather than the machine
   running the engine. This also fixes host cheating and enables rejoin.
3. **Reconnection and persistence.** Server-held state + player identity
   (even anonymous tokens) allows rejoin, late join as spectator, and game
   history. Client-side, the full-state broadcast already makes resync
   trivial — a reconnecting guest needs one snapshot.
4. **Abuse surface.** Room-code guessing, topic spam, broker flooding.
   Server-side: authenticated connections, per-room authorization, rate
   limits, longer codes or signed join tokens.
5. **Scale proper.** At 10k concurrent rooms the game logic is still
   trivial (turn-based, KBs per action); the hard parts are connection
   fan-in, presence churn, and room lifecycle — all standard WebSocket
   fleet problems, sharded by room id. Nothing in the engine changes.

The architecture was chosen so each of these is an incremental step, not a
rewrite. Whether that was foresight or luck: the layering came from wanting
deterministic tests, and the scaling properties fell out of it. I will take
the credit for the tests.
