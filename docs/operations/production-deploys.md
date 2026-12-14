# Deploy ScaleCAD on Render

A website release can leave the running API and worker in place. A database change needs a maintenance window and a tested recovery path. The three services change one at a time. A green test run gives no permission to deploy or handle customer files.

Use a reviewed checkout of the release commit and the production workspace. Confirm the service names, IDs and repository against the dashboard. The browser and CLI can use different workspaces. The [release tool](../../scripts/enterprise/release_render.py) matches the existing three Oregon services and requires manual deploys, one instance per service and the main branch. It stops on an unrecognized listing, missing maintenance evidence, an active deploy, multiple live records or a mismatched owner.

Set `SHA` to the approved full Git commit on `origin/main`. Use Git, Python 3.11 or later and an authenticated [Render CLI](https://render.com/docs/cli). Run commands from the repository root. Record the prior deployment IDs and full revisions. Keep credentials, screenshots of accounts and raw service output out of tickets and build artifacts.

## Website only

Use this path for a reviewed, compatible web change with public traffic open. Compare its API requests and response handling against the live backend. The tool checks Git ancestry for all three versions and rejects changes under `backend` since the live API, apart from tests. It cannot determine whether a changed client expects a newer response.

```sh
scripts/deploy_prod.sh --web-only "$SHA"
scripts/deploy_prod.sh --web-only --verify-only "$SHA"
```

The first command deploys the web service if needed. The second checks the live state without starting a deploy. Both require a matching web build header on `/login`, the original API build ID and version on `/health`, working PostgreSQL and Redis, and a worker heartbeat. The worker and API deployment revisions must match. Check the actual homepage and account journey using the [first-part checklist](../../.cursor/skills/verify-scalecad/features/first-part.md). Use generated files on disposable infrastructure.

## All three services

The following path covers the reviewed migration graph through `0076_release_monitor`. Rehearse a new graph before updating the tree pin. The prior API’s default startup fails on 0076. Starting the prior code directly could expose links that an incident hold blocks. Keep it isolated from users. **Prepare a compatible recovery build and verify a recent restore before starting.** See the [upgrade and rollback rehearsal](../enterprise/release-verification.md).

1. Arrange an exclusive deployment window. Pause scheduled releases and outside producers. Verify the app, API, worker, database and queue bindings from the operator console. Confirm [SSH](https://render.com/docs/ssh) access and host keys for both web services. The tool keeps the deep-health token on the API host.
2. Enable [maintenance mode](https://render.com/docs/maintenance-mode) on both `cadverify-web` and `cadverify-api`. Check alternate domains and private callers. Let open requests finish. The tool checks Render settings and requires public HTTP 503 on the site login and direct API health routes. Private clients can still connect.
3. Confirm there is no pending work. The [read-only probe](../../scripts/enterprise/release_quiescence.py) counts the worker queue before and after a PostgreSQL snapshot. It checks jobs, batches, their items, pending webhooks, uploads awaiting cleanup and unfinished deletions. The probe rejects filtered reads, stale timestamps and unknown states. Do not purge a queue to clear a hold.
4. Run the deploy command only when the maintenance and recovery plans are approved.

```sh
scripts/deploy_prod.sh "$SHA"
```

| Service | Required evidence before continuing |
| --- | --- |
| API | The [image startup](../../backend/Dockerfile) upgrades the database. The API and the database probe must agree on 0076 before a new worker starts. The prior API at 0065 has no schema field, so preflight uses the database observation. |
| Worker | Its Render deployment must match the target commit. The API must see a fresh heartbeat for that commit. Only the pinned old worker can lack build metadata before its replacement. |
| Web | A request inside the web instance must return HTTP 200 and the target commit in `X-ProofShape-Build`. A healthy prior web process cannot satisfy this check. |

The tool rechecks the baseline after each deploy. An occupied queue, stale process or missing observation stops the next action. A repeat at the same approved revision skips services already deployed. Before retrying, confirm the state of every service and the actual database head. A timeout can leave a [deploy](https://render.com/docs/deploys) in progress. Never rely on a single observation to exclude concurrent writes.

The command leaves maintenance mode enabled. Review the recorded revisions, the migration, internal health, work backlog and required approvals. Once the release owner authorizes traffic, restore API access and then website access. Check public and private health again before resuming other producers.

```sh
scripts/deploy_prod.sh --verify-only "$SHA"
```

## Verify file checks

With an authorized test account, read `GET /api/proxy/uploads/capabilities?purpose=part` on the website. Check `check_limits.web` and `check_limits.worker` for each file type. The worker limit reflects recent reports and can miss other workers. A null worker limit leaves large uncompressed files on hold. Archives still need a size check after unpacking.

Run `python3 -m pytest -q scripts/ci/tests/test_deploy_prod.py` and `python3 -m unittest discover -s scripts/enterprise -p test_release_render.py` to exercise the operator commands against a fake provider. The tests check the migration first, the worker heartbeat second and the web revision last.

## Recover or hold

If a check fails during a full release, keep both entry points closed. Save the last confirmed revisions and the failing step. Identify which migration and which workers actually ran. Use the tested recovery build for the retained schema or fix forward. Do not run the original 0065 API startup on a database that has reached 0076. A [service rollback](https://render.com/docs/rollbacks) cannot undo database writes. The tool never downgrades a database, selects a fallback or reopens traffic.

For a web-only failure, verify the previous web build is still compatible with the running API. Use its recorded deployment as the recovery target under the approved recovery procedure. Require a successful HTTP response and verify the returned web header.

## Operator checks

Use audited staff tools such as [set_plan.py](../../backend/scripts/set_plan.py) for authorized account changes. A Render one-off job needs an executable and arguments. Avoid shell operators in its start command unless the chosen executable is a shell. Test operational tasks on a disposable hosted runner first.

The live browser scripts can consume allowances, create records and make links. Run them only with separate authorization for those actions and dedicated, privately provisioned test accounts. Never reuse historical account defaults. Retire any exposed passwords and sessions. Keep receipts outside public artifacts. The default release and hosted tests need no production sign-in.
