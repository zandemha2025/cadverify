# Verify two tenants sharing one worker

Run this [S07 check](trust.md#s07-isolate-the-cad-workload-and-external-processors) from the repository root with Bash, PostgreSQL 16 on the path and the backend test environment at `backend/.venv`. Use a clean checkout without a local `.env`. The tests create synthetic parts, users and organizations. They use a private Unix socket and local files. They replace the queue, link transfer and processor destinations with test doubles. No cloud account or paid service is needed.

## Run the check

The command prints the location of a private proof directory. It stops its own PostgreSQL server and removes its temporary database and object files on exit. Keep the revision, logs, test exit status and counts together.

```bash
(
set -eu
umask 077
proof=$(mktemp -d /tmp/sc-workload.XXXXXXXX)
work="$proof/lab"
mkdir "$work"
printf 'Proof directory %s\n' "$proof"
git rev-parse HEAD > "$proof/revision"
initdb -U study -A trust -E UTF8 --locale=C -D "$work/db" > "$proof/init.log"
pg_ctl -D "$work/db" -o "-k $work -h '' -c shared_buffers=32MB" -l "$proof/postgres.log" -w start
trap 'pg_ctl -D "$work/db" -m fast -w stop && rm -rf -- "$work"' EXIT
cd backend
run_workload_check() {
    env -i PATH="$PATH" HOME="$work" TMPDIR="$work" PYTHONPATH=. PYTHONDONTWRITEBYTECODE=1 \
        OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 DB_POOL=null \
        DATABASE_URL="postgresql+asyncpg://study@/postgres?host=$work" \
        OBJECT_STORE_BACKEND=local OBJECT_STORE_LOCAL_ROOT="$work/objects" \
        DIRECT_UPLOAD_LOCAL_ROOT="$work/incoming" SOURCE_ARTIFACT_BLOB_DIR="$work/sources" \
        RATE_LIMIT_DISABLED=1 .venv/bin/python "$@"
}
run_workload_check -m alembic upgrade head > "$proof/migrations.log" 2>&1
rc=0
run_workload_check -m pytest -p no:cacheprovider -q --tb=short \
    tests/test_workload_lifecycle_pg.py tests/test_tenant_workload_pg.py \
    tests/test_kept_part_jobs_pg.py tests/test_big_file_check_e2e.py \
    tests/test_r3_stored_check_org.py tests/test_stored_check_sizing.py \
    tests/test_compute_budget.py tests/test_compute_budget_api.py \
    tests/test_compute_budget_worker.py tests/test_single_flight_parse.py \
    tests/test_tenant_processors.py tests/test_validation_caps.py \
    tests/test_processor_policy_pg.py tests/test_workspace_entry.py \
    tests/test_catalog_allowance.py > "$proof/tests.log" 2>&1 || rc=$?
echo "$rc" > "$proof/tests.exit"
tail -20 "$proof/tests.log"
psql -X -h "$work" -U study -d postgres -At -c 'SELECT
    (SELECT count(*) FROM workload_leases), (SELECT count(*) FROM trial_checks),
    (SELECT count(*) FROM jobs), (SELECT count(*) FROM direct_uploads)' > "$proof/counts"
cat "$proof/counts"
test "$rc" = 0
test "$(cat "$proof/counts")" = '0|0|0|0'
)
```

A successful run exits zero with no skipped tests. The four counts after fixture cleanup should read `0|0|0|0` for leases, trial records, jobs and incoming uploads. The [lifecycle tests](../../backend/tests/test_workload_lifecycle_pg.py) also check the following outcomes before removing their rows.

| Exercise | Expected result |
| --- | --- |
| Give each tenant one slot and a 180 MiB allowance on a worker with two slots and 512 MiB | A waits at measurement. Its next part requeues once. B's oversized part stops at sizing with `CHECK_TOO_LARGE` and no allowance use. B finishes its next part while A is still occupied. |
| Cancel A, then deliver its queued job twice | One delivery completes and the other skips. Each tenant has one cost decision, one used file check and zero pending reservations. All four uploads have cleanup times. |
| Cancel immediately after lease creation, during direct download or gzip expansion, or as a linked file reports progress | The next job can take the released slot. Temporary files disappear even when the producing thread returns after cancellation. A successful link transfer still reaches analysis and pricing. |
| Stop between saving the analysis and starting pricing | The first completed file check consumes one allowance. The error reports this and retains the analysis ID. Repeating the same filename and bytes adds no check. Two simultaneous runs also consume exactly one. Interrupting the receipt transaction rolls back both the receipt and the allowance change. |
| Resume an old retry or refresh a heartbeat during cleanup | The active job stays running. The sweep ends only the stopped worker, even with a one-job limit and an older healthy job. |

The [cross-process test](../../backend/tests/test_tenant_workload_pg.py) starts a second interpreter. A cancelled caller's compute thread keeps its permit until the thread returns. The [processor check](../../backend/tests/test_tenant_processors.py) captures one permitted mock request and checks that synthetic filename and note markers are absent. Restricted requests produce no captured payload.

## Check an open tab

Run the [session journey](../../scripts/enterprise/session-browser.mjs) in the hosted workspace tests. Start with an unrestricted viewer. Keep Home open while the owner restricts the workspace in a separate session. Request a membership refresh in the viewer's tab. Verify that the same document now reports optional tools off. The [account test](../../backend/tests/test_processor_policy_pg.py) compares the refreshed policy with the one used on the next page load.

From the repository root, run `cd frontend && node --test src/components/v4/upload-access.test.ts src/lib/analytics.test.ts src/lib/diagnostics-policy.test.ts` in a subshell. Delay the allowance response and confirm the membership result alone can stop new events. A failed or incomplete membership read also turns off the tools until the next full page load. Saved privacy choices stay intact. The check covers a refresh in the current app. An idle tab has no notice of the change until it contacts the service. The test does not inspect a third party's delivery queue.

## Interpret a failure

`CHECK_TOO_LARGE` means the part cannot fit even on an idle worker. The job reports its estimated requirement and the lower of the worker and tenant ceilings. A busy worker instead returns eligible jobs to the queue. A stopped job's `error.charged` describes use of a file check. It says nothing about a payment transaction.

The study exercises cooperative cancellation and simulated heartbeat loss. It does not measure production throughput, real processor traffic, process isolation, peak resident memory or file deletion after an operating-system kill. The [capacity code](../../backend/src/services/tenant_workload.py) gives an unrenewed lease a two-minute lifetime.

## Recorded result

On macOS with Python 3.12.13 and PostgreSQL 16.13, the command at `ff1925b8` passed 158 tests with no skips and four zero counts. A separate comparison held the 15 lifecycle tests fixed and restored only the two worker modules, the workload and status services, and the allowance module from `b948d684`. Thirteen tests failed. The previously counted file and successful link transfer already passed. Running the same 15 tests with all five fixes restored passed every case.
