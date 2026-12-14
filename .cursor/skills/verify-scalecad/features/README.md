# Journeys

Use the [71-package verification map](../../../../docs/enterprise/package-verification.md) to find the named cases, tested revision and remaining decision for each work package. Inspect the relevant screens and service evidence on that same run.

* [Part sharing](share.md) covers the real dialog with a local callback.
* [Supplier quote](quote.md) covers a real public page through database persistence.
* [RFQ release](release.md) covers HTTP access decisions on signed and public paths.
* [Engineering checks](engineering.md) covers the pressure and body calculation boundaries.
* [Assemblies](assembly.md) covers positioned bodies, material sources and the cost breakdown.
* [Offers and inspections](imports.md) covers comparable offers, separate reviewers and earlier receipts.
* [Stock and pairs](quantities.md) covers member calculations, worksheet imports and the boundary around training records.
* [First part](first-part.md) checks the public tour, account entry, a private upload, the first saved answer and workspace access.

The automatic browser loop covers sharing and supplier quotes. HTTP tests cover RFQ release. The separate [signed-in browser run](../SKILL.md#signed-in-browser) checks release and engineering decisions. CI runs the first part journey on a disposable app. Add an entry point whenever another screen calls the same action.

## Price history and managed sessions

* In the hosted `decision-browser.mjs` run, change the tolerance for a 250-unit order. Require no current price. Compare **Historical output** with the original unit price, lot, snapshot digest and reviews. In `backend/tests/test_usage_price_scope.py` and `test_usages_pg.py`, try an incomplete blank, a hold that exists only on one option and a changed requirements digest. None can supply a historical price. The source record still shows how the estimate was calculated.
* In `backend/tests/test_identity_lifecycle_pg.py`, use the simulated identity provider and select **Sign out other browsers**. The replacement session must still meet the organization’s sign-in policy. Both prior sessions must fail. Race a revocation against rotation. Check that rotation cannot refresh the time of a local recovery code. This exercise cannot verify the customer’s identity provider.
