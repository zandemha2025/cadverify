---
name: verify-scalecad
description: Verify ScaleCAD quotes, sharing and RFQ releases on a disposable runner with Chromium, Next.js, FastAPI and PostgreSQL. Use before declaring user-facing behavior verified.
---

# Verify ScaleCAD

## Hosted verification

Prefer the GitHub-hosted **CI / Build Proof** workflow on an authorized branch. Check the run's head against the intended commit. Pull requests test GitHub's merge commit, so also record the tested SHA and tree from the signed browser evidence. Match the relevant journeys, named checks and frames to the change. A passing build alone tells you nothing about those actions. Keep failures with the run ID and report any path without proof.

Keep Docker Desktop, local product services and full builds off the operator's laptop unless the user requests a local run. Use a small unit test there to reproduce a logic error. Run the commands below on the disposable runner for integration proof. Never upload raw logs, real CAD, session data or secrets.

## Launch on a disposable runner

From the repository root on macOS or Linux use Node 22.18+ or 24, Python 3.12 with the backend production and test requirements, and PostgreSQL 16+ server tools on PATH. Install the frontend once with `npm ci --prefix frontend`, then `frontend/node_modules/.bin/playwright-core install --only-shell chromium`. Use the repo's backend environment or set `PYTHON` to its absolute Python executable. Run as an unprivileged user.

```sh
proof=$(mktemp -d /tmp/scalecad-evidence.XXXXXX)
scripts/enterprise/verify.sh "$proof"
```

The script makes a fresh socket-only database and private blob store, migrates to head and runs the API checks. It creates three synthetic links through real controllers with an injected test principal. It launches public routers and a temporary Next copy with no inherited service configuration. Each run owns separate ports, profile, data and output. Never point this at a deployed instance. Use `scripts/enterprise/verify.sh "$proof" api` on a fresh directory for just the API portion.

## Doctor

Before driving, the harness checks the children are alive, reads a fixture through the public API, requires quoting to be enabled and checks that Next renders the filename. Look for `Doctor passed`. If absent, inspect `migrate.log`, `api.log`, `api-server.log` and `next.log` in order. Inspect `base.txt` and the local diff. The SHA identifies the checkout base, not uncommitted contents. No customer session is loaded.

## Drive

Follow the [journey map](features/README.md). `scripts/enterprise/browser.mjs` uses real form labels, submits to the same-origin proxy and checks request fields and success feedback. `drive.py` checks the stored receipts. `fixture.tsx` mounts the buyer dialog only in the temporary app and intercepts its creation callback. It cannot establish full signed-in shell behavior. Add the missing surface before claiming broader coverage. Run the relevant Python and frontend tests for each affected route. For any RFQ permission change also use verify-rfq-release.

## Signed-in browser

Use a separate disposable local app with V4 enabled at build time (`NEXT_PUBLIC_UI_V4=1`), the API, worker, Redis, retained file storage and a freshly migrated PostgreSQL database. Install the test dependencies in `backend/.venv`. Set `APP_URL`, `API_URL` and `DATABASE_URL` to the matching loopback services. Use a plain PostgreSQL URL. This test creates its own synthetic pilot and records.

```sh
export E2E_ARTIFACT_DIR=$(mktemp -d /tmp/scalecad-signed.XXXXXX)
node scripts/enterprise/progress-browser.mjs
```

Inspect `progress.json` and the screenshots. Require a passing exit, all checks true and no unexpected console errors. This run checks both package screens, four-body pricing and the visibility of a stored pressure result. Discard the disposable database and file store when finished.

## Evidence

Retain the path, revision, changed files and run result. Inspect each screenshot, the WebM, `checks.json` and `stored.json` and confirm both rows are excluded. Check for wrapping, hidden controls, horizontal scrolling, keyboard focus and explicit consent at 320, 390, 640 and 1280 pixels. The 640 run doubles the root font, which does not enlarge fixed pixel sizes. Test actual browser zoom separately before an accessibility claim. A missing action, silent skip or unexplained error remains open. The temporary server logs can contain expired local test links. Never publish raw logs.

## Cleanup

Normal shutdown and test failures close the browser, stop the owned process groups and PostgreSQL and remove that run's temporary working directory. The evidence directory survives. Verify it with `ls -lh "$proof"`. If interrupted forcibly, identify this run's data directory and owner before stopping anything. Never stop by process name. Maintain the journey list with /maintain-verification-skill.
