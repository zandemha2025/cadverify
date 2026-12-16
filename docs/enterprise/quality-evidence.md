# Check a certificate against one usage

Open **Decisions → Quality** with a named organization membership. An editor needs active read and write grants on the usage. An independent reviewer needs active read and quality grants on the same usage. A general viewer, API key, platform administrator or another organization cannot use those records. There is no automatic reviewer grant.

## U06 workflow

1. Choose **Request a certificate**. From a part decision, **Review quality evidence** limits the list to that use. A declared lot pre-fills the exact specification and order quantity. Select an editable usage with a quantity. Enter a lot, specification and edition, requested quantity and reason. The request goes into the internal quality queue. No email or supplier invitation is sent.
2. Open the record. **Submit evidence** captures a certificate reference, issuer, SHA-256, dates, facility, lot, specification and quantity. Check the suggested values against the actual document. Select a local document up to 8 MiB to calculate its hash or enter the known digest. The browser retains the file locally. Keep the original in the approved repository.
3. Record the inspection plan, date, characteristic, sample size, unit, measured value, limits and first article result. **Send for review** stores this submission against the current requirements hash. A scope mismatch, sample count above the requested quantity, failed measurement or missing first article holds the record.
4. An independent quality reviewer can accept a matching submission or reject it with a reason. The requester, requirements author and person who entered the evidence cannot accept their own submission. Only current, independently accepted certificates appear under **Eligible certificates**. Dates include the last day in UTC. Every API read checks expiry, access, active revision and linked inspection evidence. Refresh the page after another person acts.
5. **Request replacement** removes the current certificate from consideration and preserves its history. Before the first certificate submission, **Request exception** can propose a smaller or equal quantity for up to 30 days. The same separation of duties applies. An exception never puts a certificate on the eligible list. It cannot waive a failed inspection, qualify a supplier or release an order.
6. Expand **Review history** and select a version. **Download evidence** exports the version on screen and up to 50 preceding events including the selected version. The JSON separates the inspection captured at that event from the latest findings. The export excludes CAD, commercial terms, other lots and the source document itself. A replaced version stays read-only and ineligible.

## Which records affect release

The [requirements form](../../frontend/src/components/v4/decisions/requirements.tsx) binds a lot and specification to the full order quantity. In the [decision review service](../../backend/src/services/usage_reviews.py), a decision with that requirement needs current evidence on the same usage version, drawing, facility, lot, specification and quantity. A passing sibling lot cannot satisfy it. An approved three-piece exception on a forty-piece lot leaves the certificate requirement open. An accepted reference alone never grants supplier access.

A usage with neither a declaration nor linked evidence has no certificate requirement. A linked case or published inspection without a declaration blocks release until the owner identifies the scope. The service cannot infer applicability from an unlinked file. It checks the live reviewer assignment and certificate validity on each decision read. A replacement changes the evidence fingerprint. Run a new decision and request fresh reviews.

## I08 integration and limits

[Inspection tests](../../backend/tests/test_import_quality_reviews.py) bind the review to the exact inspected row, its reviewer and the active grants. A deviation also identifies the reviewed parent revision. In the [two-lot test](../../backend/tests/test_import_assurance_pg.py), revoke one reviewer at a time. The other review remains valid. A new check of the same drawing must never reuse a review of another lot.

The [quality service](../../backend/src/services/quality.py) follows the active [file exchange](../../backend/src/imports/service.py) publication to the original source event. An imported quality row must match the authorized usage and lot. A failed, expired or superseded inspection blocks eligibility. A changed inspection set requires a fresh submission. More than 100 linked inspection rows holds the lot for reconciliation. Other lots do not appear in the export. The [planning service](../../backend/src/planning/service.py) records a fingerprint and hold state for the declared lot. Without a declaration the aggregate covers the latest record per lot, with a hold above 50 lots. Planning separately checks the published source for the whole usage. Restoring eligibility never transfers a prior scenario review to a new evidence version.

The [journal](../../backend/src/db/quality.py) appends each event under the organization, case and version. One lot can have one case per usage revision. Matching command retries return the current record. A different body reusing the command ID or a competing edit with the same expected version returns a conflict. The [API](../../backend/src/api/quality.py) exposes `/api/v1/quality/cases`, the selected `/{id}`, its `/events` and its `/export`. Use `?usage_id=…` on the list and `?version=N` on a record or its export. Follow `next_offset` even on a partially filled result. The server filters accepted, unexpired candidates first and reads up to four pages per request to check live evidence. A version without the recorded integrity hash requires a fresh submission. A changed hash blocks export. These hashes detect accidental changes within the journal. An independent immutable archive would be needed for stronger tamper evidence.

A hash supports a later byte comparison. It cannot authenticate the issuer. The displayed limits are entered by a person. Independent verification of the specification, test method, instrument, sampling plan, facility and original document remains with the designated quality organization. No production quality system is contacted. No exception changes an imported finding or grants a regulatory approval.

## Reproduce locally

Use the [planning verification command](planning-evidence.md#inspect-and-edit-a-request) for the migrations and [signed quality tests](../../backend/tests/test_quality_cases_pg.py). The tests use PostgreSQL and a real session boundary. They cover a review race, a dual-role writer, changed specifications, revoked authority, expired evidence, expired exceptions, failed quality imports and commercial data exclusion. A disposable variant with the independence check removed must fail `test_dual_role_may_never_sign_own_submission`.

Use the [workspace browser harness](../../scripts/enterprise/workspace-browser.mjs) with an isolated loopback V4 app, API and database. Follow [the signed-in verification setup](../../.cursor/skills/verify-scalecad/SKILL.md#signed-in-browser). Set a fresh empty `E2E_ARTIFACT_DIR` for every attempt and run `node scripts/enterprise/quality-browser.mjs`. The driver uses the [signed synthetic usage](../../scripts/enterprise/approved-use.mjs) and separate browser sessions.

Check [the workspace](../../frontend/src/components/v4/decisions/quality-workspace.tsx) and [form controls](../../frontend/src/components/v4/decisions/quality-forms.tsx) with empty and single-record lists, a 180-character document reference, multilingual text, narrow and wide layouts, right-to-left direction and increased root font size. Inspect the actual screenshots and exported data. Root font enlargement does not establish browser zoom or accessibility conformance.

A disposable Chromium run passed 61 checks. The reviewer downloaded the failed measurement at version 5 after accepting the correction at version 7. The lot contained Arabic and Chinese text. The run covered 320, 390, 640 and 1280 CSS pixels, including the right-to-left and enlarged-font cases. Read `results.json` and the corresponding PNG files together. The deliberately weakened independence check failed the dual-role test.

The [version tests](../../backend/tests/test_quality_version_pg.py) check changed measurements, lost grants, a concurrent write waiting for the release transaction, unbound inspections, partial exceptions and access to previous versions. The [planning tests](../../backend/tests/test_planning_integrity_pg.py) follow one reference through acceptance, planning review and replacement.

### Local list performance

The same signed test fixture ran against `d0cb36db` and the implementation in `b63475fa`. Two launches per revision reversed the order on the second pair. Each used one warm-up and ten measured requests to the eligibility list. Counts include authentication and the PostgreSQL queries. The local measurements exclude browser rendering and network transit.

| Fixture | Earlier result | Updated result |
| --- | --- | --- |
| 25 current lots | 25 returned, 82 SQL calls, 71.311 ms median | 25 returned, 7 SQL calls, 22.405 ms median |
| The same lots behind 25 newer requests | Zero returned on the first page, 32 SQL calls | 25 returned, 7 SQL calls, 24.525 ms median |

The regression test checks that the second fixture returns every eligible case in at most 15 queries. It does not impose a timing threshold.
