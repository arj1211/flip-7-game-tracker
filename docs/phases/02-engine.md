# Phase 2 — The engine: rules as a pure state machine

*Part 2 of a four-part build story. Previously: [the tracker](01-tracker.md).
Next: [WebRTC and the NAT wall](03-webrtc-failure.md).*

## The goal

Turn the tracker into the actual game: play vs 1–11 bots, or pass-and-play
with 2–12 humans on one device. That means implementing Flip 7's rules
faithfully, including the parts that look simple until you write them down:

- 94-card deck: numbers 0×1, 1×1, 2×2, … 12×12; modifiers +2/+4/+6/+8/+10
  and ×2 (one each); Freeze, Flip Three, Second Chance (three each).
- Deal one face-up card to each player in turn order, **resolving action
  cards as dealt** — your first card can be a Freeze you must immediately
  aim at someone, possibly yourself, possibly as the only active player.
- Hit to draw, Stay to bank. A duplicate number busts you to 0 unless you
  hold a Second Chance, which discards the duplicate and saves you. Max one
  Second Chance held; draw a second and you must pass it to an active player
  without one, or discard it if nobody can take it.
- Freeze makes a target bank and leave the round. Flip Three makes a target
  draw three cards one at a time, stopping early on bust or Flip 7 — and
  Freeze/Flip Three cards drawn *during* a Flip Three queue up and resolve
  afterward, only if the target has not busted, with the target chosen by
  whoever drew them.
- Seven unique numbers ends the round immediately for everyone, +15 bonus.
- Scoring order: number sum → ×2 doubles the number sum only → plus
  modifiers → Flip 7 bonus. Game ends at the end of a round where someone is
  at or over target (200 default); highest total wins; a tie at the top
  plays another round. Deck exhaustion mid-round rebuilds the deck excluding
  cards in hands.

The hard part is not any single rule. It is that the game **pauses for human
choices in the middle of other mechanics** — mid-deal, mid-Flip-Three,
mid-queue — and must resume exactly where it left off. That is the design
problem of this phase.

## Design decision: pending decisions as explicit state

The engine (`src/game/engine.ts`, 587 lines) is pure functions over plain
serializable state. Actions clone state, mutate the clone through a small
"advance" loop, and return it:

```ts
hit(state, playerId, rng)                       → GameState
stay(state, playerId, rng)                      → GameState
chooseTarget(state, chooserId, targetId, rng)   → GameState
```

Whenever a player must choose a target, the engine stops advancing and sets:

```ts
pending: { type: 'freeze' | 'flipThree' | 'secondChancePass',
           chooserId: string,
           validTargetIds: string[] }
```

Everything needed to resume — deal order and index, Flip Three context
(target, draws remaining), the queued-actions list, whose turn advances next
— lives in state as plain data. `chooseTarget` validates the choice against
`validTargetIds`, applies it, and the advance loop picks up where it left
off.

Alternatives I considered:

- **Callbacks / async engine.** `await chooseTarget()` inside the dealing
  loop reads beautifully and is a trap: state now lives on a call stack, so
  it cannot be serialized, broadcast to online guests, snapshot-tested, or
  resumed after a reconnect. Online play (Phase 3) would have forced a
  rewrite.
- **Generator-based engine.** Same problem in a trench coat; a suspended
  generator is not data.
- **Event sourcing.** Overkill. The log I keep is a human-readable string
  feed for the UI, not a source of truth.

Explicit state costs some elegance — `GameState` has bookkeeping fields
(`dealIndex`, `queuedActions`, `turnAdvanceFromId`) that a reader has to
learn. It buys: the UI renders the target picker directly from `pending`
with zero rule knowledge; bots answer decisions through the same
`chooseTarget` path as humans; online guests see exactly who is being waited
on; and every intermediate state is a testable value. See
[ADR 0002](../adr/0002-pure-engine-pending-decisions.md).

## Design decision: injected randomness, forced decks

Every drawing function takes an `rng` (default `Math.random`), and
`startRound` accepts a `deckOverride`. Tests use `seededRng` (mulberry32) for
reproducible shuffles and exact deck orders for rule scenarios: "Flip Three
draws Freeze, then a duplicate — the queued Freeze must not resolve." Without
this, testing nested action resolution means mocking `Math.random` globally
and praying. With it, each rule is a small deterministic arrange/act/assert.

## Bots: strategy as a policy function

`src/game/bots.ts` is 112 lines and contains no game logic — only decisions
over engine state. Before writing it I worked out the strategy properly:
stay thresholds by number-card sum and hand size (27 with ≤3 cards, 28 with
4, 30 with 5, 38 with 6 — because at 6 cards one more can earn the +15),
adjusted ±1 per player-count difference from 4, lowered for plus modifiers
and ×2, always hit holding a Second Chance, and endgame overrides (must-hit
when someone is already past 200 and staying leaves you behind; lock in when
safely ahead). Targeting: Freeze the highest projected total with upside,
Flip Three the highest bust-risk hand without a Second Chance, pass a Second
Chance to whoever it helps least.

Bots act through the same intent layer as humans (`LocalSession`), on a
~700 ms timer so a human can follow. A bot bug can make a bad decision; it
cannot make an illegal one, because the session validates intents regardless
of source.

## Testing: simulation as a rule oracle

Unit tests cover named scenarios, but the layer I trust most is
`simulation.test.ts`: **200 seeded bot-vs-bot full games** across 2/4/8/12
players, asserting at every step that no live hand contains duplicate
numbers, card counts never exceed deck composition, scores are never
negative — and at game end that the winner is at or over target and every
total equals an independently recomputed sum of round scores. Plus scripted
human games driven through `LocalSession`, the exact intent path the UI uses.

This catches the bug class unit tests miss: state-machine leaks. A queued
action resolving twice, a turn advancing past a player who should act, a card
duplicated during deck rebuild — each shows up as an invariant violation in
some seed, with the seed printed for reproduction. Coverage on game logic
sits around 92% statements / 95% lines, but the number I actually care about
is that the invariants hold over thousands of rounds I never hand-wrote.

## What failed

**Play-testing found what tests could not: the game was correct and
confusing.** Three findings from actually playing the deployed build:

1. Every player card was labelled "YOU" in pass-and-play — technically the
   local player, actively misleading when handing the device around. Fixed
   by suppressing the badge in pass-and-play and marking exactly one player
   in vs-bots/online.
2. "Total" showed the banked prior-round total, not including the current
   hand. Arithmetically consistent, humanly confusing. Fixed with projected
   totals: `Round: 9 · Total: 17 (+9 hand = 26)`.
3. The duplicate card that busted you vanished from your hand, so the table
   showed a bust with no visible cause; only the log explained it. Fixed by
   keeping `bustCard` in player state and rendering it greyed with a BUST
   tag. Note the accounting detail: the bust card is not also pushed to the
   discard, and deck-rebuild counting includes it, so card conservation —
   the simulation invariant — still holds exactly.

None of these were rule bugs. All of them were "the state is right and the
rendering lies by omission." The fix pattern was the same each time: put the
missing fact into state (`bustCard`), derive the display from state
(projected total), and let the UI stay dumb.

## What worked and why

- **One engine, three modes.** Bots, pass-and-play, and (later) the online
  host all drive the same functions. A rule fix lands everywhere at once.
- **Pending decisions** made the nastiest rules — queued actions inside Flip
  Three — boring. Boring is the goal.
- **Simulation invariants** turned "did I implement the rules right?" from a
  code-review question into a falsifiable one.

## Performance notes

State clones are a few KB; a full simulated game is milliseconds. The 200-game
simulation suite runs inside a ~6 s `npm test`. There is no performance
problem in this layer and I did not invent one to solve.

## Lessons

1. If state must cross a boundary — network, storage, a test assertion — it
   must be data, not a call stack. Design the pause/resume as state from day
   one.
2. Deterministic randomness is a feature. Inject it; never mock it globally.
3. Correct-but-confusing is a bug. Play your own game before shipping it;
   the table will tell you things the test suite cannot.
