# Release an RFQ package

## Sub-features
Internal draft, approved package, supplier link, ZIP, CAD, withdrawn and replaced approval.

## How to get to it (user POV)
Use Parts, RFQ packages. Select two records, then build and open a package. Try sharing or downloading it before and after review.

## Driving it with HTTP
Run verify.sh in api mode. test_rfq_release_pg.py requires 409 on internal export of a draft and 404 for every public read after review lapses, including the first CAD line when only the second line is stale. A newly built approved package must open. Revocation must still work.

## Gotchas
A saved draft keeps its original review status. Rebuild after approval. HTTP assertions do not verify the signed-in package buttons or the recipient's identity.

## Quantities

Clear the quantity on a row with annual demand and edit a second row. Reopen the package, inspect the downloaded line-items CSV and confirm the blank stays blank, the override survives, and both yearly quantities are empty. The public archive assertions run in test_rfq_supplier_copy_pg.py. The TLA+ release rule covers authorization only.
