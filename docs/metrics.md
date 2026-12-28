# Flip 7 — raw metrics (gathered 2026-12-28, v2.1.1)

Methods noted per section. Local tree: `~/workspace/projects/flip-7-game-tracker`.

## 1. Lines of code (`wc -l`)

| File | LOC |
|---|---:|
| src/game/engine.ts | 587 |
| src/game/mqttTransport.ts | 574 |
| src/Tracker.tsx | 624 |
| src/App.css | 557 |
| src/game/Online.tsx | 334 |
| src/game/GameTable.tsx | 330 |
| src/game/protocol.ts | 318 |
| src/domain.ts | 241 |
| src/game/game.css | 242 |
| src/App.tsx | 246 |
| src/Celebration.tsx | 209 |
| src/game/bots.ts | 112 |
| src/game/localSession.ts | 111 |
| src/game/LocalGame.tsx | 56 |
| src/storage.ts | 53 |
| src/index.css | 47 |
| src/main.tsx | 10 |
| **App source subtotal (src, non-test)** | **4,651** |
| src/game/mqttTransport.test.ts | 322 |
| src/game/engine.test.ts | 309 |
| src/game/simulation.test.ts | 236 |
| src/App.test.tsx | 229 |
| src/game/protocol.test.ts | 224 |
| src/domain.test.ts | 134 |
| tests/e2e/play.spec.ts | 44 |
| tests/setup.ts | 7 |
| **Test subtotal** | **1,505** |
| scripts/mqtt-smoke.mjs | 65 |
| README.md | 187 |
| docs/ci/* (proposed workflow docs) | 139 |
| **Grand total (src+tests+scripts)** | **6,221** |

Layer rollup (non-test): engine+bots 699; sessions/protocol 429; transport 574; tracker domain+storage 294; UI (tsx+css) 2,655.

## 2. Production bundle (`npm run build`, Vite 8, 31 modules, built in ~0.32s)

| Asset | Raw | Gzip (Vite) | Gzip (local `gzip -c`) |
|---|---:|---:|---:|
| dist/assets/index-*.js | 608,364 B (608.36 kB) | 183.91 kB | 181,995 B |
| dist/assets/index-*.css | 9,918 B | 2.98 kB | 3,021 B |
| dist/index.html | 0.64 kB | 0.39 kB | — |

Single JS chunk (no code-splitting); Vite warns >500 kB.
Chunk composition estimate: `node_modules/mqtt/dist/mqtt.min.js` alone is 340 kB minified
(mqtt.esm.js 344 kB) → MQTT.js ≈ 55% of the chunk. React+ReactDOM ≈ 140 kB minified (≈23%).
App code + remainder ≈ 125 kB (≈20%). Estimate method: standalone minified dist sizes vs total;
not a bundle-analyzer attribution.

## 3. Tests (`npm run test:coverage`, Vitest v8; duration 7.72s)

74 tests, 6 files, all passing:

| File | Tests |
|---|---:|
| engine.test.ts | 25 |
| domain.test.ts | 14 |
| protocol.test.ts | 10 |
| mqttTransport.test.ts | 9 |
| simulation.test.ts | 8 (incl. 200 seeded bot-vs-bot games: 50 each at 2/4/8/12 players) |
| App.test.tsx | 8 |

E2E: 5 Playwright specs (tests/e2e/play.spec.ts) — mode select, vs bots, local multiplayer,
tracker setup, online screen + room deep link.

Coverage (statements / branch / functions / lines):

| Scope | Stmts | Branch | Funcs | Lines |
|---|---:|---:|---:|---:|
| **All files** | **90.22%** | **79.79%** | **94.79%** | **93.81%** |
| domain.ts | 89.77 | 81.13 | 87.50 | 89.87 |
| bots.ts | 94.44 | 90.00 | 100 | 95.91 |
| engine.ts | 92.65 | 84.35 | 97.56 | 95.20 |
| localSession.ts | 86.48 | 77.77 | 100 | 90.00 |
| mqttTransport.ts | 85.77 | 71.81 | 94.44 | 92.12 |
| protocol.ts | 92.12 | 77.77 | 93.54 | 96.52 |

Note: coverage config only instruments domain.ts + src/game/* logic files (UI tsx excluded).
CI job durations: not measured here (Actions runs observed during PRs #2–#4 completed in
roughly 1–2 min per job; verify from Actions UI before publishing exact numbers).

## 4. Protocol message sizes (JSON bytes)

Method: Node script constructing representative mid-game `PublicGameState` objects matching
engine.ts types (round 4, players with 2–4 number cards, occasional modifier, 20-card discard,
log capped at 120 entries in engine), wrapped in the transport envelope
`{v:1, from, kind:'msg', body}` (approximated; envelope overhead ~40 B).

Full-state broadcast (`{type:'state'}`):

| Players | Log 30 entries | Log 120 entries (cap) |
|---:|---:|---:|
| 2 | 1,828 B | 3,289 B |
| 6 | 2,657 B | 4,118 B |
| 12 | 3,910 B | 5,371 B |

Small messages: join ≈77 B; welcome ≈100 B; intent hit/stay ≈79 B; intent target ≈98 B;
lobby 2p ≈214 B, 12p ≈830 B.
Takeaway: worst-case broadcast ~5.4 kB; typical 2–6 player mid-game ~2–4 kB; intents <100 B.
Log is the single biggest component at cap (~1.5 kB) — trimming log from broadcasts is an
easy future optimization.

## 5. MQTT broker smoke (`node scripts/mqtt-smoke.mjs`, from this VM via egress proxy, 2026-12-28)

Two clients, publish/subscribe round-trip (includes connect+subscribe):

| Broker | Result | Round-trip |
|---|---|---:|
| wss://iot.coreflux.cloud:443/mqtt | OK | 1,804 ms |
| wss://public.cloud.shiftr.io:443/mqtt | OK | 2,208 ms |
| wss://broker.emqx.io:8084/mqtt | OK | 1,546 ms |
| wss://broker.hivemq.com:8884/mqtt | FAIL | connack timeout after 6,002 ms (VM proxy blocks 8884) |

Caveat: VM egress proxy inflates latency; in-browser cross-network join completed "in a few
seconds" in live test (host phone network ↔ cloud browser, 2026-12-28 ~13:26 ET).

## 6. Git history (GitHub API list_commits, arj1211/flip-7-game-tracker)

- 15 commits on main, 2026-12-27T16:11Z (empty initial) → 2026-12-28T18:23Z (PR #4 merge).
  Tracker pushed 2026-12-28T07:02Z; playable modes merged 17:15Z; MQTT relay 18:11Z; 443 brokers 18:23Z.
- 4 PRs merged: #1 playable modes (v2.0.0), #2 play-test fixes + TURN (v2.0.1),
  #3 MQTT relay (v2.1.0), #4 port-443 brokers (v2.1.1).
- 2 workflow commits by repo owner (ci.yml, deploy.yml update) + initial deploy workflow.
- Versions shipped: 1.x tracker → 2.0.0 → 2.0.1 → 2.1.0 → 2.1.1, all within ~36 hours of repo creation.

## 7. Dependencies (package.json / package-lock.json)

- Runtime: 3 — react, react-dom, mqtt.
- Dev: 13 — vite, typescript, vitest, @vitest/coverage-v8, @playwright/test,
  @testing-library/react, jsdom, oxlint, @vitejs/plugin-react, @types/* (3), https-proxy-agent.
- Transitive packages in lockfile: 215 `node_modules/` entries.
- node_modules on disk: 225 MB (mostly Playwright/tooling; not shipped).
