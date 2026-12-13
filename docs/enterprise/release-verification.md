# S11 upgrade and rollback rehearsal

The [release drill](../../scripts/enterprise/release_drill.py) starts from commit `03a881b80e3bbc42b548b07c35846c3e5389cfd3`, the merge of PR 158. It uses two archived releases, two production builds of Next.js, private PostgreSQL and Redis services, and synthetic STL uploads. Its traffic decisions apply only to the rehearsal. The receipt always says `simulation` and `hold`.

## Migration order

Keep the prior worker running until PostgreSQL reports `0076_release_monitor` in `alembic_version.version_num`. The [batch worker](../../backend/src/jobs/batch_tasks.py) needs [tenant policies](../../backend/src/services/tenant_jobs.py) at 0071. The [scheduled release review](../../backend/src/jobs/release_tasks.py) also runs at startup and reads `usage_release_watch`, which [migration 0076](../../backend/alembic/versions/0076_release_monitor.py) creates. A successful upload at 0071 would miss this dependency. The drill keeps the expanded schema during rollback.

| Phase | Expected observation |
| --- | --- |
| Prior release | The prior web server, API and worker agree on the pinned revision at 0065. One upload persists one analysis. |
| Intermediate schema | The prior services stay healthy on 0071. The drill refuses to start the candidate worker and records `bridge.candidate_allowed` as false. |
| Expanded schema | On 0076 the prior services read the original result with the same analysis ID and CSV digest. A new upload also completes. |
| New worker, prior API | The candidate worker runs the scheduled review and handles a diagnostic upload from the prior API. The mixed revisions block admission. |
| Stale worker | Only the worker runs the prior revision. Both health checks return 200. The mismatch blocks admission. |
| Stopped worker | Both health checks return 503. One diagnostic upload stays queued. |
| Stale web server | Only the web server runs the prior revision. Both health checks return 200. The mismatch blocks admission. |
| Candidate | Web, API and worker revisions agree. The candidate serves the queued result once and drains the queue. |
| Rollback | The prior services retrieve the candidate result unchanged and process a new upload on the expanded schema. |

## What establishes identity

The prior web build receives `NEXT_PUBLIC_BUILD_SHA`. The candidate build receives only `RENDER_GIT_COMMIT` for its identity. At runtime the drill sets `PROOFSHAPE_BUILD_ID`, `RENDER_GIT_COMMIT`, `GITHUB_SHA` and `NEXT_PUBLIC_BUILD_SHA` to the prior commit on the candidate server. The `X-ProofShape-Build` header on `/login` must still identify the candidate. Each observation compares the served scripts byte for byte with the expected build. The receipt records the file count and a digest of paths and contents.

Each running worker answers a fresh job on the same ARQ queue as the STL analysis. The [probe](../../scripts/enterprise/release_identity.py) uses the imported worker's source location, reads the Git archive commit and hashes the Python sources. The collector checks the challenge and process ID. The receipt retains a challenge digest and the outcome of the process check. This diagnostic job exists only in the isolated worker.

The API provides its build ID through `/health`. The candidate API also reports `checks.postgres.schema_revision` on `/health/deep`. That value must match the database query. With the candidate worker running, `checks.worker.build_id` must identify the same commit as the queue probe. A legacy worker can remain healthy without a build ID.

## What proves the scheduled review ran

The drill creates one synthetic usage due for review before starting the candidate worker. ARQ runs its configured startup schedule. The drill retains the scheduled job's result for three minutes and checks that the database moved the next review into the future. It then sends the same review function directly through the private queue. The second call must leave the due time unchanged.

Expect `sweeps.startup.checked` to equal 1, `sweeps.direct.checked` to equal 0 and `sweeps.advanced_once` to equal true. Both calls must report zero failures and alerts. HTTP health alone cannot satisfy these checks. This exercise covers one due review without supplier invitations or external notifications.

## Run on an isolated CI runner

Use a full Git checkout with the pinned revision, a non-root user, the backend environment, Node 22, locked frontend dependencies, PostgreSQL 16 tools, Redis and `shasum`. Run from the repository root.

```sh
python=backend/.venv/bin/python
"$python" -m unittest discover -s scripts/enterprise -p 'test_release*.py'
"$python" -m unittest discover -s scripts/enterprise -p 'test_operations_drill.py'
proof=$(mktemp -d)
"$python" scripts/enterprise/release_drill.py --output "$proof"
"$python" scripts/enterprise/release_drill.py --output "$proof" --verify --expect "$(git rev-parse HEAD)"
```

Retain only `release-*.json` from that directory. Verification requires exactly one receipt. It replays each phase and compares both reported source trees, dependency locks and worker source digests with Git. Missing observations, reused challenges, revision mismatches and changed persisted results fail verification.

The receipt covers one service path on an isolated runner. It cannot establish provider deployment identity, signed image provenance, compatibility of every queue task, a safe database downgrade or 30 days of availability. The [external acceptance requirements](acceptance.md) remain open.
