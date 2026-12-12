# What ScaleCAD proved locally

December 11, 2026 · Branch `codex/enterprise-readiness` · Changes relative to `26d4cc64`

The study used disposable PostgreSQL, Chromium, a temporary Next.js app, FastAPI and synthetic data. Six contributors split the sector research, public STEP benchmark, supplier handling, pressure checks, weldment costing and independent review. The coding agents used the available host model. This work includes no external engineering certification, customer assessment or cross-vendor model panel.

## Run the checks again

Install the backend development requirements in `backend/.venv`, or supply its absolute Python executable via `PYTHON`. Use the [launch instructions](../../.cursor/skills/verify-scalecad/SKILL.md) for PostgreSQL tools, Node and Chromium. The formal check requires Java 11+, shasum and the pinned TLA+ tools. The first download needs a network connection. Run as an unprivileged user from the repository root.

```sh
scripts/enterprise/prove.sh
scripts/enterprise/verify.sh
python3 -m unittest discover -s scripts/enterprise -p 'test_*.py'
python3 scripts/enterprise/lab.py | diff -u docs/enterprise/scenario-results.json -
TZ=UTC npm test --prefix frontend
(cd frontend && node_modules/.bin/tsc --noEmit && NEXT_TELEMETRY_DISABLED=1 npm run build)
```

For the public-file replay, follow the [NIST check](nist.md) separately. Do not point tests at an existing company database. The browser harness creates and migrates its own cluster, listens on loopback, leaves evidence in a new directory and tears down its processes and working files. Never upload raw logs or recordings containing working links.

## Results and limits

| Question | Evidence from this run | What remains |
| --- | --- | --- |
| Could someone release an unfinished package? | The baseline accepted a draft with HTTP 200. The patched [PostgreSQL tests](../../backend/tests/test_rfq_release_pg.py) require 409 for the buyer and 404 on blocked public reads. They cover a changed tolerance, missing approval, scheduled and immediate changes, reapproval, download and revocation. | Simultaneous revocation after authorization, existing transfers and unrelated outbound paths need separate controls. |
| Would the tests catch a regression? | In an isolated source copy, removing the call to `require_release` in link creation caused the test to see 200 instead of 409. The intact path passed. The model also rejected its independent broken control. | Make the evidence current after any covered change. An old green proof alone cannot close a release. |
| Did the buyer consent? | The original dialog preselected the file in eight cases. After the change all eight cases started with CAD and internal cost off. The browser checked what the dialog submitted. | This component used a local callback. The complete signed-in application, assistive technology, full browser zoom and touch hardware remain unverified. |
| Did the supplier reply persist? | The actual public page submitted through the Next proxy to FastAPI. PostgreSQL contained five-axis milling for 420 and 1,000,000 units at a synthetic $12.75. Both rows had `stand_in=true`. An older link did not offer quoting. | Test principals created the fixtures. A link gives no proof of supplier identity. Buyer confirmation, access restrictions and historical calibration review remain open. |
| Did the layout survive stress? | Chromium recorded 12 views without horizontal overflow. The dialog used short and long multilingual examples at 320, 390, 640 and 1280 CSS pixels. At 640 the root font doubled. Public form and receipt ran at 390 and 1280. | Fixed pixel sizes do not necessarily respond to the root font. Run browser zoom and independent keyboard and screen-reader checks under U09. |
| Are the prices and pressure results credible? | Stored-part tests cover batch arithmetic, material omission, grade, offset bore, explicit units, rounding and cache separation. Separate mounted UI fixtures showed the ten-frame result and synthetic cylinder trial. | These checks test calculation behavior. No supplier-price or pressure-design qualification follows. |
| How broad were the checks? | 340 targeted backend tests passed. Two Linux-only peak memory tests skipped on macOS and both passed in a disposable Linux container. The 18 API checks in the browser harness overlap that suite. Nine offline study checks passed. The route-auth check covered 308 routes. | This was a selected backend suite. Hosted CI, load and recovery drills, real SSO, live connectors and production traffic were outside this run. |
| Does the worker recover? | All 45 parser tests passed using a 4,096 MB test budget. The first run passed 44. The Mac default of 1,434 MB serialized three 902 MB jobs, so the concurrency assertion failed. Five fresh NIST replays with the normal parser settings returned identical reports. | No product memory allowance changed. The deployment image and sustained production load remain untested. |
| Did the web app build? | 1,244 frontend tests passed in UTC, along with TypeScript, changed-source lint and the production build. The five share-copy tests also passed in New York and Tokyo after using local-date fixtures. | A production build ran locally. No enterprise changes were deployed. |

The [optional golden matrix](../../scripts/e2e/compare-rfq-key-golden-matrix.mjs) still expects an earlier archive contract. Its stale-package and internal-approval expectations must be replaced by explicit denial and redaction assertions before using it to sign off the patch. The [role and tenant matrix](../../scripts/e2e/role-tenant-boundary-matrix.mjs) now approves its test record before packaging. The full signed-in matrix has not been run here.

## The release rule

**At authorization time a supplier package must have been approved when built and still be eligible.** A draft cannot become releasable merely because a reviewer changes the source record later. Create a new package. An existing link does not bypass the review check.

The [formal skill](../../.cursor/skills/verify-rfq-release/SKILL.md) maps [Release.tla](../../scripts/enterprise/Release.tla) to product functions and [the view](../../scripts/enterprise/release-view.mjs) to the following statechart. TLC explored six states and twelve transitions. The drawing groups equivalent states and omits five steps that leave the visible state unchanged. The invariant and deadlock checks passed. With enforcement turned off, the shortest counterexample took one step from draft to creating a link.

```mermaid
stateDiagram-v2
  state "Legend" as legend {
    lg0: ready
    lg1: held
  }
  class lg0 teal
  class lg1 orange
  s0: Draft #183; rebuild required
  s1: Approved #183; no link
  s2: Review changed #183; export blocked
  s3: Approved #183; link available
  s4: Review changed #183; link blocked
  [*] --> s0
  [*] --> s1
  s1 --> s2: Review lapses
  s1 --> s3: Create link
  s2 --> s1: Review now current
  s3 --> s1: Revoke link
  s3 --> s4: Review lapses
  s4 --> s2: Revoke link
  s4 --> s3: Review now current
  class s0 orange
  class s1 teal
  class s2 orange
  class s3 teal
  class s4 orange
```

The model allows current eligibility to return in the abstract. In storage, an approval newer than the package requires rebuilding. The abstraction covers one package and the decision to authorize. It cannot prove row matching, SQL semantics, every route, identity, simultaneous requests, revocation during a transfer or protection after download.

## How the workflow stays in the repository

[AGENTS.md](../../AGENTS.md) starts work with a failing example, assigns a single data owner and routes changes to the two project verification skills. Both Cursor and Codex can read the same skill files. The [CI workflow](../../.github/workflows/ci.yml) runs the model, its negative control, offline tests and the disposable browser journey in the browser job. Branch protection, hosted execution and enforcement outside this repository have not been configured or verified.

The [PStack source](https://github.com/cursor/plugins/tree/c6a1d764ee9eb0308ee099e17c04e566c76128b9/pstack) was pinned at version 0.15.51. All 60 existing agent skill folders matched. The complete Cursor bundle was installed locally, alongside the missing control-ui and deslop companion skills for Codex. The local break-ui skill supplied the stress cases. The statechart and ketchup-video workflows produced the chart and six-scene video. Model settings were left alone. File comparisons verify installation on disk. Cursor's graphical plugin loader was not tested.

| PStack principle | Concrete decision |
| --- | --- |
| Foundational Thinking | Give each request an explicit process, quantity and source. Keep a design distinct from where it is used. |
| Fix Root Causes | Trace the macOS timeout through actual worker CPU accounting. Keep native meshing options unchanged. |
| Test Behavior, Not Implementation | Inspect persisted supplier rows and denied downloads instead of relying on a success banner. |
| Sequence Work into Verifiable Units | Separate local corrections, demonstration, private replay and production acceptance. |
| Build the Lever | Make the browser, scenario and model checks repeatable in CI. |
| Prove It Works | Run the broken model and deliberately disable the actual API guard in an isolated copy. Require both controls to fail for the expected reason. |
