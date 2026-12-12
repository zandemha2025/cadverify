# Check a certificate against one usage

Open **Decisions → Quality** with a named organization membership. An editor needs active read and write grants on the usage. An independent reviewer needs active read and quality grants on the same usage. A general viewer, API key, platform administrator or another organization cannot use those records. There is no automatic reviewer grant.

## U06 workflow

1. Choose **Request a certificate**. Select an editable usage with a quantity. Enter a lot, specification and edition, requested quantity and reason. The request goes into the internal quality queue. No email or supplier invitation is sent.
2. Open the record. **Submit evidence** captures a certificate reference, issuer, SHA-256, dates, facility, lot, specification and quantity. Check the suggested values against the actual document. Select a local document up to 8 MiB to calculate its hash or enter the known digest. The browser retains the file locally. Keep the original in the approved repository.
3. Record the inspection plan, date, characteristic, sample size, unit, measured value, limits and first article result. **Send for review** stores this submission against the current requirements hash. A scope mismatch, sample count above the requested quantity, failed measurement or missing first article holds the record.
4. An independent quality reviewer can accept a matching submission or reject it with a reason. The requester, requirements author and person who entered the evidence cannot accept their own submission. Only current, independently accepted certificates appear under **Eligible certificates**. Dates include the last day in UTC. Every API read checks expiry, access, active revision and linked inspection evidence. Refresh the page after another person acts.
5. **Request replacement** reopens the record and preserves history. While the certificate is missing, **Request exception** can propose a smaller or equal quantity for up to 30 days. The same separation of duties applies. An exception never puts a certificate on the eligible list. It cannot waive a failed inspection, qualify a supplier or release an order.
6. **Download evidence** exports one scoped JSON record with its reasons, references, measurements, linked inspection findings and up to 50 recent events. It excludes the CAD, commercial terms, other lots and the source document itself. The history retains hashes of earlier submissions.

## I08 integration and limits

The [quality service](../../backend/src/services/quality.py) follows the active [file exchange](../../backend/src/imports/service.py) publication to the original source event. An imported quality row must match the authorized usage and lot. A failed, expired or superseded inspection blocks eligibility. A changed inspection set requires a fresh submission. More than 100 linked inspection rows holds the lot for reconciliation. Other lots do not appear in the export. The [planning service](../../backend/src/planning/service.py) binds only an aggregate digest and hold state to a linked scenario. A change stales the earlier scenario. Above 50 lot records for one usage, the aggregate stays on hold.

The [journal](../../backend/src/db/quality.py) appends each event under the organization, case and version. One lot can have one case per usage revision. Matching command retries return the current record. A different body reusing the command ID or a competing edit with the same expected version returns a conflict. The [API](../../backend/src/api/quality.py) exposes `/api/v1/quality/cases`, the selected `/{id}`, its `/events` and its `/export`. It returns private responses with caching disabled.

A hash supports a later byte comparison. It cannot authenticate the issuer. The displayed limits are entered by a person. Independent verification of the specification, test method, instrument, sampling plan, facility and original document remains with the designated quality organization. No production quality system is contacted. No exception changes an imported finding or grants a regulatory approval.

## Reproduce locally

Use the [planning verification command](planning-evidence.md#inspect-and-edit-a-request) for the migrations and [signed quality tests](../../backend/tests/test_quality_cases_pg.py). The tests use PostgreSQL and a real session boundary. They cover a review race, a dual-role writer, changed specifications, revoked authority, expired evidence, expired exceptions, failed quality imports and commercial data exclusion. A disposable variant with the independence check removed must fail `test_dual_role_may_never_sign_own_submission`.

Use the [workspace browser harness](../../scripts/enterprise/workspace-browser.mjs) with an isolated loopback V4 app, API and database. Follow [the signed-in verification setup](../../.cursor/skills/verify-scalecad/SKILL.md#signed-in-browser). Set a fresh empty `E2E_ARTIFACT_DIR` for every attempt and run `node scripts/enterprise/quality-browser.mjs`. The driver uses the [signed synthetic usage](../../scripts/enterprise/approved-use.mjs) and separate browser sessions.

Check [the workspace](../../frontend/src/components/v4/decisions/quality-workspace.tsx) and [form controls](../../frontend/src/components/v4/decisions/quality-forms.tsx) with empty and single-record lists, a 180-character document reference, multilingual text, narrow and wide layouts, right-to-left direction and increased root font size. Inspect the actual screenshots and exported data. Root font enlargement does not establish browser zoom or accessibility conformance.

A disposable Chromium run passed all 48 checks. The lot contained Arabic and Chinese text. The run covered 320, 390, 640 and 1280 CSS pixels, including the right-to-left and enlarged-font cases. Read `results.json` and the corresponding PNG files together. The deliberately weakened independence check failed the dual-role test.
