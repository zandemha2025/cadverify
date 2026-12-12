---
name: verify-rfq-release
description: Verify bounded ScaleCAD supplier release and named delivery with TLC controls and PostgreSQL routes after changes to review, access, replies or downloads.
---

# Verify supplier access

Keep the tests local. Use synthetic fixtures and a disposable PostgreSQL instance. An external release requires separate authority.

## Reproduce the checks

1. Run `scripts/enterprise/prove.sh` at repository root. The script uses Java 11 or newer, curl, and shasum. Set `TLA2TOOLS` to an offline copy of TLC 1.7.4 if needed. The script verifies the file digest. It prints the proof directory.
2. Read the logs in that directory. Both intact models must finish with no errors and no queued states. Each deliberately broken config must violate its invariant.
3. Set `PROOF` to the printed directory. Use PStack statechart to inspect both intact models and all three controls.

```sh
cd "$PROOF"
for cfg in Release Broken NamedRelease CheckIdentity CheckAgain
do
	case "$cfg" in
		Release|Broken) model=Release; view=release ;;
		*) model=NamedRelease; view=named ;;
	esac
	"$HOME/.agents/skills/statechart/scripts/statechart" "$model.tla" --config "$cfg.cfg" \
		--view "$view-view.mjs" --out "$cfg-chart"
done
```

4. Read each `report.md` and `chart.mmd`. Expect exit 1 on broken controls. Charts merge self-transitions and collapse permissions and causes with the same visible outcome.
5. From the repository root, run `scripts/enterprise/verify.sh` as documented in verify-scalecad. Use the API-only argument to isolate the database checks. Browser verification remains separate.

## Source map and bounds

Last reviewed source commit for both models is `9f511567221ec3689328f24bb5afc4a6b74ca6b1`.
Run the following command from a Bash or Zsh shell. Review changed callers, identity checks and data lookups too.
Use maintain-formal-verification-skill to update the model before moving the sync commit.

```sh
git diff 9f511567221ec3689328f24bb5afc4a6b74ca6b1 -- backend/src/api/{rfq_packages,supplier_evidence}.py \
	backend/src/services/{supplier_inbox,supplier_links,rfq_package_service,cost_decision_service,usage_access,usage_reviews}.py
```

### Package release

`Release.tla` checks `NoReleaseWithoutReview`. A package needs approval at build time and current eligibility at each authorization decision.

| Step | Code |
| --- | --- |
| Init | `rfq_package_service.create_package` records the build outcome. A draft stays a draft. |
| ReviewChanges | `rfq_package_service.releasable` and `require_release` recheck decisions, approvals, specs and controlled hashes. |
| Share, Revoke, ReadLink | `supplier_links.create_package_link`, `revoke_package_link` and `_public_package` gate public detail, ZIP and CAD. |
| Download | `api/rfq_packages.download_rfq_package` checks the buyer export. |

The model covers one package, current eligibility, build approval, link state and a violation flag.
Eligibility can toggle more freely than in storage. The invariant checks the authorization decision only.

### Named delivery

`NamedRelease.tla` checks `NamedCurrentOnly`. An active invitation permits only its named recipient and granted rights.
A file requires an additional check after preparation.

| Step | Code |
| --- | --- |
| Init | `supplier_inbox.issue` freezes one approved usage, one contact and one set of rights. Preview is required. |
| Immediate | `supplier_inbox.authorize` checks the recipient. `_verify` evaluates the contact, manifest, permission and current authority. `_scope` projects the permitted estimate. |
| Start | `supplier_inbox.download` calls `authorize` before opening a file. |
| Lapse | `_verify`, `usage_access.require_usage` and `usage_reviews.require_release` check expiry, revocation, contact, revision, issuer grants, approval history, current policy and incident holds. |
| Finish, Refuse | `download` repeats authorization after file preparation. An expired request gets no file. |

The model covers all 16 combinations of ZIP, CAD, price and reply rights on one invitation.
It models one request at a time. The invitation row stays locked through preparation. Only time advances during that step.
Replacement closes the old invitation. The new invitation starts a separate run.
Policy, review, revision, account and operation changes are abstracted as eligibility loss. The models omit pricing, receipt import, SQL correctness, identity-provider behavior, concurrent changes outside locked rows, byte-level redaction, redistribution, single-record links and bytes already released.

## Prove the tests detect broken guards

In a disposable archive only, remove these checks. Rerun the targeted tests, restore the archive and confirm they pass intact.

| Broken config | Shortest trace | Disposable code change and expected failure |
| --- | --- | --- |
| Broken | Draft, create link | Omit `require_release` in `create_package_link`. `test_rfq_release_pg.py` gets 200 instead of 409. |
| CheckIdentity | Open a forwarded invitation | Remove the recipient equality check in `authorize`. `test_named_access_and_independent_revisions` gets 200 instead of 404. |
| CheckAgain | Request a file, expire during preparation, skip the final check | Omit the second `authorize` in `download`. `test_expiry_during_archive_preparation_denies_release` gets 200 instead of 404. |

Replay any new trace through the actual routes. If only the abstraction allows it, correct the model and document the transaction boundary.
Keep the invariants intact.
