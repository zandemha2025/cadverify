# S11 upgrade and rollback rehearsal

The [release drill](../../scripts/enterprise/release_drill.py) starts from commit `03a881b80e3bbc42b548b07c35846c3e5389cfd3`, the merge of PR 158. It uses two archived releases, two production builds of Next.js, private PostgreSQL and Redis services, and synthetic STL uploads. Its traffic decisions apply only to the rehearsal. The receipt always says `simulation` and `hold`.

## Migration order

The candidate [batch worker](../../backend/src/jobs/batch_tasks.py) checks the submitting organization through [tenant policies](../../backend/src/services/tenant_jobs.py). Schema 0065 lacks that table. The drill starts the candidate worker only after applying migrations through 0071. It leaves the expanded schema in place during rollback.

| Phase | Expected observation |
| --- | --- |
| Prior release | The prior web server, API and worker agree on the pinned revision at 0065. One upload persists one analysis. |
| Intermediate schema | The prior API submits a diagnostic job to the candidate worker on 0071. The job finishes but the mixed revisions block admission. The prior worker then rejoins the prior API before the remaining migrations. |
| Expanded schema | The prior services read the original result with the same analysis ID and CSV digest. A new upload also completes. |
| Stale worker | Only the worker runs the prior revision. Both health checks return 200. The mismatch blocks admission. |
| Stopped worker | Both health checks return 503. One diagnostic upload stays queued. |
| Stale web server | Only the web server runs the prior revision. Both health checks return 200. The mismatch blocks admission. |
| Candidate | Web, API and worker revisions agree. The candidate serves the queued result once and drains the queue. |
| Rollback | The prior services retrieve the candidate result unchanged and process a new upload on the expanded schema. |

## What establishes identity

Each web build receives its commit through `NEXT_PUBLIC_BUILD_SHA` at build time. The server starts without runtime release variables. Each observation reads the `X-ProofShape-Build` header on `/login` and compares the returned JavaScript files byte for byte with the corresponding build. The receipt records the file count and a digest of paths and contents. The API provides its build ID through `/health`.

Each running worker answers a fresh job on the same ARQ queue as the STL analysis. The [probe](../../scripts/enterprise/release_identity.py) uses the imported worker's source location, reads the Git archive commit and hashes the Python sources. The collector checks the challenge and process ID. The receipt retains a challenge digest and the outcome of the process check. This diagnostic job exists only in the isolated worker. The rehearsal disables unrelated scheduled jobs.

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
