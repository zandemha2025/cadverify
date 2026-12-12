# What a calculation can establish

## E03 · Check operation coverage

Each newly costed route carries `operation_scope`, `route_complete` and `missing_operations`. The [operation register](../../backend/src/costing/route_scope.py) records measured features, material class and grade, tolerance class, machine envelope, rate-card digest, uncertainty and the source of each field. A reference rate or a declared machine envelope remains an input assumption.

The engine checks material, machine, labor and amortized fixed cost for each quantity. The process and requested specifications add mandatory operations. The register compares required operations with priced lines, including setup allocation. Missing, negative or non-finite values exclude the route. A near-net blank with finish machining omitted can show an internal breakdown. It cannot win the finished-part comparison. Internal estimates CSV and PDF identify omissions and withhold the total. Supplier copies omit incomplete rows.

Older records without a register retain their historical status. Explicit exclusions still apply. A complete list of modeled operations does not verify physical feasibility, rates or a supplier's methods.

## E06 · Pressure trials always require a specialist

The [stored-part trial](../../backend/src/api/part_recheck.py) reads retained source bytes in the active organization. It requires explicit STL units. The [upload path](../../backend/src/services/analysis_service.py) keeps the trial in a separate `pressure_trial` field. Neither path can issue a pressure decision.

A [supported sample](../../backend/tests/test_pressure_referral.py) can return a measured wall, diameter and bore radius in millimetres. An offset bore, uncertain measurement or unsupported geometry withholds measurements. A declared grade or profile match cannot verify the material. Every result reports `review_status=unreviewed`, `referral_required=true` and missing evidence. A specialist must independently assess duty, material, applicable edition, design limits, temperature, corrosion, joining and inspection. No independent review has been supplied.

The [archived calculation proposal](../review/pressure-screen-review-pack.md) and its arithmetic fixtures provide historical context only. Existing measurements remain on the original records. The current trial produces no required thickness, pass, fail, repair advice, operating limit, certification, release or suitability determination. It supplies no manufacturing issue, cost input, supplier instruction or approval. Pressure service remains outside the pilot.

## E07 · Trace, quarantine and roll back

Use the [buyer evidence API](supplier-evidence.md) under `/api/v1/supplier-evidence`. An administrator runs `GET /impact` first. Review evidence sources, legacy factors, affected decision IDs, local PDF counts and blockers. Downloaded copies and external caches remain unknown. A missing lineage record cannot establish that an earlier result was clean or contaminated.

To mark untraceable decisions stale, submit the current fingerprint and a reason to `POST /impact/quarantine`. Recheck affected decisions independently. The operation preserves the historical figures.

Use `POST /fits` with evidence IDs and a reason to inspect a private factor. The inputs must be reviewed development actuals with current training permission, one site, one process, one material class and one model version. Buyer-declared assembly worksheets cannot train the model. The calculation groups by CAD digest before taking the median of group medians. Every imported evaluation receipt except a test row reserves its CAD, drawing and source-document digests in that organization, even after withdrawal. Reviewers must still group related files and suppliers manually. Different digests alone cannot establish independence. A separate reviewer can approve the exact fingerprint through `POST /fits/{id}/review`. Withdrawal, stale authority, overlap with evaluation or a changed calculation quarantines the factor on read. Held and rolled-back studies hide the factor and input prices. The original receipt remains in the authorized register for audit. Use the same review route with `decision=rollback` to retire it. Approval does not activate the factor in production. No private factor supplies a validation claim.

The separate in-house recalibration path requires at least eight eligible USD jobs with complete, positive estimates. The holdout for a process needs at least three usable measured errors. The reported 80% sample band rounds the nearest-rank observation outward. A cost interval for a new part instead uses nominal empirical quantiles. Missing, non-finite or inconsistent residuals retain the declared uncertainty. Neither result predicts coverage on a new supplier or establishes commercial accuracy.

### Recover a held adjustment

1. In **Decisions → Price evidence → Prior decisions**, inspect both the job study and shop adjustment. The job study uses a local file. The shop adjustment uses separate database records. Rebuilding one cannot authorize the other.
2. An older or damaged study, a changed source, or loss of access to an input disables the measured range on the next interactive or batch calculation. Check original jobs and CAD permissions. In **Verify → Calibration & truth**, select **Recalibrate** after review. A successful rebuild replaces the file with schema 3, returns its digest, and marks earlier decisions stale. A refused rebuild leaves the file unchanged. Recheck earlier decisions independently.
3. In **Your shop → Actual costs**, review any held shop adjustment. Missing evidence, a changed job or a lost source disables the adjustment. Remove it with **Undo held adjustment** or review and apply a new proposal. Undo checks the previous adjustment before using it. A shop adjustment cannot inherit measured coverage from a separate prediction.
4. Inspect historical outputs and issued copies separately. A live input check covers the jobs visible to the costing request. It cannot certify the truth of source entries, detect changes to external files without a new digest, synchronize file stores across hosts or recall earlier copies.

## Reproduce locally

Use a disposable database migrated to head. These tests cover process examples, removed operations, setup allocation, off-axis geometry, ambiguous material, signed-in replay, exclusion, withdrawal and rollback.

```sh
(cd backend && PYTHONPATH=. python -m pytest -q tests/test_route_scope.py tests/test_pressure_referral.py tests/test_pressure_upload_pg.py tests/test_pressure_screen.py tests/test_stored_pressure_screen.py tests/test_supplier_evidence_pg.py)
```
