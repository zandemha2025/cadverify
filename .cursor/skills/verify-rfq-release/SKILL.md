---
name: verify-rfq-release
description: Check ScaleCAD review authority, named delivery and anonymous release against bounded TLC models, counterexamples and real PostgreSQL routes.
---

# Verify supplier access

Use disposable data on a hosted runner. Keep invitation IDs, cookies and public links out of retained screenshots. These checks confer no authority to contact a supplier or publish a package.

## Reproduce

1. At the repository root run `scripts/enterprise/prove.sh`. It checks the digest of TLC 1.7.4. Set `TLA2TOOLS` to an offline copy or use the default Java 11+, curl and shasum setup.
2. In the printed evidence directory, read `fixed.log`, `named.log` and `authority.log`. Require no errors and an empty queue in all three. Each of the nineteen broken configurations for those three models must violate its own invariant.
3. Set `PROOF` to that directory. Generate the charts with PStack statechart.

```sh
cd "$PROOF"
for cfg in Release Broken CheckTerms RetireLink CheckArchive NamedRelease CheckIdentity CheckAgain CheckDuplicate CheckTarget CheckSlot \
  ReleaseAuthority CheckReviewer CheckIssuer CheckCurrent CheckEvidence CheckPractice CheckSeen CheckGrant CheckRoute CheckExpiry CheckBinding
do
  case "$cfg" in
    Release|Broken|CheckTerms|RetireLink|CheckArchive) model=Release; view=release ;;
    NamedRelease|CheckIdentity|CheckAgain|CheckDuplicate|CheckTarget|CheckSlot) model=NamedRelease; view=named ;;
    *) model=ReleaseAuthority; view=authority ;;
  esac
  "$HOME/.agents/skills/statechart/scripts/statechart" "$model.tla" --config "$cfg.cfg" \
    --view "$view-view.mjs" --out "$cfg-chart"
done
```

4. Check each `report.md` and `chart.mmd`. Broken configurations exit 1. Charts merge self-transitions. The broken reviewer model exceeds the chart budget, so inspect its shortest trace.
5. Run the API and signed browser journeys in [the release record](../../../docs/enterprise/release-authority.md). Also run `python -m pytest -q tests/test_import_practice_pg.py` from `backend` against the disposable database. This includes a previously published inspection, three approvals and a separate issuer. Preserve failed attempts. Repeat the negative controls below in a separate archive.

## Source map and limits

Last reviewed source is `4b9677b7b6d28859dd9c393524ae7a177b515bb5`. Use maintain-formal-verification-skill before advancing this revision. Review the callers, grants and projections as well as the final download checks.

```sh
git diff 4b9677b7b6d28859dd9c393524ae7a177b515bb5 -- \
  backend/src/api/{cost_decisions,rfq_packages,supplier_evidence,tenant_controls,usages}.py \
  backend/src/imports/{contracts,parse,practice,samples,service,quality,reconcile}.py backend/src/config/production.py \
  backend/src/costing/{price_scope,route_scope}.py \
  backend/src/services/{supplier_inbox,supplier_links,rfq_package_service,share_links,share_service,quote_back}.py \
  backend/src/services/{release_programs,tenant_controls,part_context_service,part_signature_service}.py \
  backend/src/services/{cost_decision_service,signoff_service}.py \
  scripts/enterprise/{Release.tla,Release.cfg,release-view.mjs,NamedRelease.tla,NamedRelease.cfg,named-view.mjs,ReleaseAuthority.tla,ReleaseAuthority.cfg,authority-view.mjs,prove.sh,chart-release.sh,verify.sh,check_release_guard.py} \
  backend/tests/test_supplier_decision_basis.py scripts/e2e/cost-governance-draft-validation.mjs \
  backend/src/services/{usage_access,usage_service,usage_reviews,quality}.py backend/src/jobs/release_tasks.py
```

### Release

A request from an open workspace tab needs the two review timestamps from the displayed record. Both can be null on a new decision. The API returns 409 with `decision_review_required` when the tab sends no review. A stale pair fails under the record lock with `decision_changed`. A rejected write leaves the release state unchanged. The model starts from the saved decision. It does not check browser requests. Use `test_supplier_decision_basis.py` and the hosted order journey for this boundary. Clients outside a bound browser session can still omit the review.

`NoReleaseWithoutReview` covers one package, one short ID and the buyer archive. Review eligibility and agreement with the signed supplier terms may change independently during archive preparation. The active program rule remains stable under the transaction lock. A fresh ID starts a separate run.

| Step | Implementation |
| --- | --- |
| Init, ReviewChanges | `rfq_package_service.create_package` freezes the build. `releasable` checks current approvals, dates, instructions and controlled hashes. |
| TermsChange | `rfq_package_service._terms_match` calls `signoff_service.supplier_basis_matches` at build and release. For a supplier outcome the signed quantity, price and source must match. An absent price requires an explicit unpriced choice. |
| Share, Revoke, ReadLink | `supplier_links.create_package_link`, `revoke_package_link` and `_public_package` gate detail, ZIP and CAD. |
| Protect, RollBack | `tenant_controls.change` and `release_programs.retire_links` close affected IDs. Removing rules leaves those IDs closed. |
| StartArchive, FinishArchive, WithholdArchive | `api.rfq_packages.download_rfq_package` repeats ownership and review checks after rendering. |

Before a build, the review forms send the decision and approval timestamps through `api.cost_decisions`. After locking the inputs, `cost_decision_service._require_same_review` rejects a different pair with 409. Older callers can omit that pair. The model starts at the frozen build and makes no claim about concurrent edits in those forms.

The terms check is one Boolean. Verify lot arithmetic separately in `test_supplier_decision_basis.py`. Equivalent units from the same source leave the original signed lot intact. Compare internal and supplier copies in `test_cost_pdf_unicode.py`. Exercise a price change during buyer and public archive generation in `test_rfq_release_pg.py`.

### NamedRelease

`NamedCurrentOnly` covers the 16 combinations of ZIP, CAD, price and reply rights on a single invitation. Preview is required. Only time advances while a locked invitation prepares a file. The model tracks one competing request for the same facility contact and use after revocation. Each new invitation’s own access checks start a separate run. The model treats a closure as one operation and models the target bid and retry identity as Boolean matches. It does not simulate multiple bid versions or calculate a digest.

| Step | Implementation |
| --- | --- |
| Init, Immediate | `supplier_inbox.issue` freezes one usage, recipient and facility. `authorize`, `_verify` and `_scope` bind identity, permission, manifest and current authority. |
| Lapse | `usage_access.require_usage`, `usage_reviews.require_release` and `_verify` recheck policy, issuer, account, contact, expiry, revision, approvals and evidence. |
| Fresh, Renew | `_prepare` serializes the issuance path per organization, recipient, facility and usage. `preview` and `issue` call `_require_current_slot`. An identical active request can recover its original receipt. An older request cannot replace a different current one. Check concurrent behavior in PostgreSQL separately. |
| Close | `respond` permits a decline before the first bid or a withdrawal against the current bid. The compatibility path accepts an omitted target only for an uncorrected bid. Disputes use the same target test on the buyer route. |
| Replay | `authorize` and `_verify` require the same named actor and invitation, key and body, including the submitted bid identifier. They recheck live authority. `respond` returns the original receipt. All new actions, file reads and previews remain closed. |
| Start, Finish, Refuse | `supplier_inbox.download` checks permission both before and after preparation. |

### ReleaseAuthority

`IndependentAndCurrent` covers a strict independent issuer, one previous editor, three candidate reviewers and three seats on one decision. A run starts with one eligible or excluded route. Zero matches or multiple matches count as excluded. A complete chain can lose one condition. If the inspection reviewer loses access, the same person may receive a new assignment in a second step. A new chain starts another run.

| Step | Implementation |
| --- | --- |
| Init | `costing.price_scope.scoped_estimates` carries exclusions across copies of one selection. `usage_reviews._route_hold` checks that exactly one eligible, priced estimate covers the process and quantity. Reviewers can still sign the current snapshot. Three reviews cannot clear the hold. |
| Approve | `usage_reviews.review` excludes contributors and enforces distinct actors. `_live_reviewers` and `_evaluate` match the grant to the actor, seat and usage. |
| Change | `ReviewForm` sends the displayed assignment and review ID. `usages.Review` validates the pair. `usage_reviews.review` compares both values with the current seat before recording a change. |
| Lapse | `_evaluate` checks revision, expiry, authority and policy. `quality.release_assessments` and `_quality_hold` compare the live lot and signed evidence. |
| ExpireDeviation | `imports.quality.quality_holds` checks the deviation deadline through `imports.contracts.effective`. At the deadline, the failed inspection blocks the lot again. |
| Lapse, Regrant | `services.quality._imports_held` compares the signed row, parent revision and grant IDs with current records. A new assignment for the same reviewer cannot revive the old review. |
| LeaveSandbox | `imports.practice.is_example` identifies marked examples and the old `local-YYYY-MM-DD` cursor. `quality._evidence` reads both the active file and the original inspection event. `_inspection` and `_describe` hold the lot when local practice is disabled. The same three signatures then fail `usage_reviews.require_release`. |
| Release, Held | `require_release` rechecks the chain and the issuer's independence. `jobs.release_tasks` alerts the owner separately. |

A replacement decision or expired approval can leave a historical price on the screen. Only `usage_reviews.history` passes archived revisions to `_verified_requirements`. Neither a new review nor `require_release` can use the historical price. The model covers loss of authority through Lapse. Run [the price tests](../../../backend/tests/test_usage_price_scope.py) for revision lookup, historical display and recalculation.

The Change step models the current browser form after three approvals. The service also accepts legacy requests without either ID for a first review, a first withdrawal by its original reviewer, or a new review after expiry or withdrawal under the same assignment. The model makes no claim about those requests. Exercise them in [the signed review test](../../../backend/tests/test_usages_pg.py).

LeaveSandbox assumes a practice inspection for the signed lot. It models one switch out of the sandbox with the original inspection and approvals intact. The database tests separately check a legacy file, an earlier event reused by a later file and an ordinary inspection that stays eligible. No test authenticates the contents of an independently supplied file. Unmarked records with a changed cursor cannot establish whether someone copied practice data.

The inspection model assumes a single exact parent and a single independently approved deviation. The time transition represents the first invalid instant. Other lots, overlapping events, eligibility arithmetic and the order of simultaneous edits require separate tests. Use `test_release_quality_pg.py` to exercise preview, sibling lots, named file delivery and bids.

The models omit SQL implementation, exact time, access outside locked rows, notifications, pricing, single-record links, provider identity, byte-level redaction, redistribution and recall. Test these boundaries separately. A counterexample must also be tried against the real route or service.

## Broken controls

In an isolated archive disable one guard at a time. Require the indicated test to fail for the stated reason. Restore the archive and rerun all cases intact.

| Configuration | Shortest trace | Code change and regression |
| --- | --- | --- |
| Broken | Draft, share | Remove `require_release` from `create_package_link`. `test_draft_and_live_review_gate_every_supplier_download` gets 200. |
| CheckTerms | Terms change, share | Skip the supplier basis check. `test_only_the_signed_supplier_order_can_leave_the_workspace` must catch a successful share of the wrong quantity. |
| RetireLink | Share, protect, roll back, read | Omit `retire_links` on profile change. `test_program_activation_closes_affected_anonymous_links_even_after_rollback` finds no retirement. |
| CheckArchive | Render, lapse, release | Omit the buyer's second check. `test_approval_withdrawn_during_zip_preparation_holds_even_completed_archive[buyer]` gets 200. |
| CheckIdentity | Forward, open | Remove recipient equality in `authorize`. `test_named_access_and_independent_revisions` gets 200. |
| CheckAgain | Request, expire, release | Skip the second `authorize` in `download`. `test_expiry_during_archive_preparation_denies_release` gets 200. |
| CheckDuplicate | Close, retry with changes | Skip `previous.body` comparison in `_verify`. `test_terminal_action_can_recover_only_its_own_acknowledgement[decline]` exposes a 409 conflict to a different command on a closed request. Expect 404. |
| CheckTarget | Close the wrong bid | Skip the `expected_offer_id` comparison in `respond`. `test_late_or_legacy_action_cannot_target_a_correction[withdraw]` closes a corrected bid from a stale tab. |
| CheckSlot | Revoke, issue again, renew old | Skip the other invitation check in `_require_current_slot`. `test_renewal_of_older_revoked_request_cannot_fork_an_active_invitation` now permits a second preview. The concurrent HTTP test also submits both commands. |
| CheckReviewer | Conflicted approval | Skip the other-seat conflict check. `test_overlapping_seat_assignments_do_not_allow_two_signatures_by_one_reviewer` accepts a second signature. |
| CheckIssuer | Three approvals, conflicted issuer | Ignore earlier editors in `require_release`. `test_previous_editor_cannot_release_when_policy_requires_independence` accepts that issuer. |
| CheckCurrent | Three approvals, authority loss, release | Skip the live grant’s actor and seat checks in `usage_reviews._evaluate`. `test_legacy_record_drift_cannot_reassign_a_signed_scope_or_seat[delegation]` accepts a different seat's grant. |
| CheckEvidence | Three approvals, evidence loss, release | Ignore the quality hold in evaluation. `test_certificate_disappears_without_editing_requirements` leaves the decision eligible. |
| CheckPractice | Three approvals, leave the sandbox, release | In `quality._inspection`, replace the example detection expression with `False`. `test_published_inspection_rechecked_when_leaving_the_lab[practice]` then authorizes the independent issuer instead of returning 409. Repeat for `old_example` and `old_event`. The `ordinary` control must remain eligible. |
| CheckSeen | Three approvals, edit using an old signature | The bounded counterexample accepts a change from the earlier form. `test_review_pins_its_current_delegation_and_the_last_event` expects a conflict and only one accepted concurrent edit. |
| CheckGrant | Three approvals, edit from a previous assignment | The model accepts an outdated form after reassignment. The same PostgreSQL case verifies that the replacement delegation signs explicitly. |
| CheckRoute | Excluded estimate, three approvals, release | Ignore the environment exclusion in `_route_hold`. `test_three_approvals_cannot_override_a_declared_environment_exclusion` detects a price and `test_environment_excluded_estimate_cannot_authorize_an_unpriced_invitation` checks both invitation routes. |
| CheckExpiry | Three approvals, deviation expires, release | Ignore the deadline in `quality_holds`. `test_deviation_covers_only_the_reviewed_parent_revision` must catch acceptance at the deadline. Run the expired case in `test_imported_deviation_lapse_closes_signed_supplier_package_for_its_lot` with both live time checks active. |
| CheckBinding | Three approvals, revoke, reassign, release | Ignore grant equality in `_imports_held`. The same service test must detect the reissued assignment, and the regranted PostgreSQL case must refuse the old package. |

As a separate HTTP control, omit the last `_public_package` call in `package_zip`. `test_expiry_during_public_file_preparation_never_returns_bytes[package]` must catch the 200 response.

## Single records outside the model

`supplier_links.review_matches` compares the saved link stamp with its decision. Older links can lack a stamp. `api.cost_decisions._review_patch` returns the saved link state after a change. Exercise the recipient, the buyer and a second unaffected record in [test_supplier_links_pg.py](../../../backend/tests/test_supplier_links_pg.py). Check the [signed browser journeys](../verify-scalecad/features/share.md#changing-a-shared-decision) separately from package links.

## File checks outside the model

After authorization, rfq_package_service.py checks each requested source. supplier_links.py also serves individual files. Exercise both paths with `backend/tests/test_rfq_cad_limits.py`. The package can omit a missing or changed file even when a preview showed it was available. Read the resulting ZIP and its manifest. The review model says nothing about file integrity, file size or CAD consent.

On a disposable runner, `verify.sh` runs `check_release_guard.py`. It disables the draft check, supplier terms check and buyer ZIP recheck one at a time in a temporary copy. Each HTTP test must detect a 200 response where it requires 409. Read `control.log` and require a passing run on the intact source in `api.log`.
