# Reconcile a customer audit export

In **Decisions → Controls → Audit**, a customer administrator can check how many events are queued, waiting for confirmation or acknowledged. These three numbers should add up to the total recorded. The [audit screen](../../frontend/src/components/v4/decisions/control-audit.tsx) uses the active organization. Staff, viewers, ordinary members and API keys cannot retrieve the customer export.

## Recover a delivery

1. Choose **Prepare export**. Each batch contains up to 500 events. If the response disappears, choose **Check for pending delivery**, then **Recover pending export**. A second current customer administrator can recover the same batch. If the policy changed, refresh Controls first.
2. Open **Review actions in this delivery**. Compare the actions and event IDs to your independent record. Paste one ID into **Find event ID** to see the result, reason, revision when known, policy version, UTC time, actor and resource references, correlation ID, event digest and delivery status. This searches beyond the 100 recent entries.
3. Download JSON or CSV. Optionally retrieve an unchanged copy from the destination and choose **Compare returned file**. The browser compares every byte. For CSV it fetches another copy from the server. The selected file stays local. A mismatch clears consent and blocks confirmation in that form. Saving a spreadsheet again may change its bytes.
4. Check receipt at the destination before confirming. **Delivery history** shows the two administrator references and the acknowledgment time. **Reopen delivery** retrieves a prior batch without starting another delivery. An older receipt may lack an administrator reference. A download authorization establishes permission, and an acknowledgment records a person's statement. Neither establishes independent retention.

## What the local exercise proved

The [signed browser exercise](../../scripts/enterprise/audit-browser.mjs) recorded three profile changes, two holds, two releases, two retention changes and one denied read during an incident. Each hold and its release had the same resource reference. All ten IDs were distinct. The browser dropped the response after the server committed the delivery. Two recovered JSON files were identical. CSV listed the same ordered IDs. A one-byte change invalidated earlier consent. A different administrator acknowledged once. A viewer and an administrator in another organization could not inspect the batch.

In the local run through `e7144ccb`, the first download completed 613 ms after the interruption and the second after 1,155 ms. The second interval includes opening the other administrator's session. Both were within the five-minute [S06 exercise target](trust.md#s06-preserve-an-audit-record-without-collecting-more-cad). This measures one local exercise. No customer monitor, remote network or off-site archive participated.

The [PostgreSQL checks](../../backend/tests/test_tenant_audit_pg.py) used another ten-action sequence including usage creation, permission grant, source access, revocation and a revision change. They verified the following behavior.

- A retry of the creation command produced one event. The exported revisions were 1 and 2. Altered event IDs, a different tenant reference, a changed requester, duplicate assignments and a substituted ID with the same event count blocked reconciliation.
- The original implementation exceeded the database driver's 32,767 argument limit. With 33,000 prior events in 66 acknowledged deliveries, the [outbox](../../backend/src/services/tenant_audit.py) now returned exactly the remaining event. A separate 500-event pending page stayed fixed as two further events waited.
- A demoted administrator could no longer acknowledge. Two concurrent confirmations created one receipt. A failed receipt write left the original batch pending. The [controls tests](../../backend/tests/test_tenant_controls_pg.py) separately verified rollback of a usage change when the audit insert failed.
- [Transactional event projection](../../backend/src/services/audit_service.py) preserves available usage, quality and planning revisions and includes import and evidence actions. Event rows exclude free-text details, raw command references, link identifiers and file contents. The delivery ID is the export command ID. Use a random identifier without business details. The journal stores delivery receipts separately so that receiving a batch does not queue another batch.
- The JSON batch digest is SHA-256 of the compact UTF-8 JSON object containing only the ordered `events` array with recursively sorted keys. Each event digest excludes its own digest field. The CSV response includes the batch digest in `X-Audit-Digest` and the exact file hash in `X-Audit-File-SHA256`. The shared [CSV guard](../../backend/src/services/csv_safe.py) neutralizes formula prefixes after line breaks.

## Repeat the checks

Use the [signed local setup](../../.cursor/skills/verify-scalecad/SKILL.md#signed-in-browser) with full Chromium for native zoom. Run the service suite against a separate empty, migrated synthetic PostgreSQL database. In the first command use the asyncpg URL for that database. In the second use the plain PostgreSQL URL of the local application. Set `PYTHON` to the absolute backend interpreter path.

```sh
(
  cd backend
  DATABASE_URL="$TEST_DATABASE_URL" RATE_LIMIT_DISABLED=1 DB_POOL=null \
    SOURCE_ARTIFACT_BLOB_DIR="$(mktemp -d)" "$PYTHON" -m pytest -q \
    tests/test_tenant_audit_pg.py tests/test_tenant_controls_pg.py \
    tests/test_restricted_continuity_pg.py tests/test_audit.py tests/test_audit_csv_spreadsheet_safe.py \
    tests/test_sentry_leak.py tests/test_usages_pg.py tests/test_quality*.py \
    tests/test_import_assurance_pg.py tests/test_planning_api_pg.py
)
out=$(mktemp -d)
E2E_ARTIFACT_DIR="$out" node scripts/enterprise/audit-browser.mjs
cat "$out/results.json" "$out/replay.json"
```

The service suite passed 105 checks. In a disposable copy, removing receipt verification, ID matching, duplicate detection, the policy version check, acknowledgment journaling and CSV protection caused eight of eleven audit tests to fail. The signed browser passed 36 checks, including a 320-pixel right-to-left layout and native 200% desktop zoom. Inspect `interrupted.png`, `actions.png`, `mismatch.png`, `matched.png`, `receipt.png`, `lookup.png`, `lookup-rtl.png` and `history-zoom.png`.

**Remaining evidence** includes coverage of every legacy route, independent reconciliation against the buyer's source records, a provider-side retention and restore exercise and review of all telemetry destinations. An administrator with access to both database records and receipts could change both. Independent custody needs a separately controlled archive. No customer data or live provider calls were used.
