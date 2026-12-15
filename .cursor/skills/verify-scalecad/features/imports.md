# Compare offers and inspect lots

Use the hosted **Backend Tests** and **Signed enterprise decisions** jobs on the same revision. Use generated exports. No step here requires a supplier contact or a live purchase.

## Offers

1. Check the sourcing case in [imports](../../../../scripts/enterprise/imports-browser.mjs). The two offers use the same terms and show totals of $97.50 and $105.00. Neither authorizes an award.
2. In the [reconciliation tests](../../../../backend/tests/test_import_reconciliation.py), change one material, drawing configuration or annual volume. Repeat with the value missing on one side. Both offers remain available, but the comparison is withheld. A recorded award with different terms must fail. A withdrawal may identify just its original offer.
3. Check that a price comparison for an earlier rules version stays in history and requires a new preview.

## Invoice amounts

In the [actuals import test](../../../../backend/tests/test_actuals_legacy_import.py), preview four invoice rows with **Invoice Currency** and **PO CCY**. Check the database before and after submitting the preview. Only the $12.34 row with two USD labels should appear. The row in SAR, conflicting labels and missing currency should each show an error. The importer does no currency conversion.

In [the signed import](../../../../scripts/enterprise/commercial-browser.mjs), check the selected **Per 100** button at 320, 390 and 1280 pixels. A 50-part order priced at $500 per hundred should show $5.00 each. Choose **Per part** and check that the row stops matching. Restore **Per 100** and verify the amount before import. In the database test, only the row with a $250 total should persist. Check that the saved quantity is 50 and the unit price is $5.

On the same sheet, check that a 900-second practice cycle shows **15 min each**. Switching the unit to **Hours** must block the timed row and leave the separate invoice eligible for import. Restore **Seconds**. In the database test, a total of 900 seconds over 50 parts should save 0.005 hours per part. A replay must leave one record. A conflicting label or an unsupported unit must keep the affected row out.

Use the [signed import](../../../../scripts/enterprise/commercial-browser.mjs) to check a price of **$0.60 per hundred** against a **$0.014** estimate. The review should say **$0.006 each**. Retry after losing the first reply. In **Checked against your real numbers**, find one **Micro.step** row marked **Excluded**. Its calculation should read **$0.014 ÷ $0.006 − 1 = +133.3%**. Check the order of the numbers at 320 pixels with a right-to-left page and at 390 and 1280 pixels with a left-to-right page. At 320 pixels, inspect the first digit in **3 matched** and **3-axis milling**. It must appear before the word in both labels.

## Review a supplier price change

Use the same generated Micro.step file in the [signed import](../../../../scripts/enterprise/commercial-browser.mjs). These are private decisions. Leave public links off.

1. Record and sign off on 50 parts at $0.004 each. Change the price to $0.05 and retry the original note. Check that the approval still names the first amount, the private CSV and JSON call for review and a second approval attempt returns `supplier_basis_changed`. A change to supplier terms leaves the manufacturing estimate intact.
2. Open **Pilot report**. Compare `supplier-report-1280.png` and `supplier-report-320.png`. Follow the outdated decision to **Decide** on that record at 50. The test interrupts the price read once. Check the disabled supplier option in `supplier-retry-320.png`. Choose **Retry supplier price**.
3. Select the supplier. Compare the old and new amounts in `supplier-reprice-320.png`. The test changes the offer to $0.06 in the same workspace while the buyer still sees $0.05. Choose **Record decision**. Check the API response for `supplier_price_changed` and the request to refresh the part in `supplier-conflict-320.png`. Check that the $0.004 decision still has its original signature.
4. Restore the $0.05 offer and record it. Confirm that it needs approval. Change the saved rationale from another request. Choose **Sign off** in the original view. Check the API response for `decision_changed` and the refresh instruction in `signoff-conflict-320.png`. The revised note must remain unsigned.
5. Reload, read the new rationale and sign off. Inspect `supplier-signed-1280.png`. Reopen the report. Compare the exact signature time and note with the approval response. The reviewer’s name alone cannot distinguish the two approvals.
6. Open **Records** and edit the outcome note. Choose **Keep buying from our supplier**. When the price request fails, check that the panel offers a retry and cannot save. Retry and compare `supplier-record-1280.png` and `supplier-record-320.png` for the quantity, amount and source. Cancel. Check both the draft on screen and the original note and signature on the server.
7. In the [classic record journey](../../../../scripts/e2e/p7-role-failure-journey-runner.mjs), inspect the frame ending in `classic-supplier-review.png`. An empty price is a choice only after a successful read. Cancel, check that the draft survived and finish the review with **Make outside**.
8. Run the [51-decision case](../../../../backend/tests/test_actuals_history_pg.py). The oldest approval needs review. It should lead the 50 visible rows and count toward the totals for all 51. In the [PDF cache test](../../../../backend/tests/test_supplier_decision_basis.py), verify that a changed price produces a warning and restoring the exact terms recovers the original document.

All three refusals return HTTP 409. Check the response’s top-level `code` and the next action on screen. The [decision request](../../../../frontend/src/lib/decision-review.ts) sends the two displayed timestamps as `expected_review`. A new supplier choice includes the reviewed amount and source as `expected_supplier`. Recheck **Decide**, **Records**, classic detail and a saved **Verify** result when changing those fields. Older clients can omit these fields. The browser checks cover changes between reading and saving in a disposable workspace.

### When two people save at once

* In [the overlapping approval test](../../../../backend/tests/test_part_specs_api.py), the member and administrator both read the same order for 50 parts with no supplier price. Run both orders. If the member saves first, check that the new note is unsigned. If the administrator signs first, check that the reviewed note and signature stay together. The delayed request must return 409 in both cases. Compare the saved timestamps with the successful response.
* In the [catalog import cases](../../../../backend/tests/test_actuals_history_pg.py), let the buyer save $0.004 and 25 parts per year before the import can save $0.05 and 100. Check the source as well as both numbers. Run once with an empty context and once with an earlier price in the worker’s memory. A finish change from Type III to Type II must still retire the previous estimate, even if the worker previously read Type II.

These tests cover the specified orderings. They leave other simultaneous edits and older clients untested.

## Inspection reviews

1. Check the failed lot in [imports-linked](../../../../scripts/enterprise/imports-linked-browser.mjs). A second authorized reviewer can lift the import hold. That action alone does not approve a part or release an order.
2. In the [database cases](../../../../backend/tests/test_import_assurance_pg.py), use two independently reviewed lots on one use. Revoke one reviewer's grant, then reverse the order. Only the corresponding lot should return to review. Earlier reviews without an exact row must stay historical.
3. Check [the reader](../../../../backend/tests/test_import_quality_reviews.py) against another lot, another characteristic, a changed revision, a new grant and a missing approval. A deviation must reference the inspected parent revision.

Review the [data requirements and limits](../../../../docs/enterprise/import-verification.md) before evaluating any buyer export.
