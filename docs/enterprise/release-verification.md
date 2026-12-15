# S11 upgrade and rollback rehearsal

The [release drill](../../scripts/enterprise/release_drill.py) runs on a disposable GitHub runner. Three archived builds process generated STL files. Two private PostgreSQL clusters and two Redis instances let the drill distinguish a fallback on the current data from a restore of an earlier checkpoint. Traffic decisions apply only to this simulation. Customer access stays on hold.

The [release pins](../../scripts/enterprise/release_identity.py) identify the prior API and worker (`PRIOR`), prior web build (`PRIOR_WEB`) and a separate compatible build (`RECOVERY`). Compare the running services with the prior pins before using this evidence to plan a rollout. The prior release starts on `0065_draft_editor`. The candidate and recovery build must have identical migration trees and dependency locks. The recovery build must be an ancestor of the candidate with different API and web application source trees. A different Git ID on the same application code fails.

## Migration order

Keep the prior worker running until PostgreSQL reports `0076_release_monitor` in `alembic_version.version_num`. The [batch worker](../../backend/src/jobs/batch_tasks.py) needs [tenant policies](../../backend/src/services/tenant_jobs.py) at 0071. The [scheduled release review](../../backend/src/jobs/release_tasks.py) also runs at startup and reads `usage_release_watch`, which [migration 0076](../../backend/alembic/versions/0076_release_monitor.py) creates. A successful upload at 0071 would miss this dependency. The drill keeps the expanded schema during rollback.

| Phase | Expected observation |
| --- | --- |
| Prior release | Each service matches its pin at 0065. One upload persists one analysis. The web proxy returns its CSV. |
| Intermediate schema | The prior services stay healthy on 0071. Traffic remains closed. The drill refuses to start the candidate worker and records `bridge.candidate_allowed` as false. |
| Expanded schema | On 0076 the prior services read the original result with the same analysis ID and CSV digest. A diagnostic upload also completes with traffic closed. |
| New worker, prior API | The candidate worker runs the scheduled review and handles a diagnostic upload from the prior API. The mixed revisions block admission. |
| Stale worker | The prior worker writes a heartbeat without a build ID. Both health checks return 200. The worker mismatch blocks admission. |
| Stopped worker | Both health checks return 503. One diagnostic upload stays queued. |
| Stale web server | Only the web server runs the prior revision. Both health checks return 200. The mismatch blocks admission. |
| Candidate | Web, API and worker revisions agree. The candidate processes the queued upload once. The web proxy returns its CSV. The queue drains. |
| Migration refusal | After the candidate stops, the queue stays empty. The prior migrator rejects 0076 and leaves the schema unchanged. |
| Isolated legacy restart | The old process reads the candidate result and can serve a CSV. It also serves a public link despite the new incident hold. Traffic stays closed. |
| Candidate restart | The same candidate starts on 0076, leaves the held link inaccessible and serves the other organization's link. The queue drains. |
| In-place fallback | Start the recovery build on 0076. Check the candidate CSV and a later write on the primary. Require a 404 for the held link and a 200 for the sibling. |
| Independent restore | Start the same recovery build on the second cluster and fresh queue. Check both earlier results, both links, the scheduled review and a new upload. |

## Match each saved result

All six uploads use the filename `box.stl`. Each contains different bytes. [The drill](../../scripts/enterprise/release_drill.py) hashes the submitted STL before reading a result. Require exactly one saved analysis of that file in the test organization. Match the item’s analysis ID and URL against that row. Check the CSV header and all eight fields of the single completed item, including the empty error field. The signed-in web proxy must return the same bytes for each export it reads.

[The offline checks](../../scripts/enterprise/test_release_drill.py) reject a filename alone, a substituted row, a mismatched file and a repeated CSV across different inputs. Reads of the same upload must keep the same digest after fallback and restore. PostgreSQL may reuse an integer ID in the second cluster.

## Check the backup boundary

Stop the intake and all writers before the [checkpoint](../../scripts/enterprise/release_checkpoint.py). Read the private queue before and after the database query. Both readings and the six durable work counts must be zero. Verify four original file hashes against the analysis records. The checkpoint includes a database marker, a dump and copies of the source and object stores. Compare paths and hashes again before and after restore. Count originals only under `objects/source-artifacts`, the store the running services use. Preserve other files in the backup.

Keep the first cluster open. The second must be empty and have a different PostgreSQL system identifier. Require the checkpoint marker and the expected database revision. Compare the primary and restored analyses by file hash, since each cluster can allocate the same next record ID. The later write must appear only on the primary. The new upload must appear only on the restored copy. Drain the restored service before reporting success.

Open all five parts on each service. The primary has the first four uploads and the later write. The restored service has those first four uploads and the new write. Check the file status through each API, decode each 3D preview and compare its dimensions with the submitted box. The four shared previews must match across services. When both services stop, hash every original in both stores and match each set to the parts that opened.

The fourth preview can reach the workspace limit while the previous three checks still count. For a 429 response with `org_at_capacity` and a `Retry-After` of 1 to 10 seconds, the drill waits that long and requests the same preview once more. A second refusal, a missing original or a damaged preview fails the drill.

The absence of the later write demonstrates the recovery point. A real restore still needs a plan to reconcile every later write and replay restrictions before reopening access.

## What the rollback proves

The [API image](../../backend/Dockerfile) at the prior commit runs `alembic upgrade head` before it starts uvicorn. The prior migration history ends at 0065. The drill runs the migration command against the expanded database after the candidate has written data. It requires exit code 255 and Alembic's diagnostic for the unknown revision `0076_release_monitor`. A connection failure or a successful exit fails the drill.

The exercise then starts uvicorn directly. The prior web process must start after the refusal and serve the original archived build. The receipt records the refusal and the unchanged schema in `rollback_startup`. It records the web start time in `observations.rollback.web_started_at`.

Treat the legacy process as a negative control. It can serve old data while ignoring current restrictions. Never use it as a recovery build. The drill [checks two synthetic public links](../../scripts/enterprise/release_shares.py) with no cookies or credentials. Both return 200 on 0065 and on the candidate before a hold. Place the first issuer on hold. The candidate must return 404 for its link and 200 for the second. The isolated old API returns 200 for both. Restarting the candidate must restore 404 and 200 while both original records retain the same digest. This covers only the two tested links.

A [separate migration check](../../scripts/enterprise/test_release_migrations.py) runs on disposable PostgreSQL. It upgrades an empty enterprise schema, downgrades to 0065 and upgrades again. It compares legacy account rows at every step. It then creates 15 isolated databases with populated records. A downgrade on each must stop with the intended refusal and leave the revision, row counts and content digests unchanged. This exercise gives no authority to downgrade a deployed database.

## Operator checks

The [Render procedure](../operations/production-deploys.md) checks ingress, deployment IDs, workload, database head and served revisions before advancing. Its [adapter tests](../../scripts/enterprise/test_release_render.py) use a fake provider. On the hosted rollback runner, the [workload test](../../scripts/enterprise/test_release_quiescence.py) uses PostgreSQL and Redis on private sockets. It must detect queued work, find all six durable work categories before and after the upgrade, then accept the cleared workload.

The tests cannot establish that maintenance mode, service bindings, SSH access or the recovery image work in a production workspace. Keep the release on hold until the owner verifies the actual infrastructure.

## What establishes identity

Each archived web build receives `RENDER_GIT_COMMIT`. The running process receives conflicting revision values in its environment. The `X-ProofShape-Build` header on `/login` must still match the archived web commit. Each observation compares the served scripts byte for byte with the expected build. The receipt records the file count and a digest of paths and contents.

The prior, candidate, rollback, fallback and restored web servers each connect to the matching private API. A request to `/api/proxy/batch/{id}/results/csv` without a session must return 401. With the synthetic session it must return 200 and match the API download byte for byte. The `proxy` observations retain only the status codes and CSV digest.

Each running worker answers a fresh job on the same ARQ queue as the STL analysis. The [probe](../../scripts/enterprise/release_identity.py) uses the imported worker's source location, reads the Git archive commit and hashes the Python sources. The collector checks the challenge and process ID. The receipt retains a challenge digest and the outcome of the process check. This diagnostic job exists only in the isolated worker.

The API provides its build ID through `/health`. The candidate and compatible APIs also report `checks.postgres.schema_revision` on `/health/deep`. That value must match the database query. With the matching worker running, `checks.worker.build_id` must identify the same commit as the queue probe. A legacy worker can remain healthy without a build ID.

## What proves the scheduled review ran

The drill creates one synthetic usage due for review before starting the candidate worker. ARQ runs its configured startup schedule. The drill retains the scheduled job's result for three minutes and checks that the database moved the next review into the future. It then sends the same review function directly through the private queue. The second call must leave the due time unchanged.

Expect `sweeps.startup.checked` to equal 1, `sweeps.direct.checked` to equal 0 and `sweeps.advanced_once` to equal true. Both calls must report zero failures and alerts. HTTP health alone cannot satisfy these checks. This exercise covers one due review without supplier invitations or external notifications.

## Run on an isolated CI runner

Use a full Git checkout with all pinned commits, a non-root user, the backend environment, Node 22, locked frontend dependencies, PostgreSQL 16 tools, Redis and `shasum`. Run from the repository root. The [hosted job](../../.github/workflows/ci.yml) captures and replays the raw evidence privately. Use these diagnostic commands only inside a disposable runner.

```sh
python=backend/.venv/bin/python
"$python" -m unittest discover -s scripts/enterprise -p 'test_release*.py'
"$python" -m unittest discover -s scripts/enterprise -p 'test_operations_drill.py'
# The hosted rollback job also runs the populated cases.
RELEASE_MIGRATIONS_INTEGRATION=1 "$python" -m unittest discover -s scripts/enterprise -p 'test_release_migrations.py' -v
proof=$(mktemp -d)
"$python" scripts/enterprise/release_drill.py --output "$proof"
"$python" scripts/enterprise/release_drill.py --output "$proof" --verify --expect "$(git rev-parse HEAD)"
```

Keep `release-*.json` on the runner. Verification requires exactly one receipt. It compares the frontend tree and npm lock with `web_release`, then checks the backend tree, migrations, Python lock and worker sources against Git. Replay checks the recorded observations without rebuilding Next.js. Missing results, reused challenges and mismatched revisions fail verification.

The [combined recovery command](../operations/enterprise-rehearsal.md#verify-tenant-recovery-and-incident-response-in-hosted-ci) exports only the v2 summary for S09 through S11. An earlier summary cannot pass. Confirm the workflow commit, tree, run and attempt before using the counts.

The receipt covers one service path on an isolated runner. It cannot establish provider deployment identity, signed image provenance, compatibility of every queue task, a safe database downgrade or 30 days of availability. The [external acceptance requirements](acceptance.md) remain open.
