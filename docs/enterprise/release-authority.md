# Controlled reviews and supplier delivery

U02 and S08 have local evidence using synthetic organizations and files. A customer must still confirm the classification, reviewers and facility. An authorized outside reviewer must inspect a redacted package before an external pilot.

## What an owner can do

In Organization controls, choose the review seats that require administrators, delegation and approval limits, and whether the grantor and releaser must be independent. Engineering, quality and purchasing each need a different active reviewer. A requirements editor cannot sign the decision. Choosing an independent releaser also excludes previous editors, reviewers and the decision author. A new delegation never inherits its predecessor's signature.

Every controlled use requires a named recipient and facility. To restrict existing files, enter one program per line under **Protected programs**. Matching normalizes Unicode, case and whitespace. The owner must acknowledge retirement of affected links. When the list has entries, a missing program, conflicting identity or mismatched frozen package also blocks public release. Only the signed-in policy owner may change the classification. A background upload cannot erase a conflict. An older client omitting the list preserves it. Clearing the list explicitly allows eligible files to receive new links. Retired IDs stay closed.

For a use that requires lot inspection, enter the lot, specification and whole-order quantity. Recheck after the quality reviewer accepts the evidence. The decision pins the evidence digest. An exception for a smaller quantity cannot clear the order. A changed certificate requires a new calculation and signatures, even after acceptance. Clearing the lot while evidence remains linked creates an unresolved hold. Unrelated lots cannot clear a hold.

A time-limited inspection exception covers the reviewed revision and lot until its deadline. Revoking the inspection reviewer's assignment ends that exception. Giving the same person a new assignment requires a new review. If a process cannot meet the declared service environment, choose a suitable process and recalculate. Hiding the price on the invitation leaves this check in force.

## Review from two tabs

A reviewer can leave a reason unfinished, return to a tab or reconnect. The app reloads the decision, assignments and review history. An unchanged form keeps the text, focus and confirmation. A replacement signature or a new delegation requires a fresh review. The server returns a conflict if the submitted form refers to an earlier signature or assignment. The audit record keeps the prior action.

To reproduce with separate synthetic accounts, use an empty output directory and the project Python environment.

```sh
python scripts/enterprise/workspace_lab.py "$OUT" --only reviewer release-policy supplier
python scripts/enterprise/workspace_lab.py "$OUT" --verify --only reviewer release-policy supplier
```

The [browser case](../../scripts/enterprise/reviewer-browser.mjs) submits an outdated withdrawal, changes a delegation and interrupts a successful save. Repeating the same command must recover one receipt. The [database case](../../backend/tests/test_usages_pg.py) also submits simultaneous changes to the same review. Exactly one succeeds. Legacy clients have narrower checks described in the [formal source map](../../.cursor/skills/verify-rfq-release/SKILL.md#releaseauthority).

## Where the server checks access

| Path | Decision and local evidence |
| --- | --- |
| Controlled use and historical decision | [Review checks](../../backend/tests/test_usages_pg.py) and [authority checks](../../backend/tests/test_release_watch_pg.py) cover concurrent signatures, temporary grants, withdrawal, grant replacement, reviewer conflicts, role loss, prior editors, scope drift and supersession. History remains available to the authorized team. |
| Quality case, recheck and delivery | [Lot tests](../../backend/tests/test_release_quality_pg.py) cover missing and replaced evidence, revision changes, a bounded exception and a release waiting on an uncommitted hold. The test observes PostgreSQL blocking and verifies denial after commit. |
| Anonymous check or price, CAD, quote submission and package | [Program tests](../../backend/tests/test_release_programs_pg.py) exercise the issuer's policy, missing or contradictory classification, old clients, rollback, stale policy forms and an in-progress policy edit. Public views have no standing to approve a controlled use. |
| Reviewed lot and eligible estimate | [Lot tests](../../backend/tests/test_release_quality_pg.py) exercise a live invitation, a second lot, expiry, grant replacement and a process excluded by its service environment. [Cost checks](../../backend/tests/test_usage_price_scope.py) cover restrictions recorded in separate copies of the calculation. |
| Buyer and supplier ZIP, public CAD | [Package tests](../../backend/tests/test_rfq_release_pg.py) cover draft, stale and rebuilt requests. The [render-time checks](../../backend/tests/test_release_programs_pg.py) withdraw approval after the ZIP is built and advance time during file reads. Both paths withhold completed bytes when eligibility ends. |
| Interrupted responses and stale tabs | [Retry cases](../../backend/tests/test_supplier_retry_pg.py) check two simultaneous declines or withdrawals, receipt recovery and a correction arriving before a dispute. A matching receipt never restores access to the closed invitation. A replacement closes the prior request. |
| Named preview, ZIP, line CAD, price, questions and bids | [Access tests](../../backend/tests/test_supplier_access_lifecycle_pg.py) and [receipt checks](../../backend/tests/test_supplier_evidence_pg.py) cover recipient mismatch, forwarding, facility expiry, withdrawal and replacement. The immutable request binds revision, lot size, route, permission set, recipient, expiry, file and approval references. A watermarked PDF and selected fields can be shared without original CAD or internal prices. |
| Internal reports, notifications and email | Signed-in internal exports follow their own access rules. They confer no supplier authority. This flow uses in-app invitations and alerts. It sends no email. Redistribution is a recorded permission. No control can recall a downloaded file. |

### Owner notifications

Direct edits, review withdrawal, supersession and facility suspension create an in-app notice. The worker checks at most 24 due uses per invocation, scheduled once per minute. Concurrent workers skip locked rows. Each successful check schedules the next after five minutes, a failed check retries after one minute. A finding digest suppresses duplicate notices until the loss changes or resolves. The schedule is a polling interval. Backlogs or worker downtime can delay notice, while each release still checks current rights.

### Reproduce locally

Use a disposable PostgreSQL database migrated through `0076_release_monitor` or later. Set `DATABASE_URL` to that instance only. From `backend`, run the checks below.

```sh
python -m pytest -q tests/test_release_watch_pg.py tests/test_release_quality_pg.py \
  tests/test_release_programs_pg.py tests/test_quality_version_pg.py tests/test_usages_pg.py \
  tests/test_supplier_evidence_pg.py tests/test_supplier_access_lifecycle_pg.py tests/test_supplier_retry_pg.py \
  tests/test_rfq_release_pg.py tests/test_supplier_links_pg.py tests/test_quote_back.py
```

Use [the isolated browser setup](commercial-verification.md) from the repository root. Run `node scripts/enterprise/release-policy-browser.mjs` with loopback `APP_URL`, `API_URL` and disposable fixture credentials. It compares anonymous bytes with the uploaded file, saves a multilingual program, tests a stale owner tab and checks that rollback requires a new ID. Run `node scripts/enterprise/supplier-browser.mjs` for the named recipient. Expect a dropped acknowledgement on a replacement, a bid, a withdrawal and a decline. Compare the submission and returned ID on retry. Revoke an invitation while its recipient has a bid form open. A denied send should remove the form and the shared details. Submit a dispute from a stale tab and verify the correction remains available. Advance the browser clock and check both workspaces. The server deadline is tested separately. Review the [formal checks and broken controls](../../.cursor/skills/verify-rfq-release/SKILL.md).

For an upgrade rehearsal, seed a public check and cost row at `0052_catalog_allowance`. Upgrade through 0053 and verify the 30-day end dates. At 0075 create one use with three approvals. Upgrade, downgrade and reapply 0076 in the disposable database. Expect one monitor entry. Protect the declared program, then clear the rule. Both old links should return 410 in each policy version.

A real deployment still needs a customer-administered facility roster, old-link inventory, independent package inspection, observed queue delay at tenant volume and staging tests of revocation with real identity-provider timing. The model and local traffic cover only the tested transitions.
