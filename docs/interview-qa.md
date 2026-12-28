# Interview Q&A — system design review prep

Questions I expect from a staff engineer walking through this project, with
the answers I would give. Each answer is grounded in what is actually built;
limitations are stated, not spun. Background:
[architecture](architecture.md) and the four phase documents.

## Why is there no backend?

Because the requirements did not need one, and a backend is a liability you
operate forever: hosting, deploys, patching, uptime, abuse. The tracker is
local-first (`localStorage`, derived state). Online play needs message
relay and an authority; the host's tab is the authority and public MQTT
brokers are the relay. That covers 2–12 player casual games at zero marginal
cost. The honest boundary: the moment I want accounts, cross-device history,
rejoin, or anti-cheat against the host, I need a server — and the layering
(transport behind an interface, protocol transport-agnostic) makes that a
swap, not a rewrite. I chose to spend complexity budget on rules correctness
and connectivity, where users actually felt failures.

## How do you prevent cheating?

Guests, fully: deck order never leaves the host (broadcasts carry
`deckCount` only, asserted in protocol tests), intents are validated
host-side against turn/decision ownership and legal targets, and controls
are absent from the DOM when it is not your turn. A modified guest client
cannot act out of turn or fabricate state.

The host, not at all: they run the engine and could stack the deck with a
modified client. That is the trust-your-friends model, same as physical
cards. Fixes in increasing order of machinery: server authority (host
becomes a role, not the machine), or commit-reveal shuffling (host commits
to a deck hash before dealing, reveals after — proves no mid-game restacking
but not a stacked initial deck without multi-party shuffle). For this
product, server authority is the right eventual answer; cryptography would
be showing off.

## Why MQTT and not raw WebSockets?

Raw WebSockets need a server endpoint I operate — that was the thing I was
avoiding. MQTT gave me, off the shelf from public brokers: pub/sub topics
that map directly onto room routing, retained messages for presence and
collision detection, last wills for disconnect detection, and QoS 1
delivery. I would have had to build presence/heartbeat/reconnect semantics
myself on raw WebSockets, on infrastructure I would also have to run. The
cost is MQTT.js bundle weight and dependence on public brokers. If I later
run my own service, I would likely drop to raw WebSockets with my own
protocol — the `TransportConnection` interface means only the adapter
changes.

## Why not Firebase / Supabase / a hosted realtime service?

Viable, and probably the pragmatic product choice. I passed because: account
and vendor coupling for a side project, SDK weight comparable to MQTT.js,
and their data models (documents/rows with security rules) fit a
host-authoritative intent protocol awkwardly — I would be fighting the
abstraction to express "only the host writes state, guests append intents."
MQTT topics expressed that directly with no account. If requirements grew to
accounts + persistence + history, a hosted backend becomes much more
attractive and I would re-evaluate.

## What breaks at 10,000 concurrent rooms?

Not the game logic — turn-based, a few KB per action, engine transitions are
microseconds. What breaks, in order:

1. **Public brokers.** Rate limits, connection caps, and fair-use enforcement
   end the free ride long before 10k rooms. This is the first wall and it is
   not close.
2. **Room-code space.** 5 characters from an unambiguous alphabet is fine for
   casual collision avoidance with retry; at 10k concurrent rooms, guessing
   and collision rates need longer codes or signed join tokens.
3. **Abuse surface.** Anonymous topic writes, spam joins, presence flooding.
   Needs authenticated connections and per-room authorization — i.e., my own
   broker or WebSocket fleet.
4. **Presence churn.** Retained messages and last wills at that connection
   volume are a real load pattern; manageable with sharding by room id, but
   it is capacity planning I currently do not do because someone else's
   broker absorbs it.

The architecture's answer: replace the transport with my own WebSocket
service, shard rooms by id, move authority server-side. Engine, protocol
messages, and UI survive. Nothing about 10k rooms changes the rules engine;
it changes who operates the pipes.

## How would you add reconnection / rejoin?

Client side is already easy: full-state broadcast means a reconnecting guest
needs exactly one snapshot to resync — no event replay. The hard parts are
identity and authority. Today a guest is a connection; if it drops, the host
auto-stays them and marks them disconnected, and there is no way to prove a
new connection is the same player. Minimum viable rejoin: host issues each
guest a random resume token at welcome; guest presents it on reconnect; host
rebinds the player slot if the token matches and the game is still running.
That works within the host-authoritative model. Its limits: host tab death
still ends everything, and token theft is room-code-level security. Real
rejoin across host failure requires server-held state.

## How would you add persistence and accounts?

Server-side state is the prerequisite; accounts are identity on top. I would
keep anonymous play (room code, no account) and make accounts additive:
saved tracker history across devices, game history, friends list. The
tracker domain model (players + rounds, everything derived) serializes as-is
to a server document. What I would not do is bolt accounts onto the current
public-broker design — identity without a server authority to enforce it is
decoration.

## Why full-state broadcast instead of diffs or events?

State is a few KB; actions happen at human pace. Full snapshots are
self-healing — a missed message is repaired by the next — and eliminate
desync classes (missed event, ordering, version skew) plus the resync
protocol diffs eventually demand. The cost is bandwidth I have in abundance.
I would revisit for real-time games, large state, or metered connections;
none apply. It also made the acceptance test easy to verify: both sides'
rendered state either matches exactly or it does not.

## Why is the bundle 608 kB?

Mostly MQTT.js, loaded for every visitor including tracker-only users. That
is a real wart. The fix is code-splitting: dynamic-import the online mode so
tracker/bots/local users never download the MQTT client. I attempted the
split once; it broke a jsdom UI test and I reverted rather than fight test
infrastructure in the middle of a connectivity fix. It is documented debt
with a known remedy, prioritized below correctness. If pressed on numbers:
~608 kB JS + ~10 kB CSS, gzip substantially less, cached after first load,
on a site whose users arrive by shared link to play a game — acceptable,
not admirable.

## What is your cost model?

Zero dollars, deliberately. GitHub Pages hosting, GitHub Actions CI,
public MQTT brokers, no accounts, no database. The costs I pay instead are
capability ceilings: no SLA, no privacy from broker operators, no
persistence, host-tab fragility. That trade is correct for a portfolio/family
project and wrong for a product with users who depend on it. The first dollar
I would spend is a small WebSocket service; the architecture is shaped so
that dollar buys a transport swap, not a rewrite.

## How do you observe/debug production issues with no backend?

Honestly: thinly. There is no telemetry, no error reporting, no analytics.
Debugging so far has been structured error taxonomy in the UI
(broker-unreachable vs room-not-found vs room-taken), a broker smoke script
in the repo (`scripts/mqtt-smoke.mjs`), and live cross-network play tests.
That was sufficient because failures were total and reproducible. It would
not catch partial degradation — one broker slow, one region blocked,
intermittent disconnects. The grown-up version: privacy-respecting error
reporting (join success/failure by broker, error class, no names or game
data), which would also tell me broker health in the wild instead of from my
desk. Absence of observability is the limitation I would fix first after
code-splitting.

## How do you handle abuse and rate limiting?

Today, mostly by smallness: room codes are unguessable enough for casual
play, topics are namespaced per room, payloads are validated defensively
(envelope shape, message type, then host-side intent validation), and a
spammer's blast radius is one room's lobby. What I do not have: join rate
limits, flood protection, or any defense against someone subscribing to a
known code and watching, or publishing garbage to `to-host` to make the host
churn validation. Public brokers impose their own limits, which bounds the
worst case. Real abuse handling requires authenticated connections on
infrastructure I control — same server conversation as everything else.

## What happens on mobile when the tab backgrounds?

Mobile browsers throttle timers and may suspend the tab; MQTT keepalive and
the WebSocket can drop. Consequences by role: a backgrounded guest may
disconnect → host auto-stays them and marks disconnected; returning does not
rejoin (no resume tokens today). A backgrounded host is worse: if the
connection drops long enough for the last will to fire, guests see host-left
and the room ends. Mitigations in place: explicit clean-exit messages,
generous keepalive, auto-reconnect to the same broker on transient drops.
Not in place: wake locks, resume tokens, host migration. For a game played
in the same sitting, acceptable; for anything asynchronous, this is the
first thing to fix, and it points at server authority again.

## Why did WebRTC fail, and why didn't tests catch it?

Two stacked causes: PeerJS defaults are STUN-only, which cannot traverse
symmetric NATs without a TURN relay; and the public OpenRelay TURN static
credentials I added are stale — Metered moved to signup/API-key credentials,
so the relay rejected auth and ICE found no path. Failure mode was a silent
guest timeout with a healthy-looking host lobby.

Tests did not catch it because every automated test used a mock transport or
friendly networks. I had verified the protocol exhaustively and the
connectivity not at all, while my stated acceptance criterion was
cross-household play. The fix was process as much as code: live
cross-network acceptance tests as a release gate for online changes, typed
errors so failures identify their layer, and a broker smoke script for
verifying free infrastructure instead of trusting tutorials.

## How is the engine tested? How do you know the rules are right?

Three layers. Unit tests with forced deck orders for exact scenarios —
queued actions inside Flip Three, Second Chance pass/discard, scoring order
with ×2 and plus modifiers, tie-continue, deck rebuild. Simulation: 200
seeded bot-vs-bot full games across 2/4/8/12 players asserting per-step
invariants (no duplicate numbers in live hands, card conservation against
deck composition, non-negative scores) and end-state correctness (winner ≥
target, totals equal independently recomputed round scores). UI/e2e play
tests clicking through real games. Deterministic seeded RNG makes every
failure reproducible. What this does not prove: that my rule interpretation
matches the official game in every corner — I verified rules against
published sources, and play-testing with humans caught presentation bugs
tests could not.

## Why TypeScript / React / Vite? What would you change?

TypeScript because the state machine and message protocol benefit enormously
from discriminated unions — `Message`, `Card`, `pending.type` — and the
compiler catches whole classes of protocol drift. React because the UI is a
pure render of state, which matches the architecture. Vite for fast dev and
trivial static builds. What I would change: code-split MQTT.js (above);
consider whether the tracker and game should be separate entry points so
tracker users ship less JS; and I would not reach for a state-management
library — sessions already own state, React renders it, and adding Redux
would be a second source of truth.

## How does the bot strategy work? Is it optimal?

Threshold policy from strategy analysis, not search: stay thresholds by
number-card sum and hand size (27/28/30/38 — 38 at six cards because the
seventh earns +15), adjusted for player count, modifiers, and Second Chance,
with endgame overrides for must-hit and lock-in situations, and heuristic
targeting for Freeze/Flip Three/Second Chance pass. It is not optimal —
optimal play depends on full table state, unseen-card counting, and
win-probability rather than expected score, especially endgame. The bots are
there to be credible opponents and, just as importantly, simulation drivers
that exercise the engine across thousands of rounds. A Monte Carlo bot would
be a fun upgrade and is possible precisely because the engine is pure and
fast: clone state, simulate completions, pick the best action.

## What are the biggest limitations, ranked?

1. **Public broker dependence** — no SLA, operator visibility, room code as
   only secret. Bounds privacy and availability.
2. **Host tab single point of failure** — no rejoin, no host migration, host
   can cheat.
3. **No observability** — partial degradation in the wild would be invisible.
4. **Bundle size** — MQTT.js paid by every visitor; fix known, not yet done.
5. **No persistence for playable games** — reload ends the game; tracker
   persists locally only.

Every one has a known remedy, and the remedies mostly converge on "run a
small server." The project is deliberately on the zero-infrastructure side
of that line, with the architecture shaped so crossing it is incremental.

## If you had another month, what would you build?

In order: code-split the online bundle; resume tokens for guest rejoin
within host authority; privacy-respecting join/error telemetry by broker;
then the real step — a small WebSocket rooms service with server authority,
which unlocks rejoin across host failure, anti-cheat, persistence, and
accounts in one move. After that, Monte Carlo bots and spectator mode,
because the engine makes both cheap. What I would not build: matchmaking,
rankings, or social features. The game is for people who already know each
other; the room code is the social graph.
