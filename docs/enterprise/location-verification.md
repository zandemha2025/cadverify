# Review key changes for stored originals

Open **Decisions → Controls → Encrypted files** as a customer administrator. The current upload key can be available while an older file needs a missing key. Check the counts above the receipts. They cover every page and include expired or held copies until disposal. The readiness check reads configuration and metadata. A verified download checks the actual bytes.

| Receipt | What to do |
| --- | --- |
| Current key | Use **Verify and download** to compare the stored content with its SHA-256 digest. |
| Earlier key | The legal owner can review the digest and select **Move to the current key** for one eligible file. Other administrators retain their existing read access. |
| Key unavailable | Ask the deployment owner to restore the correct historical key. The file stays in place. A new upload key cannot recover it. |
| Other region | Reconcile the approved location and the actual deployment. Changing the requested region leaves the original where it was. |

The [vault](../../backend/src/services/tenant_vault.py) verifies the original, encrypts it with a fresh nonce and checks that it can read the same bytes back. The database records the replacement and one `vault.reencrypted` event together. The receipt ID, digest, original policy version, region and creation time stay fixed. An interrupted transaction leaves the earlier copy readable with its old key. If the response is lost, refresh the receipt before retrying.

A newly applied legal hold stops replacement even if the review was already open. Expiry, an incident pause, an unresolved processing destination or a change to the selected key can also stop it. Recheck the policy and the receipt. The interface never supplies a key or chooses a provider.

## Reproduce the owner workflow

Use a local checkout with the backend test environment in `backend/.venv`, locked frontend dependencies, Chromium for Playwright, Node, PostgreSQL 16 and Redis already installed. Run the following from the repository root. The [lab](../../scripts/enterprise/workspace_lab.py) builds the tracked commit, starts private loopback services and removes its working directory on exit. The [fixture](../../scripts/enterprise/location_lab.py) uses synthetic accounts and disposable keys. Keep the output private.

```sh
proof=$(mktemp -d /tmp/sc-location-browser.XXXXXXXX)
revision=$(git rev-parse HEAD)
backend/.venv/bin/python scripts/enterprise/workspace_lab.py "$proof" --only location controls
backend/.venv/bin/python scripts/enterprise/workspace_lab.py "$proof" --only location controls --verify --expect "$revision"
```

Inspect `location/review-320.png`, `location/held.png` and `location/renewed.png`. The [owner journey](../../scripts/enterprise/location-browser.mjs) opens a review, receives a hold in the meantime, observes a 409 on submission, and confirms the original remains readable. Only after the synthetic owner releases the test hold does the renewal return 200. One earlier-key file becomes current. The other file still lacks its key. The narrow-screen test also refuses a file one byte above 4 MiB before submission.

## Check database recovery and location changes

Use Bash from a clean checkout without a local `.env`. This creates a private temporary cluster with a Unix socket, stops it on exit and leaves its synthetic data and logs in the printed local directory.

```bash
(
set -eu
umask 077
lab=$(mktemp -d /tmp/sc-location.XXXXXXXX)
printf 'Local test directory %s\n' "$lab"
git rev-parse HEAD > "$lab/revision"
initdb -U study -A trust -E UTF8 --locale=C -D "$lab/db" > "$lab/init.log"
pg_ctl -D "$lab/db" -o "-k $lab -h '' -c shared_buffers=32MB" -l "$lab/postgres.log" -w start
trap 'pg_ctl -D "$lab/db" -m fast -w stop' EXIT
cd backend
run_location_check() {
    env -i PATH="$PATH" HOME="$lab" TMPDIR="$lab" PYTHONPATH=. PYTHONDONTWRITEBYTECODE=1 \
        DATABASE_URL="postgresql+asyncpg://study@/postgres?host=$lab" DB_POOL=null \
        OBJECT_STORE_BACKEND=local OBJECT_STORE_LOCAL_ROOT="$lab/objects" \
        DIRECT_UPLOAD_LOCAL_ROOT="$lab/incoming" SOURCE_ARTIFACT_BLOB_DIR="$lab/sources" \
        RATE_LIMIT_DISABLED=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 \
        .venv/bin/python "$@"
}
run_location_check -m alembic upgrade head > "$lab/migrations.log" 2>&1
rc=0
run_location_check -m pytest -q --tb=short -p no:cacheprovider \
    tests/test_tenant_location_pg.py tests/test_tenant_controls_pg.py \
    tests/test_tenant_audit_pg.py tests/test_retention_deletion_pg.py > "$lab/tests.log" 2>&1 || rc=$?
echo "$rc" > "$lab/tests.exit"
tail -15 "$lab/tests.log"
psql -X -h "$lab" -U study -d postgres -At -c 'SELECT
    (SELECT count(*) FROM tenant_controlled_objects), (SELECT count(*) FROM tenant_policies),
    (SELECT count(*) FROM tenant_control_events)' > "$lab/counts"
cat "$lab/counts"
test "$rc" = 0
test "$(cat "$lab/counts")" = '0|0|0'
)
```

The [service tests](../../backend/tests/test_tenant_location_pg.py) change a requested location from `fixture-east` to `fixture-west`. The server refuses the next upload without reading the body. Restoring the original region restores read access. Other cases remove the old key after successful renewal, replace a key between review and submission, interrupt the audit transaction and put the only earlier-key file on page two.

## Recorded result

At `ed19036c` the owner journey passed 28 browser assertions and the existing controls journey passed 36. The service command passed 62 tests on PostgreSQL 16.13, including 15 location cases. Fixture cleanup left zero controlled objects, tenant policies and tenant audit events in that database.

Two temporary copies of the code introduced one defect each. Counting key versions instead of files returned 1 where the first page contained 25 current files. A renewal that returned the old receipt without replacing anything left the file on its earlier key. Both tests failed on their respective copies and passed on the original commit.

## Limits

This is the controlled vault for originals up to 4 MiB. It does not move ordinary uploads, analysis results, backups or replicas. A count of zero earlier keys is insufficient grounds for retiring a key. Backup and restore copies may still need it. The [S01 and S04 checks](trust.md) still need provider evidence for every location and processor, transport and storage encryption, backup keys, restoration and customer agreement. The local keyring establishes no customer-managed key or deletion guarantee.
