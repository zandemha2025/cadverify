# How to verify prices, supplier access and CAD handoff

Use a disposable organization with fictional buyers, suppliers, jobs and approvals. These exercises check what the application stores, displays and withholds. They cannot establish customer readiness, supplier accuracy, savings or fitness for service.

## Reproduce the checks

Use the [hosted verification setup](../../.cursor/skills/verify-scalecad/SKILL.md). On the disposable runner, point `DATABASE_URL` at an empty loopback PostgreSQL cluster migrated to head. Set `PYTHON` to the absolute path of the backend environment's interpreter. Use a private blob directory, disabled external services and test credentials. Run the commands from the repository root.

```sh
(cd backend && PYTHONPATH=. "$PYTHON" -m pytest -q \
  tests/test_supplier_evidence_pg.py tests/test_supplier_retry_pg.py tests/test_buyer_comparison_pg.py tests/test_weldment_bids_pg.py \
  tests/test_groundtruth_api.py tests/test_actuals_api.py \
  tests/test_supplier_integrity_pg.py tests/test_confidence_sources.py \
  tests/test_outbound_copies.py tests/test_outbound_copies_pg.py \
  tests/test_supplier_access_lifecycle_pg.py tests/test_supplier_links_pg.py \
  tests/test_rfq_release_pg.py tests/test_rfq_supplier_copy_pg.py \
  tests/test_commercial_report_pg.py tests/test_commercial_legacy_pg.py \
  tests/test_supplier_study.py tests/test_supplier_holdout_gate.py \
  tests/test_route_scope.py tests/test_pressure_referral.py \
  tests/test_pressure_upload_pg.py tests/test_fusion_exports_pg.py)
"$PYTHON" -m pytest -q integrations/fusion360/tests
scripts/enterprise/prove.sh
```

Use a fresh loopback stack with a production build of V4, the legacy Verify workspace, a worker and Chromium. Set `APP_URL`, `API_URL` and `DATABASE_URL` for that stack. Use IPv4 loopback for the Fusion exercise. Keep evidence private. The scripts create disposable accounts, files, links and approval records.

```sh
out=$(mktemp -d)
for journey in supplier evidence job fabrication weldment commercial progress fusion-retry; do
  E2E_ARTIFACT_DIR="$out/$journey" node "scripts/enterprise/$journey-browser.mjs" || exit 1
done
```

In `supplier`, compare the request ID and exact submission on a lost response. Repeat for a bid, a withdrawal and a decline. Keep a second tab on the original offer while correcting the first. A stale dispute must leave the correction eligible. [Recovery tests](../../backend/tests/test_supplier_retry_pg.py) also race two issuers for one contact and use. Only one invitation may remain current.

In `fusion-retry`, Chromium opens the local palette with a simulated host. Inspect the file digest, quantities, material and site at 320 and 960 pixels. An interrupted confirmation must offer a retry with no editable fields. The packaged HTTP test separately drops a real loopback response after the server saves the receipt, retries the original file and opens the resulting record as its owner.

In `evidence`, try a dated CAD-to-USD conversion outside its period. The preview must stay closed. Supply an end date covering the source, then check the reviewer's conversion source and price per accepted unit. Withdraw permission after review. The study must hide its factor and input prices through reload and rollback. [Receipt checks](../../backend/tests/test_supplier_integrity_pg.py) also reserve evaluation files across renamed references. [Job checks](../../backend/tests/test_confidence_sources.py) exercise missing geometry, excluded operations and an unusable residual that previously collapsed a stated ±35% range to zero.

In `commercial`, request a rebuild with one job. Expect a refusal showing the shortfall. Follow the [saved adjustment review](actuals-lineage.md) from **Prior decisions** to **Actual costs**. Undo the adjustment and reopen **Prior decisions**. Compare `adjustment-link-320.png` and `adjustment-link-retired.png`. Check that the hold cleared before quarantining the older price. The [job recalibration test](../../backend/tests/test_groundtruth_api.py) reads a correctly hashed schema-2 file and verifies fallback, repair, correction, recheck, withdrawal and refusal through HTTP. The [shop test](../../backend/tests/test_actuals_api.py) amends an original job and checks new estimates, history, the report and undo. See the [recovery steps](calculation-coverage.md#recover-a-held-adjustment).

## Acceptance and remaining decisions

The [receipt tests](../../backend/tests/test_supplier_evidence_pg.py) share a signed-in PostgreSQL fixture. The browser journeys above exercise the corresponding user actions. Review the decision in the last column before relying on a local result.

| Package | What to inspect | What remains open |
| --- | --- | --- |
| Q01 | `supplier` and `test_named_access_and_independent_revisions` preserve two equal offers from different accounts and their corrections. Revoke, renew, dispute, decline or withdraw and check the old request. [Bid tests](../../backend/tests/test_buyer_comparison_pg.py) keep different currencies and terms apart. | The buyer must independently verify each contact and facility. Notifications stay in the app. |
| Q02 | `evidence`, `test_staging_must_exclude_unknowns_and_holdouts` and `test_named_receipt_requires_live_contact_and_matching_commercial_terms` check purpose, authority, expiry, revision and withdrawal. | Obtain rights, retention terms and independent source review. Anonymous offers and test rows remain ineligible. |
| Q03 | `fabrication` binds a four-body sample to one reviewed revision. The [named assembly checks](weldment-verification.md) in `weldment` reject incomplete prices and retire earlier bids after correction or replacement. [Comparison tests](../../backend/tests/test_commercial_report_pg.py) reconcile eight operations against observed entries. | A fabricator must confirm the work and actual costs. A buyer worksheet is a declaration. |
| Q04 | `evidence`, `job`, `test_staging_permission_replay_and_withdrawal` and `test_partial_retry_job_scope_reconciliation_and_comparison_trace` cover missing fields, changed references, concurrent replay and retry after a partial import. | Agree on the [source mapping](supplier-evidence.md) with each data owner. |
| Q05 | [Study tests](../../backend/tests/test_supplier_study.py) replay frozen predictions, count omitted suppliers and retain the planned denominator. [Gate tests](../../backend/tests/test_supplier_holdout_gate.py) reject overlap, changed digests, expired approval and wrong releases. | The [offline study](offline-study.md) needs licensed, representative blind data and a second reviewer. A temporary test signature proves only the verification path. |
| E03 | [Route tests](../../backend/tests/test_route_scope.py) remove a required operation from each modeled process, vary lot size and check setup allocation, ranking and withheld totals. | Confirm actual machines, material, rates, tolerances and operations with the shop. |
| E05 | `job` and [comparison tests](../../backend/tests/test_commercial_report_pg.py) reconcile quoted, ordered, received, billed and accepted units. Check lot charges once, measured zero, missing forecasts, bias, tail errors and interval counts. | Missing measurements or forecasts leave a gap. No estimate of unattended time, scrap or yield follows from cycle time alone. Historical comparisons cannot replace Q05. |
| E06 | `progress`, [referral tests](../../backend/tests/test_pressure_referral.py) and [upload tests](../../backend/tests/test_pressure_upload_pg.py) isolate trials and historical measurements. Ambiguous material and unreliable geometry cannot yield a pressure decision. | All trials require specialist referral. Independent engineering review, approved reference cases and any pressure use remain outside this exercise. |
| E07 | `commercial` checks one eligible cost among five rows on both screens. [Legacy tests](../../backend/tests/test_commercial_legacy_pg.py) check cached prices, links, approvals and exports after quarantine. `test_private_fit_recomputation_withdrawal_and_rollback` retires a reviewed candidate. | [Trace historical dependencies](calculation-coverage.md) before promotion. External copies remain unknown. Retiring a private candidate leaves no active candidate and exercises no production model rollback. |
| S08 | `supplier`, `progress` and [access tests](../../backend/tests/test_supplier_access_lifecycle_pg.py) check wrong accounts, contact expiry, reviewer changes, revoked grants, individual CAD, ZIP and replies. A transfer authorized before revocation can finish. Later attempts fail. The [bounded model](../../.cursor/skills/verify-rfq-release/SKILL.md) checks release and recipient rules. | Require an authorized external review of redacted output and destination policy. Downloaded files cannot be recalled. The concurrency test gives no latency guarantee. |
| I09 | `commercial` loads the packaged client and reopens the same saved record after real local HTTP replay. [Export tests](../../backend/tests/test_fusion_exports_pg.py) check identity, policy, version, units, bytes, retry after capacity denial and no duplicate receipt. | Follow the [Fusion host checklist](../../integrations/fusion360/README.md). Native builds, site authorization and signing remain unverified. The package stays local. |
