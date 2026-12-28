# ADR 0002 — Pure engine with pending decisions as explicit state

**Status:** Accepted (Phase 2, still in force)
**Context:** [Phase 2 — The engine](../phases/02-engine.md)

## Context

Flip 7's rules pause for human choices in the middle of other mechanics:
Freeze/Flip Three/Second Chance target selection can interrupt the opening
deal, a Flip Three mid-draw, or a queue of actions drawn inside a Flip
Three. The engine must pause, wait for a choice from a specific player,
validate it, and resume exactly where it left off.

The same engine must drive bots, pass-and-play, and later an online host
broadcasting state to guests. It must be deterministically testable,
including nested scenarios like "Flip Three draws a Freeze, then a duplicate
— the queued Freeze must not resolve."

## Decision

The engine is pure functions over plain serializable state
(`src/game/engine.ts`). Actions clone state, advance it through a small loop,
and return the new state. When a choice is needed, advancement stops and
state carries:

```ts
pending: { type, chooserId, validTargetIds } | null
```

plus all bookkeeping needed to resume (deal order/index, Flip Three context,
queued actions, turn-advance origin). `chooseTarget` validates against
`validTargetIds` and resumes the advance loop. Randomness is injected
(`rng` parameter, seeded RNG for tests, exact `deckOverride` for scenarios).

## Alternatives considered

- **Async/callback engine** (`await chooseTarget()` inside the dealing
  loop). Reads well; state lives on a call stack, so it cannot be serialized,
  broadcast, snapshot-tested, or resumed after reconnect. Online play would
  force a rewrite.
- **Generator-based engine.** A suspended generator is not data; same
  objections.
- **UI-driven rules** (engine emits events, UI orchestrates). Splits rule
  knowledge across layers; bots and online host would each re-implement
  orchestration and drift.

## Consequences

- Every intermediate state is a value: testable, broadcastable, renderable.
  The UI builds the target picker from `pending` with zero rule knowledge.
- Bots, humans, and online guests resolve decisions through the identical
  `chooseTarget` path; illegal choices are rejected in one place.
- Simulation testing (200 seeded bot-vs-bot games with per-step invariants)
  is possible because transitions are deterministic given a seed.
- `GameState` carries internal bookkeeping fields a reader must learn. That
  explicitness is the price; it is documented in
  [architecture](../architecture.md#state-model).
- State cloning per action costs microseconds at this size. Accepted without
  optimization.
