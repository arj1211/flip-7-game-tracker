# Flip 7 Tracker

A score tracker for the [Flip 7](https://theop.games/products/flip-7) card
game. Add 2–12 players, punch in each round's points (one-tap **Bust**
buttons; blanks count as 0), and watch the leaderboard, running totals, and
points-to-win update live. First to the target (200 by default) wins — and
gets a spotlight, confetti, and fireworks.

## Features

- **Games**: create games with 2–12 players and a configurable target score;
  rematch with the same players, keep playing past the target, or start over
  with new players.
- **Leaderboard**: running totals, progress to the target, points-to-win,
  best round, bust count, and average per player.
- **Round history**: every round kept with running totals; rounds can be
  edited or deleted and every stat recomputes.
- **Players**: add, rename, or remove players mid-game.
- **Past games**: previous games are saved with an all-time wins tally.
- **Winner celebration**: sweeping golden spotlights, confetti, and
  fireworks, with a "More fireworks" replay button. Animations respect
  `prefers-reduced-motion`.
- **No backend**: everything is stored in the browser's `localStorage`, so
  the app deploys as a static site. Scores never leave the device; clearing
  site data deletes them.

## Run it

```sh
npm install
npm run dev      # local development server
npm test         # domain logic tests (Vitest)
npm run build    # type-check + production build into dist/
npm run preview  # preview the production build
```

## Deploy

The repo ships a GitHub Actions workflow (`.github/workflows/deploy.yml`)
that tests, builds, and deploys to GitHub Pages on every push to `main`.
Enable it once under **Settings → Pages → Source: GitHub Actions**. Vite is
configured with a relative base path, so the build also works from any
static host or sub-path.

## Architecture

```text
src/
  domain.ts        Pure game logic: model, validation, derived stats
  domain.test.ts   Vitest tests for the domain layer
  storage.ts       localStorage persistence (load/save, shape-guarded)
  App.tsx          UI: setup, leaderboard, round entry, history, past games
  Celebration.tsx  Canvas confetti + fireworks for the winner screen
  App.css          Layout and the winner-stage spotlights
  main.tsx         React entry point
```

### Data model

```text
Game    id, createdAt, targetScore, continued, players[], rounds[]
Player  id, name, colorIndex
Round   id, createdAt, scores: { [playerId]: points }
```

Only raw round scores are stored. Totals, rankings, points-to-win, best
round, busts, averages, the winner, and all-time wins are all **derived**
from those rows in `domain.ts`, never persisted — so editing or deleting a
round can never leave a cached total out of sync.

### Dataflow

```text
UI action → domain function (validates, returns a new Game)
          → React state → localStorage (whole app state as one JSON document)
          → derived standings/winner → render
```

Domain functions are pure and immutable: each takes a `Game` and returns a
new one (`addRound`, `updateRound`, `deleteRound`, `addPlayer`,
`removePlayer`, `renamePlayer`, `setTargetScore`, `setContinued`). Validation
limits (2–12 players, names up to 30 chars, target 10–10,000, round points
0–500) live in the domain layer, not the UI.

Because the domain layer is storage-agnostic, swapping `storage.ts` for an
API client (e.g. a small REST backend with the same operations) would not
change any game logic.

## Tech

React 19, TypeScript, Vite, Vitest. No runtime dependencies beyond React.
