# Flip 7 — Tracker & Game

**▶ Play it live: https://arj1211.github.io/flip-7-game-tracker/**

A [Flip 7](https://theop.games/products/flip-7) companion with four modes,
built as a static site with no backend — including online multiplayer where
players in different households join by room code. That last part took three
attempts and two architecture changes; the full story is documented below,
failures included.

- **Score tracker** — playing with real cards? Add 2–12 players, punch in
  each round's points (one-tap **Bust** buttons; blanks count as 0), and
  watch the leaderboard, running totals, and points-to-win update live.
  Rounds can be edited or deleted, past games are saved with an all-time
  wins tally, and the winner gets spotlights, confetti, and fireworks.
- **Play vs bots** — a full digital game against 1–11 computer opponents
  that play threshold-based strategy.
- **Local multiplayer** — 2–12 named players sharing one device,
  pass-and-play with a turn indicator.
- **Online multiplayer** — create a room, share the 5-character code (or
  the `?room=CODE` join link), and friends join from their own devices,
  on their own networks.

First to the target score (200 by default) at the end of a round wins.

## The build story

This project was built in four phases, each documented as a technical
deep-dive — design decisions, tradeoffs, what failed and why:

1. **[Phase 1 — The tracker](docs/phases/01-tracker.md)** — derived state,
   local-first persistence, and a GitHub permissions debugging story.
2. **[Phase 2 — The engine](docs/phases/02-engine.md)** — Flip 7 rules as a
   pure state machine: pending decisions, injected randomness, 200 simulated
   games as a rule oracle.
3. **[Phase 3 — WebRTC and the NAT wall](docs/phases/03-webrtc-failure.md)**
   — online play that passed every test and failed across households.
   STUN, TURN, and stale public credentials.
4. **[Phase 4 — The MQTT relay](docs/phases/04-mqtt-relay.md)** — outbound
   connections, broker cycling, port-443 brokers, and the cross-network
   acceptance test that finally passed.

Plus: **[architecture overview](docs/architecture.md)** (layers, dataflow,
security model, scaling path),
**[architecture decision records](docs/adr/)**, and an
**[interview Q&A](docs/interview-qa.md)** covering cheating, scale,
reconnection, cost, and limitations.

## Architecture in one diagram

The rules live in one pure, framework-free engine; every mode is a different
way of feeding intents into it. Dependencies point down only — which is why
the online transport could be ripped out and replaced (WebRTC → MQTT)
without touching game logic.

```mermaid
flowchart TD
    UI["UI (React)<br/>App · Tracker · GameTable · Online · LocalGame"]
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

```text
src/
  App.tsx              Home / mode select, setup screens, ?room= deep link
  Tracker.tsx          Score tracker UI
  domain.ts            Tracker model, validation, derived stats
  storage.ts           Tracker localStorage persistence (shape-guarded)
  Celebration.tsx      Canvas confetti + fireworks for winner screens
  game/
    engine.ts          Pure Flip 7 engine: deck, dealing, turns, actions,
                       pending target decisions, scoring, seeded RNG
    bots.ts            Bot hit/stay thresholds and target choices
    protocol.ts        Transport-agnostic online host/guest sessions
    localSession.ts    Local intent layer (bots + pass-and-play)
    GameTable.tsx      Shared game table UI (hands, controls, log, summary)
    LocalGame.tsx      Bots + pass-and-play UI over LocalSession
    mqttTransport.ts   MQTT-over-WSS relay transport (public brokers)
    Online.tsx         Thin UI adapter over protocol.ts + mqttTransport.ts
    *.test.ts(x)       Unit, simulation, protocol, transport, UI tests
tests/e2e/             Playwright e2e play tests
scripts/mqtt-smoke.mjs Live broker reachability check (round-trip per broker)
docs/                  Architecture, phase deep-dives, ADRs, interview Q&A
```

Key properties:

- **Engine is pure and serializable.** Functions clone state, run a small
  "advance" loop (dealing, Flip Three draws, queued actions, turn order),
  and pause with an explicit `pending` decision whenever a player must pick
  a target. Randomness is injected, so every rule is deterministically
  testable.
- **Host is authoritative online.** Deck order never leaves the host's tab
  (broadcasts carry only a card count); guests send intents, the host
  validates and broadcasts full public state.
- **Tracker stores facts, derives views.** Totals, standings, and winner are
  computed from round rows, never cached — editing history can never desync
  the leaderboard. Data lives only in the browser's `localStorage`;
  playable games are not persisted.

## How online rooms work

There is no backend of mine — the app deploys as a static site (GitHub
Pages). Online play relays messages through **public MQTT brokers** over
secure WebSockets (`src/game/mqttTransport.ts`):

- The **host is authoritative**: the game engine, including deck order,
  lives only in the host's browser tab. Guests send intents
  (hit / stay / choose target); the host validates that it is really
  that player's turn or decision, applies the engine, and broadcasts
  the public state. Broadcasts never include deck order — only the
  card count. (Hands are public information in Flip 7.)
- Each browser only makes an **outbound** WSS connection to a broker,
  so players in different households connect reliably — no NAT
  traversal, port forwarding, or same-network requirement. Brokers on
  **port 443** are tried first (Coreflux's public broker, then
  Shiftr's), because many networks and proxies block outbound
  connections to nonstandard ports; EMQX (8084) and HiveMQ (8884) are
  fallbacks. This replaced an earlier PeerJS/WebRTC transport, which
  timed out across households because free TURN relays are unreliable
  ([Phase 3](docs/phases/03-webrtc-failure.md) has the autopsy).
- Rooms live on topics namespaced by the 5-character room code
  (`flip7/v1/<CODE>/…`). The host claims the code by publishing a
  retained presence message (retrying with a new code on collision);
  guests cycle the broker list until the host welcomes them, so host
  and guests always meet on the same broker. Disconnects are detected
  via MQTT last-will presence messages.
- **The host must keep their tab open.** If the host closes it, the
  room ends and guests see a "host left" message. A guest who
  disconnects mid-game auto-stays for the round and is marked
  disconnected; they cannot rejoin a game in progress.
- Lobby: the host sets the target score and starts the game once at
  least 2 players (max 12) have joined. Joining after the game starts
  is not allowed.
- **Privacy, honestly:** public brokers are shared, anonymous test
  services with no uptime guarantee. Game messages (names, hands,
  scores — small JSON) are visible to the broker operator and to
  anyone who knows or guesses the room code; the code is the only
  secret. Fine for casual play with friends; don't put anything
  sensitive in your player name. `scripts/mqtt-smoke.mjs` checks
  broker reachability with a two-client round-trip.

## Rules implemented

94-card deck: numbers 0×1, 1×1, 2×2, … 12×12; modifiers +2/+4/+6/+8/+10
and x2 (one each); Freeze, Flip Three, and Second Chance (three each).

Each round, everyone is dealt one face-up card in turn order, resolving
action cards as dealt. On your turn, **Hit** to draw or **Stay** to bank
your round score. A duplicate number busts you (0 for the round) unless
you hold a Second Chance, which discards the duplicate and saves you.
Second Chance: max one held — draw another and you must pass it to an
active player without one (or discard it if nobody can take it).
**Freeze** makes a target bank and leave the round. **Flip Three** makes
a target draw three cards one at a time, stopping early on a bust or
Flip 7; Freeze/Flip Three cards drawn during it queue and resolve after.
Collecting **7 unique number cards** ends the round immediately for
everyone and earns a +15 bonus. Scoring: sum the numbers, x2 doubles the
number sum only, add plus modifiers, add the Flip 7 bonus. The game ends
at the end of a round where someone is at or over the target; the highest
total wins, and a tie at the top plays another round. If the deck runs
out mid-round, it is rebuilt excluding cards in hands.

## Run it locally

```sh
npm install
npm run dev      # local development server
npm test         # unit + integration + simulation + UI play tests (Vitest)
npm run build    # type-check + production build into dist/
npm run preview  # preview the production build
```

## Testing

74 unit/integration tests + 5 Playwright e2e, all green in CI on every PR
(lint, typecheck, coverage, build, and e2e as separate checks; deploy is
gated on them):

- **Unit** (`src/game/engine.test.ts`, `src/domain.test.ts`) — deck
  composition, busts, Second Chance save/pass/discard, Freeze, Flip Three
  (including queued actions and early bust stop), Flip 7 bonus, scoring
  order with x2/plus modifiers, game-end and tie-continue, deck
  reshuffle, and bot hit/stay thresholds and target choices.
- **Simulation / integration** (`src/game/simulation.test.ts`) — 200+
  seeded bot-vs-bot full games across 2/4/8/12 players asserting
  termination, winner ≥ target, totals equal independently recomputed
  round scores, and invariants at every step (no duplicate numbers, card
  counts never exceed deck composition, no negative scores). Also
  scripted-human local games driven through `LocalSession`, the same
  intent layer the UI uses.
- **Online protocol** (`src/game/protocol.test.ts`) — host/guest logic
  (`HostSession`/`GuestSession` in `src/game/protocol.ts`) over an
  in-memory mock transport: join/lobby sync, host start, out-of-turn
  intent rejection, identical public state for all guests, deck order
  never on the wire, guest disconnect auto-stay, host-left
  notification, full-room and late-join rejection.
- **MQTT transport** (`src/game/mqttTransport.test.ts`) — the real
  MQTT adapter over an in-memory fake broker (topic routing, retained
  presence, last-will): host + 2 guests through a full game, guest
  drop via LWT, clean leave, host drop/close host-left, room-code
  collision, broker fallback and guest broker-cycling, and
  room-not-found vs broker-unreachable errors. `Online.tsx` is a thin
  UI adapter over this tested logic.
- **UI play tests** (`src/App.test.tsx`, Testing Library + jsdom) —
  render the app, navigate mode select, set up vs-bots and local games,
  click Hit/Stay, resolve a target picker, reach the round summary and
  next round.
- **Coverage** — `npm run test:coverage` (Vitest v8) reports coverage for
  the engine, bots, protocol, local session, and tracker domain
  (currently ~92% statements / ~95% lines on game logic).
- **E2E** (`tests/e2e/play.spec.ts`, Playwright) — mode select, vs-bots
  and local game start, tracker setup, and the `?room=` deep link
  against the production build. Run locally:

  ```sh
  npx playwright install chromium   # once
  npm run test:e2e
  ```

Automated tests are necessary, not sufficient: both online failures
(WebRTC NAT traversal, blocked broker ports) were invisible to the suite
and caught by live cross-network play tests against the deployed site.
That story is [Phase 3](docs/phases/03-webrtc-failure.md) and
[Phase 4](docs/phases/04-mqtt-relay.md).

## Deploy

The repo ships GitHub Actions workflows: CI (lint, typecheck, coverage,
build, Playwright e2e) on pull requests, and deploy to GitHub Pages on
every push to `main`, gated on the same checks. Enable Pages once under
**Settings → Pages → Source: GitHub Actions**. Vite is configured with a
relative base path, so the build also works from any static host or
sub-path. Online rooms need no server configuration. Proposed workflow
sources are mirrored in `docs/ci/` (workflow files themselves must be added
manually — see [Phase 1](docs/phases/01-tracker.md#what-failed)).

## Tech stack

React 19, TypeScript, Vite, Vitest, Playwright, MQTT.js, oxlint.
Runtime dependencies: `react`, `react-dom`, `mqtt` — that's the list.
