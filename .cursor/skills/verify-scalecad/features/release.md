# Release an RFQ package

## Sub-features
Internal draft, approved package, supplier link, ZIP, CAD, withdrawn and replaced approval.

## How to get to it (user POV)
Use Parts, RFQ packages. Select two records, then build and open a package. Try sharing or downloading it before and after review.

## Driving it with HTTP
Run verify.sh in api mode. test_rfq_release_pg.py requires 409 on internal export of a draft and 404 for every public read after review lapses, including the first CAD line when only the second line is stale. A newly built approved package must open. Revocation must still work.

## Signed-in browser
Run `scripts/enterprise/progress-browser.mjs` as described in the skill. Compare two separate packages in both the V4 and legacy screens. The held package should explain how to regain approval. Only the eligible package should offer to download the ZIP. The legacy list and details must identify who sends the package and distinguish approvals saved when built from current permission to download. Use `test_rfq_release_pg.py` to check withdrawal and reapproval on the same package.

## Gotchas
A saved draft keeps its original review status. Rebuild after approval. HTTP assertions do not verify the signed-in package buttons or the recipient's identity.

## Quantities

Clear the quantity on a row with annual demand and edit a second row. Reopen the package, inspect the downloaded line-items CSV and confirm the blank stays blank, the override survives, and both yearly quantities are empty. Check the buyer ZIP in `test_rfq_supplier_copy_pg.py` and the anonymous page, ZIP and CAD downloads in `test_supplier_links_pg.py`. The TLA+ release rule covers authorization only.

## Named supplier access

In `scripts/enterprise/supplier-browser.mjs`, keep a reply draft open on a phone and a desktop. Simulate an unavailable file, a temporary hold and a network failure. The draft must survive. Retry each download. Check the original CAD hash and both the manifest and CAD inside the ZIP. Revoke the request from the buyer's tab. Try both downloads and submit the pending bid. Require 404, no new download and no private content or draft left in each denied tab. A separate facility's request must still open. This checks what happens after the tab learns of revocation. It cannot recall a file already downloaded.

For a controlled lot, also run `test_release_quality_pg.py`. Confirm that an expired exception or a replacement reviewer assignment closes only the affected lot. Including no price in an invitation must still fail if the route cannot meet the declared service environment.

## Check the signed supplier order

In `test_rfq_release_pg.py`, sign an order for 100 parts at $0.004 each with yearly demand of 1,200. Preview and build without overriding the quantity. Both must use 100. Override it with 500 and expect the new package to stay on hold. In `test_rfq_package_service.py`, clear the quantity and check that the builder respects the blank.

Change the source alone, then change only a fraction of a cent. Confirm the private ZIP and link creation return 409. The supplier page, ZIP and CAD must return 404. A separate package must still open. Restore the exact terms. A package built while the terms differed stays on hold.

During ZIP generation change the supplier price. The buyer and supplier must receive no archive bytes. Inspect the three HTTP controls and the anonymous release model with its four counterexamples in [verify-rfq-release](../../verify-rfq-release/SKILL.md). For single-record links, see `test_reopening_approval_retires_previously_issued_record_links` in `test_supplier_links_pg.py`. The anonymous package model does not cover those links.
