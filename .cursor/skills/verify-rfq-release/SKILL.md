---
name: verify-rfq-release
description: Check the bounded ScaleCAD supplier package release rule with TLA+, TLC, three negative controls and actual PostgreSQL-backed routes after changes to approval, links or downloads.
---

# Check the release rule

A supplier copy can be released only if every record was current and approved at build time and remains eligible at the authorization check. Otherwise buyers can send outdated requirements.

Use Java 11 or newer, curl and shasum. The proof script pins TLC 1.7.4 by SHA-256. For an offline run, point TLA2TOOLS to that JAR. Run both the bounded model and the disposable service checks below.

## Scope and sync

The source map below covers `d464fc80c2f188fb4817dfa008a6fb9a263ef00b`. Before marking the check complete, compare that revision to the checkout and run the model and the hosted HTTP checks. Review any change in these files, their callers and the public file handlers using /maintain-formal-verification-skill.

```sh
git diff d464fc80c2f188fb4817dfa008a6fb9a263ef00b -- backend/src/api/{cost_decisions,rfq_packages}.py \
  backend/src/services/{supplier_links,rfq_package_service,cost_decision_service,signoff_service,part_context_service}.py \
  backend/tests/test_supplier_decision_basis.py scripts/e2e/cost-governance-draft-validation.mjs \
  scripts/enterprise/{Release.tla,Release.cfg,release-view.mjs,prove.sh,check_release_guard.py,verify.sh}
```

* `Init` captures the aggregate outcome of `_build_item` and `create_package` in `rfq_package_service.py`. The build decision stays fixed. Approval after a draft requires a new package.
* `ReviewChanges` represents current approval, staleness, time of sign-off and specification checks in `_reviewed_lines` and `releasable`. A new sign-off after creation cannot cover the earlier package.
* `TermsChange` covers `_terms_match` and `signoff_service.supplier_basis_matches`. For a supplier outcome, the signed order quantity must match the request. The current price and source must match the decision. Only an explicit unpriced choice matches an absent price. An equivalent unit price from the same source leaves the original lot intact. The model checks the terms match as one condition. Verify lot arithmetic separately with `test_supplier_decision_basis.py` and internal versus supplier copies with `test_cost_pdf_unicode.py`.
* `Share`, `Revoke` and `ReadLink` map to `create_package_link`, `revoke_package_link` and `_public_package` in `supplier_links.py`.
* `StartArchive` models the initial authorization in `api/rfq_packages.py` for the buyer ZIP and `supplier_links.py` for the public ZIP and CAD. `FinishArchive` and `WithholdArchive` represent the second check after the server prepares the file and before it returns bytes.

The model tracks one package. Aggregate review and matching terms can change independently while files are prepared. It omits SQL, identity, file contents, concurrent link replacement or revocation, individual record requests, other exports and transfers already in progress. It cannot establish that recipients delete previously delivered files.

A request from an open workspace tab needs the two review timestamps from the displayed record. Both can be null on a new decision. The API returns 409 with `decision_review_required` when the tab sends no review. A stale pair fails under the record lock with `decision_changed`. A rejected write leaves the release state unchanged. The model starts from the saved decision. It does not check browser requests. Use `test_supplier_decision_basis.py` and the hosted order journey for this boundary. Clients outside a bound browser session can still omit the review.

## File checks outside the model

After authorization, rfq_package_service.py checks each requested source. supplier_links.py also serves individual files. Exercise both paths with `backend/tests/test_rfq_cad_limits.py`. The package can omit a missing or changed file even when a preview showed it was available. Read the resulting ZIP and its manifest. The review model says nothing about file integrity, file size or CAD consent.

## Failure handling

Run `scripts/enterprise/prove.sh` with a fresh output folder. Inspect the four configs with PStack statechart and `release-view.mjs`. The intact model must finish without a violation. Inspect the shortest failing trace for each of these controls.

* `Broken` allows a link to a draft.
* `CheckTerms` allows a link after the supplier terms change.
* `CheckArchive` allows delivery after approval lapses while the file is being prepared.

On a disposable runner, `verify.sh` runs `check_release_guard.py`. It disables the draft check, terms check and buyer ZIP recheck one at a time in a temporary copy. Each HTTP test must fail at 200 instead of 409 with the corresponding check disabled. Require a passing run on the intact code. Compare `control.log` with the test summary. Reproduce unexpected traces in HTTP tests and fix the code or the abstraction before updating the source map. Keep the invariant intact.
