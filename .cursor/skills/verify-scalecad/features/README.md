# Journeys

Use the [71-package verification map](../../../../docs/enterprise/package-verification.md) to find the named cases, tested revision and remaining decision for each work package. Inspect the relevant screens and service evidence on that same run.

* [Part sharing](share.md) covers the real dialog with a local callback.
* [Supplier quote](quote.md) covers a real public page through database persistence.
* [RFQ release](release.md) covers HTTP access decisions on signed and public paths.
* [Engineering checks](engineering.md) covers the pressure and body calculation boundaries.
* [Assemblies](assembly.md) covers positioned bodies, material sources and the cost breakdown.
* [Offers and inspections](imports.md) covers comparable offers, invoice units, changed supplier prices, approval after another editor changes the decision, separate reviewers and earlier receipts.
* [Stock and pairs](quantities.md) covers member calculations, worksheet imports and the boundary around training records.
* [Service recovery](../../../../docs/enterprise/release-verification.md) covers migration refusal, admission, the primary fallback, a fresh restore and held links. Require S11 alongside S09 and S10 in the same v2 recovery artifact. Expect six distinct originals. Each service must open five in 3D, including the four saved at the checkpoint. Keep the normal workspace limit. Check that the drill follows a temporary capacity response once and still rejects a missing or damaged preview.
* [First part](first-part.md) checks the public tour, account entry, a private upload, the first saved answer, the machine comparison and workspace access.

The automatic browser loop covers sharing and supplier quotes. HTTP tests cover RFQ release. The separate [signed-in browser run](../SKILL.md#signed-in-browser) checks release and engineering decisions. CI runs the first part journey on a disposable app. Add an entry point whenever another screen calls the same action.

## Price history and managed sessions

* In the hosted `decision-browser.mjs` run, change the tolerance for a 250-unit order. Require no current price. Compare **Historical output** with the original unit price, lot, snapshot digest and reviews. In `backend/tests/test_usage_price_scope.py` and `test_usages_pg.py`, try an incomplete blank, a hold that exists only on one option and a changed requirements digest. None can supply a historical price. The source record still shows how the estimate was calculated.
* In `test_admin_org_rbac.py`, have the platform administrator change a disposable analyst to viewer. Check that only this account’s session version increases and a repeat changes nothing. In `test_audit.py`, fail the audit write and confirm no commit.
* In `backend/tests/test_identity_lifecycle_pg.py`, use the simulated identity provider and select **Sign out other browsers**. The replacement session must still meet the organization’s sign-in policy. Both prior sessions must fail. Race a revocation against rotation. Check that rotation cannot refresh the time of a local recovery code. This exercise cannot verify the customer’s identity provider.

## Prepare a private review

Run the [customer worksheet](../../../../docs/enterprise/acceptance.md) with `scripts/enterprise/acceptance-browser.mjs` in the hosted release job. Open the evidence register. Compare `customer-review/guidance-*.png` at phone and desktop widths with `customer-review/results.json`. All 19 entries should tell the reader who could provide a record and what to request. Leave missing answers open. Check that saving and reopening preserves the answers and the hold. Keep filled worksheets and files out of the uploaded evidence.

## Plan with incomplete records

Use [planning evidence](../../../../docs/enterprise/planning-evidence.md) and the hosted planning and footwear journeys.

* In the **Signed enterprise decisions** job, compare the offline `Try-a-decision.html` file with `decision-trial/checks.json` from the same run and attempt. Inspect `spares-before`, `spares-after`, `tool-before` and `tool-after` at 320 and 1280 pixels. Move delivery from day 12 to day 9 with the keyboard and reopen the selection. At 450 minutes, require 18 minutes left for replacement and 102 more for refurbishing. Check that both decisions stay on hold and show no price. Inspect both large-type frames. Run `test_trial.py` for the controls on calculated results, source and edited files.
* In `planning-guide-browser.mjs`, clear the target. Check the $280.80 total and the missing fee limit. Start a separate unpriced plan. Add size M and replacement. At 90% yield, 60 and 120 pairs require 201 starts. Check the two time gaps (102 and zero minutes) and unknown costs at 320 and 1280 pixels. Reload and replay version 1. Match the saved inputs and result hash to the preview. Adding demand must leave the original two uses intact.
* In **Reconcile inventory and four routes**, give the two suppliers the same spend reference. Open Finance. Both lines must explain the duplicate. Check that the total and spend shares disappear while capacity stays at 11. Look for `spend-line-held.png`.
* Follow the [mill setup check](../../../../docs/enterprise/industrial-verification.md#reproduce-a-decision) at 320, 390 and 1280 pixels. Compare `setup-short-320.png` with `setup-restored.png` in the industrial journey. In `setup-stock-*.png` the stock option should show $100.25 for ten pieces through day 30, including on a right-to-left page. A blank number of free minutes must prompt a check. A shortfall must remove the arrival and price for on-demand production, while the stock route stays visible.
* In the [fixture correction](../../../../docs/enterprise/footwear-verification.md#correct-a-fixture-and-check-shift-time), compare `fixture-order-320.png`, `fixture-assignment-320.png` and `fixture-corrected.png`. Use Enter on **Review fixture**. Confirm focus lands on MLNA and that editing both sides leaves the other market unchanged. Check the missing minute in `one-minute-short.png`. Compare `fixture-committed-*.png` with `fixture-batches-*.png` at 320, 390 and 1280. Restore the missing shift minutes and count two setups across five batches.
* In **tooling-ramp**, suspend the destination from day six through day eight. The planned transfer is day five. The actual receipt and installation fall inside the suspension. Check `transfer-site-dates.png` and confirm the result has no assignments or arrival.
* Run `backend/tests/test_planning_pilot.py` with the complete 180-pair return, then remove its budget. Compare the one-cent forecast error, the missing budget gap and the cost hold. A partial invoice cannot establish the error for the whole order.
