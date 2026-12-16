# Check stock and production quantities

Run both browser jobs through [hosted verification](../SKILL.md#hosted-verification). Keep production credentials, supplier files and real purchase prices outside both suites.

1. In **Website to first part (v4)**, follow [the ordinary member](../../../../scripts/enterprise/ordinary-planning.mjs) from the empty Decisions queue. Confirm an empty practice catalog, 404 for the three direct exercise requests and a blank form. Submit the empty form. Require a visible error and no calculation request.
2. Enter 10 pieces on hand, 2 reserved and 11 additional. Require 8 available and 3 short. For 61 usable pairs at 90% yield, require 68 starts and unknown capacity. At 65 available starts, require 3 over capacity. Check the response, screen and scenario history. Inspect the 320 and 1440 pixel frames under `website-redesign/quantities`.
3. Start a blank schedule with 10 pieces, 2 reserved and 4 already needed. Use Tab from the day field to confirmed receipts. On day 10 enter 5 more needed, 100 unconfirmed and zero confirmed receipts. The day must stay 10. On day 12 receive 8. Require a shortage of one on day 10 and a closing balance of 7. Save, reload and replay. Confirm one receipt on day 10, save version 2 and compare both outcomes. The shortage should disappear and the closing balance should be 8. A previous version stays read-only. Check that an organization owner cannot read a member’s private plan.
4. For the same 61 pairs, enter a 390-minute shift, 13 for setup and 6 per start. Only 62 starts fit. Save and reopen the six-start gap. Check that costs stay unknown and no release control appears. Check the [private and linked grant tests](../../../../backend/tests/test_own_plans_pg.py) and the saved frames under `website-redesign/quantities`.
5. In **Signed enterprise decisions**, use the [planning journey](../../../../scripts/enterprise/planning-browser.mjs) with exercises enabled on the isolated API. Confirm blank counts, invalid paste recovery, unchanged drafts across calculation types and a clean reset. Check `planning/quantity-stock.png` and `planning/quantity-pairs-rtl.png`. The [permission tests](../../../../backend/tests/test_planning_api_pg.py) cover stale and revoked references.
6. For administrators, inspect [the worksheet flow](../../../../scripts/enterprise/imports-worksheet-browser.mjs). Download each template. Check its six headers and the refusal of a file without rows. Save one supplied row, reload it and compare the file hash and quantity. Look at the narrow template frames under `imports-worksheet`. Confirm [source imports](../../../../scripts/enterprise/imports-browser.mjs) start empty. Reopen an older marked file and verify it stays fictional after edits and cannot replace an ordinary worksheet.
7. Check the revision, test names, failures and [minimum browser assertions](../../../../scripts/enterprise/browser_contracts.json). Reject runs with missing checks or changed outcomes. These calculations test arithmetic and access. They cannot establish a factory's stock, yield, capacity or readiness to ship.

## Full simulations with no supplier data

Use [the member simulation checks](../../../../scripts/enterprise/ordinary-simulation.mjs) in **Website to first part (v4)**. Confirm the exercise catalog is empty. Check a blank form and an invalid submission before the following two runs.

* Start with eight pieces, three reserved and an issue of seven on day two. Confirm a shortage of two. An unsaved edit must block saving the old result. A worksheet missing confirmation must leave the saved plan intact.
* For version 2, enter nine pieces and issue nine. Leave the receipt of 40 unconfirmed. Check a shortage of three. Replay version 1 and require its original two-piece shortage and matching hashes. The screen must keep the older result on hold without blaming a missing reference. Verify version 2 still shows three short. Inspect both `full-stock-history` frames.
* Enter 100 accepted pairs at an 80 percent yield. Expect 125 starts. Missing prices, targets and transfer records remain unknown. The run cannot approve production or create a booking.
* Reopen both plans, check their two saved versions and verify replay. Check the viewer’s read and write boundaries. Review the frames under `website-redesign/simulations` and the [PostgreSQL tests](../../../../backend/tests/test_planning_entered_pg.py).

Use [the two-tab check](../../../../scripts/enterprise/ordinary-revocation.mjs) to revoke only the linked use’s read grant. Bring the draft and saved record back into view. Confirm the access refusal, inspect hidden controls and check that neither private price remains in the page. Reopen the other use of the same mesh and confirm its independent access. Review `website-redesign/revocation` and [the write counts](../../../../backend/tests/test_planning_revocation_pg.py). This checks authorization on requests and on return to a tab. It does not establish immediate removal from an offline display.

## Reconcile a tooling invoice

In [the paid return tests](../../../../backend/tests/test_planning_entered.py), compare a $271.80 invoice with a $270 forecast. Require the same $1.80 error with a blank target and a zero target. The gap to target must be unknown for the blank and $271.80 for zero. Neither case establishes realized savings.

In **Signed enterprise decisions**, open **Reconcile duplicate invoices and rejects** in the planning library. Keep the $271.80 invoice and clear the comparison route. The error per pair must be unknown. Select refurbishment and require an error of one US cent per pair. Clear one reject count, the rework minutes and shipment date on both copies. Check the missing values at 320 pixels in right-to-left layout. Supply explicit zeros and the on-time date, then check for measured zeros. A difference of one cent between duplicate amounts must prevent both copies from counting.

Inspect `invoice-no-route.png`, `invoice-missing-rtl.png`, `invoice-measured.png` and `invoice-dispute.png`. The [tests for saved versions](../../../../backend/tests/test_planning_footwear_pg.py) require a new calculation if an older comparison lacked supporting observations. No result establishes payment or approval.

## Separate availability, carrying cost and payback

Run the hosted [disruption check](../../../../scripts/enterprise/disruption-browser.mjs). Open the saved stock exercise, then inspect the results and the two frames `owned-stock` and `carrying-hold`. A reservation reduces availability. The remaining stock across the 30 days still totals 98 piece-days. At $10 per piece and 12% a year, the carrying estimate rounds to $0.32. Issuing more pieces than are on hand makes the value uncertain. Reversing that issue restores the reservation. The earlier deficit still prevents a carrying estimate.

In [the ownership tests](../../../../backend/tests/test_planning_carrying.py), reserve or quarantine all ten pieces for 365 days. At $10 each and 10% a year, expect $10 carrying cost even when none are available. Remove the value of expired stock or overdraw the physical balance. Confirm that no savings figure is inferred. These calculations use synthetic inputs. A buyer must still confirm valuation, receipt dates and the movement extract.

In [the finance tests](../../../../backend/tests/test_planning_finance_basis.py), remove the investment type while keeping route costs. Require a correction. Remove the cash currency and check that payback and investment totals disappear. Remove the supplier currencies and confirm that physical demand is still visible while spend shares are unavailable. In [the database test](../../../../backend/tests/test_planning_integrity_pg.py), check that an earlier unsupported payback cannot enter a review packet. Save the corrected version and verify the original hash and contents are unchanged.

In the [portfolio check](../../../../scripts/enterprise/planning-portfolio-browser.mjs), compare a contract and an extra shift on the same two orders. A dated inflow of $252.50 belongs to the extra shift. Selecting the contract should show an annual loss of $321.50 with no net present value. Inspect `dated-route-hold` at 320 pixels. Select the contract under **Dated cash estimate** and enter an outflow of $321.50 on day 365. At zero discount and $6 up front, expect −$327.50. Check `dated-route-corrected` and reopen the [saved forecast](../../../../backend/tests/test_planning_integrity_pg.py) to verify that older unmatched figures cannot be exported.

## Local spend evidence

Open **Reconcile inventory and four routes** in the [planning exercise](../../../../scripts/enterprise/planning-browser.mjs). The first line reports $30 of local spend. Give component three the same amount, origin and reference. The declared subtotal stays $60, while **Documented local spend** shows $0. Open both reasons in `origin-repeated-320`. Give the new line a distinct reference. With release on day 12, expiry on day 11 restores only the first $30. Validity through day 12 permits $60. Check `origin-corrected`. No official local content score follows from this exercise.

The [database check](../../../../backend/tests/test_planning_industrial_pg.py) retains the original revision and rejects its inflated packet with HTTP 409. After correcting the references, only the new version may supply the updated packet.

## Match annual prices to a download

In the [demand and migration check](../../../../scripts/enterprise/transition-browser.mjs), replay the migration journal. Compare the largest assembly count with `max-demand.png` and its downloaded row. Select 2033. Both sites have seven units at $1.005 per seven. Check that each shows $1.01 and that the total and download both show $2.02. Inspect the two site names, lot prices and amounts in `annual-lots-320.png` in right-to-left layout and at 390 and 1280 pixels.

Select 2034. Look for **1 unit · Price unknown** on the row and the total in `annual-unknown-320.png`. Confirm the downloaded row has a null amount and no units contributed to priced demand. In the [source review tests](../../../../backend/tests/test_usage_transition_pg.py), keep the volume fixed and change the amount by one cent. Require an explanation before the mapping can proceed.
