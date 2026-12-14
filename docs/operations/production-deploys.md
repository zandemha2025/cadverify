# Production deploys (Render: web + api + worker)

Verified 2026-11-14. The three live services, all deployed from this repo on
Render, all with auto-deploy **off**:

| Service | Render id | Plan |
| --- | --- | --- |
| `cadverify-web` (scalecad.ai) | `srv-daiqvcrm8hqs73duucd0` | Starter 1 CPU / 2 GB |
| `cadverify-api` | `srv-daibaifqj5pc739cvas0` | Starter 1 CPU / 2 GB |
| `cadverify-worker` | `srv-dajgag0ae00c739s91h0` | Starter 2 CPU / 4 GB |

## Release one commit

Use this sequence when the new worker can run on the current schema. This
release keeps Alembic revision `0065`. The API image runs migrations before
it binds, so a worker that needs a newer schema requires a separate plan.

Keep auto-deploy off on all three services. Build the web app with
`NEXT_PUBLIC_UI_V4=1` and the full `RENDER_GIT_COMMIT`. From the repository
root, run `scripts/deploy_prod.sh <sha>` for a commit on `origin/main`.
Omitting the argument selects the tip of `origin/main`.

Save the three live deploy IDs and full commits the script prints before
it changes anything. Each service must have one live deploy and no pending
transition. A failure stops the script. Earlier changes remain in place.

1. The script rolls out the worker. It checks the live commit in Render
   before starting the API.
2. The script waits up to 60 minutes for the worker and API commits to match
   and for the API to serve the new build. `GET /health` must return HTTP 200,
   matching `build_id` and `version`, healthy PostgreSQL and Redis, and
   `async.worker` set to `ok`. The previous API lacks the size limits the new
   web app needs to start a file check.
3. The script rolls out the web app. It waits up to 10 minutes for
   `GET https://scalecad.ai/login` to return HTTP 200 with one
   `X-ProofShape-Build` header matching the full commit. It rechecks all three
   live commits and API health before reporting success.

## Verify file checks

Render identifies the worker commit. The API checks the shared queue's
health signal. To confirm processing limits, use an authorized test account
to read `GET /api/proxy/uploads/capabilities?purpose=part` on the website.
Check `check_limits.web` and `check_limits.worker` for each file type.
The worker limit reflects recent reports and can miss other workers.
A null worker limit leaves large, uncompressed files on hold.
Archives still need a size check after unpacking.

Run `python3 -m pytest -q scripts/ci/tests/test_deploy_prod.py` for the
offline ordering checks. These use fake Git, Render and HTTP responses.

## Roll back a partial release

Check the live deploys first. Restore only the services that changed, in
**web → API → worker** order. Use the saved deploy for each service in Render,
or run `render deploys create <service> --commit <old-sha> --wait --confirm`
with that service's saved commit. Verify the served web build before
reverting the API. Recheck API health and the live worker commit afterward.
Reload existing browser tabs so they use the restored app.

## Render one-off jobs run the start command with no shell

A Render **one-off job** executes its start command directly — not through a
shell. `cd backend && python …` or anything with `&&`, `;`, `>` silently
fails (observed 2026-11-13: a job "succeeded" doing nothing). Use
`python3 -c "…"` with everything inlined, or `python3 -m …` with the working
directory set on the service. Job logs are not reliably surfaced through the
Render logs API; test the command first against the same image locally.

## Operator access to production data

The worker's environment (read with the Render CLI: `render env-vars list`)
carries `DATABASE_URL` with the external hostname — both services point at
the same database. Staff operations that touch accounts go through the
audited scripts, never raw SQL: plan changes use
`backend/scripts/set_plan.py` (writes a `user.plan_changed` audit row, actor
"staff script"). Keep the connection string out of shells, logs and
terminals.

## E2E smoke accounts

Users 50/51 (plus the work-tier signup) are permanent smoke accounts on
production. The full live pass is
`scripts/e2e/live-production-capability-pass.mjs` — real browser, real UI
(signup/login/uploads/exports/share links), API used read-only for parity
assertions:

```
node scripts/e2e/live-production-capability-pass.mjs            # full pass
ONLY=login-pilot,share-link-lifecycle node …                    # one phase
EXPECT_TOLERANCES=1 node …                # after an OCP/PMI deploy: require
                                           # the Specs PMI block on NIST CTC-01
```

It writes `/tmp/scalecad_live_receipt.json` and screenshots under
`/tmp/live-pass-*`. Note the allowance behaviour while using it
(`docs/operations/free-checks.md`): the personal account's 3 lifetime checks
are spent by the first full run (afterwards its phase verifies the
out-of-checks paywall), and an abandoned in-flight check holds its slot for
`CHECK_LIFETIME` (1 hour) before releasing it.
