# Phase 1 — The tracker: derived state and local-first design

*Part 1 of a four-part build story. Next: [the engine](02-engine.md).*

## The problem

Flip 7 is a push-your-luck card game: draw number cards, bank before you draw
a duplicate and bust, first to 200 across rounds wins. Playing with real
cards, the annoying part is not the game — it is the bookkeeping. Five
players, a dozen rounds, running totals, who is winning, how far behind am I.
Paper works until someone fat-fingers an addition in round nine and nobody
notices until the "winner" is wrong.

So the first version was deliberately small: a score tracker. Add 2–12
players, punch in each round's points (one-tap Bust buttons, blanks count as
0), watch the leaderboard and points-to-win update live. Edit or delete a
round when someone misreads their hand. Past games saved, all-time wins
tallied, and a winner screen with spotlights, confetti, and fireworks —
because if you are building a toy, build the celebration properly.

It started life as a Muse Space (a hosted full-stack app with its own
database), then I recreated it as a standalone React + TypeScript + Vite app
in a public repo, deployed as a static site on GitHub Pages. That recreation
forced the first real design decision of the project.

## Design decision: store facts, derive everything else

The tracker stores exactly three things: players, rounds, and a points value
per player per round. Everything a user sees beyond that — totals, rankings,
points-to-win, best round, bust count, average, the winner, all-time wins —
is **computed from those rows on every render, never stored**.

```ts
interface Game {
  id: string
  createdAt: string
  targetScore: number
  continued: boolean        // table chose to play past the target
  players: Player[]
  rounds: Round[]           // each: points by player id; missing = 0 (bust)
}
```

Why this matters more than it looks:

- **Edits are free and always correct.** Fix round 4 and every total,
  standing, and the winner update consistently, because there is no cached
  aggregate to invalidate. The classic bug class of this kind of app —
  "the leaderboard disagrees with the history" — is structurally impossible.
- **The domain layer is pure functions.** `createGame`, `addRound`,
  `updateRound`, `totals`, `standings`, `winner` in `src/domain.ts` take a
  `Game` and return a new `Game` or a derived view. No React, no storage, no
  I/O. That made the logic trivially unit-testable and, later, made the
  playable game's engine design obvious: same pattern, bigger state machine.
- **Validation lives at the boundary.** Names trimmed and capped at 30
  chars, target score an integer in [10, 10 000], round points an integer in
  [0, 500], unknown player ids dropped from score maps. The UI can be sloppy;
  the domain cannot produce an invalid game.

The tradeoff is recomputation, and it is not a real tradeoff: a game is at
most 12 players × maybe 30 rounds. Deriving standings is microseconds. I
would make the same call at 100× the data and start caching only with a
profile in hand. See [ADR 0001](../adr/0001-derived-state.md).

## Design decision: localStorage, one JSON document, shape-guarded

The hosted original had a server database. The standalone version has no
backend at all, so persistence is `localStorage` under one key
(`flip-7-game-tracker:v1`), the whole app state as a single JSON document
(`src/storage.ts`, 53 lines).

Two details I cared about:

- **Shape-guarded load.** `localStorage` is user-writable and survives code
  changes, so parsing is defensive: if the stored value does not match the
  expected shape, the app starts clean instead of crashing on a stale schema.
  Corrupt state should cost you your saved games, not the whole app.
- **No sync, no accounts, no apology.** Clearing site data deletes your
  history. For a family score tracker that is the right trade: zero
  infrastructure, zero privacy surface, works offline, deploys as static
  files. The moment I wanted cross-device history I would need identity and
  a server — a different product with different costs.

## What failed

**The first push to GitHub, repeatedly.** Creating the repo and pushing the
snapshot returned 403s even after granting the GitHub App access and
re-authorizing from scratch. I misdiagnosed it as a read-only grant and
nearly settled for manual zip-and-push. The actual root cause: the snapshot
included `.github/workflows/deploy.yml`, and GitHub treats workflow files as
a separate permission from ordinary contents — the app lacked it, so any push
touching `.github/workflows/` failed with a generic 403 that said nothing
about workflows. Excluding that one file, the push succeeded immediately.

Lessons that stuck: a generic authorization error is not evidence about which
permission is missing; bisect the payload before re-checking the grant; and
verify write access with a trivial push before building a workflow on top of
it. The workflow file itself I added manually through the GitHub UI, and that
constraint shaped the repo ever since — proposed workflow sources live in
`docs/ci/` as `.yml.txt` files to be copied in by hand.

**Nothing else, honestly.** Phase 1 was small and the derived-state design
meant the fiddliest feature (editable history) was the easiest to get right.
The celebration screen took longer than the leaderboard. Worth it.

## What worked and why

- **Pure domain + derived views** — the whole tracker logic is testable
  without rendering anything, and the UI (`src/Tracker.tsx`) is a thin shell
  over it.
- **Static deploy** — GitHub Actions tests, builds, and deploys to Pages on
  push to `main`. No server to patch, no bill, no cold starts. Vite's
  relative base path means the build works from any static host or sub-path.
- **Boring storage** — one key, one JSON document, guarded parse. Boring is a
  compliment for persistence code.

## Performance notes

There is nothing to optimize and I did not pretend otherwise. Bundle size was
React + app code; rendering is a leaderboard. The interesting performance
story starts in Phase 4, when MQTT.js arrived.

## Lessons

1. Store facts; derive views. Every cached aggregate is a future
   inconsistency with a timestamp on it.
2. When an integration fails with a generic error, bisect what you are
   sending before re-litigating credentials.
3. A small, correct, finished thing beats a platform. Phase 1 shipped, got
   used at an actual table, and earned the right to grow into Phase 2.
