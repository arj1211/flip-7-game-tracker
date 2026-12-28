# CI workflow proposals

These are ready-to-paste workflow files kept as `.yml.txt` so they can be
committed safely by anyone (including automation that cannot write
`.github/workflows/`). To enable them, copy each file into
`.github/workflows/` dropping the `.txt` suffix:

| Proposal | Destination | What it does |
| --- | --- | --- |
| `ci.yml.txt` | `.github/workflows/ci.yml` | New CI: on every pull request and push to `main`, runs lint, typecheck, unit/integration/play tests with coverage, production build, and Playwright e2e (Chromium install cached). |
| `deploy.yml.txt` | `.github/workflows/deploy.yml` | Replacement deploy workflow: same Pages deploy as today, but gated on lint + typecheck in addition to tests. |

## Recommended repo settings

After the CI workflow has run at least once on a pull request:

1. **Settings → Branches → Add branch protection rule** for `main`:
   - Require a pull request before merging.
   - Require status checks to pass before merging, and select both CI
     checks: **"Lint, typecheck, tests, coverage, build"** and
     **"Playwright e2e"**.
   - Require branches to be up to date before merging (optional; keeps
     PRs tested against latest `main`).
2. **Settings → Pages → Source: GitHub Actions** (already set).

With branch protection on, nothing merges to `main` — and therefore
nothing deploys — until lint, typecheck, all tests, coverage, build,
and e2e are green.
