# S11 upgrade and rollback rehearsal

The [release drill](../../scripts/enterprise/release_drill.py) uses archived source, two Next.js builds, private PostgreSQL and Redis services, and synthetic STL uploads. Its traffic decisions apply only to the rehearsal. The receipt always says `simulation` and `hold`.

The [baseline pins](../../scripts/enterprise/release_identity.py) set the starting versions for this simulation. The API and worker use `PRIOR` from the [supplier reply release](https://github.com/zandemha2025/cadverify/commit/4a9ef22f54f3896e19dbc58ef4d6eb426bfcfab7) in PR 164. The web service uses `PRIOR_WEB` from the [order history fix](https://github.com/zandemha2025/cadverify/commit/d2ba15496561051f390067171130d95a9e110e5b) in PR 168. This includes the earlier saved price and first visit changes. The drill starts on schema `0065_draft_editor`. Compare each running service with its pin before using the exercise to plan a real recovery. The [worker challenge](../../scripts/enterprise/release_identity.py) checks the running process and source archive separately from the API health response.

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

The prior, candidate and rollback web servers each connect to the matching private API. A request to `/api/proxy/batch/{id}/results/csv` without a session must return 401. With the synthetic session it must return 200 and match the API download byte for byte. The `proxy` observations retain only the status codes and CSV digest.

Each running worker answers a fresh job on the same ARQ queue as the STL analysis. The [probe](../../scripts/enterprise/release_identity.py) uses the imported worker's source location, reads the Git archive commit and hashes the Python sources. The collector checks the challenge and process ID. The receipt retains a challenge digest and the outcome of the process check. This diagnostic job exists only in the isolated worker.

The API provides its build ID through `/health`. The candidate API also reports `checks.postgres.schema_revision` on `/health/deep`. That value must match the database query. With the candidate worker running, `checks.worker.build_id` must identify the same commit as the queue probe. A legacy worker can remain healthy without a build ID.

## What proves the scheduled review ran

The drill creates one synthetic usage due for review before starting the candidate worker. ARQ runs its configured startup schedule. The drill retains the scheduled job's result for three minutes and checks that the database moved the next review into the future. It then sends the same review function directly through the private queue. The second call must leave the due time unchanged.

Expect `sweeps.startup.checked` to equal 1, `sweeps.direct.checked` to equal 0 and `sweeps.advanced_once` to equal true. Both calls must report zero failures and alerts. HTTP health alone cannot satisfy these checks. This exercise covers one due review without supplier invitations or external notifications.

## Run on an isolated CI runner

Use a full Git checkout with both pins, a non-root user, the backend environment, Node 22, locked frontend dependencies, PostgreSQL 16 tools, Redis and `shasum`. Run from the repository root.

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

Retain only `release-*.json` from that directory. Verification requires exactly one receipt. It checks each frontend tree and npm lock against `web_release`. It checks the Python lock and worker sources against `release`. Replay checks the recorded observations without rebuilding Next.js. Missing observations, reused challenges, revision mismatches and changed persisted results fail verification.

The receipt covers one service path on an isolated runner. It cannot establish provider deployment identity, signed image provenance, compatibility of every queue task, a safe database downgrade or 30 days of availability. The [external acceptance requirements](acceptance.md) remain open.
