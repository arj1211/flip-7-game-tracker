# ADR 0001 — Store facts, derive views

**Status:** Accepted (Phase 1, still in force)
**Context:** [Phase 1 — The tracker](../phases/01-tracker.md)

## Context

The score tracker stores games made of players and rounds, each round holding
a points value per player. Users can edit or delete any past round. The UI
needs totals, rankings, points-to-win, best round, bust counts, averages,
the winner, and all-time wins across saved games.

The obvious implementation caches aggregates — a running total per player,
updated on each round entry. Every edit path then has to keep the cache
consistent: edit a round, delete a round, add/remove a player mid-game,
change the target score. Each is a chance for the leaderboard to disagree
with the history, which for a score tracker is the one unforgivable bug:
the app exists to be trusted about numbers.

## Decision

Store only facts: players, rounds, per-round points, target score, and a
`continued` flag. Derive everything else — totals, standings, winner,
per-player stats, all-time wins — as pure functions over those rows, computed
on demand (`src/domain.ts`: `totals`, `standings`, `winner`). Validation
happens at the domain boundary on every mutation (name length, integer
ranges, unknown player ids dropped), so stored state is always well-formed.

Persistence is one JSON document in `localStorage`, shape-guarded on load:
malformed or stale-schema data starts clean instead of crashing.

## Alternatives considered

- **Cached aggregates with invalidation.** Faster in theory; in practice a
  second source of truth and a bug farm across every edit path. The data is
  at most 12 players × dozens of rounds — derivation is microseconds.
- **Event sourcing.** The round list already is the event log; formalizing
  it further buys nothing at this scale.
- **Server database (the original hosted version).** Enables cross-device
  history, costs identity, hosting, and a privacy surface. Wrong trade for a
  family score tracker; the standalone recreation deliberately dropped it.

## Consequences

- Editing/deleting history is always consistent; there is no cache to go
  stale. Whole bug class eliminated structurally.
- Domain logic is pure and unit-testable without React or storage.
- Recomputation cost is negligible and bounded; if data ever grew 100×,
  memoization could be added behind the same function signatures.
- No cross-device sync, no accounts. Clearing site data deletes history.
  Accepted and documented in the README.
- The pattern set the template for the playable game: pure state transitions,
  derived display (e.g. projected totals), dumb UI.
