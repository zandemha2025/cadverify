---
name: verify-rfq-release
description: Check the bounded ScaleCAD supplier package release rule with TLA+, TLC, a negative control and actual PostgreSQL-backed routes after changes to approval, links or downloads.
---

# Check the release rule

A supplier copy can be released only if every record was current and approved at build time and remains eligible at the authorization check. Otherwise buyers can send outdated requirements.

Run `scripts/enterprise/prove.sh` at repository root with Java 11+, curl and shasum. It uses TLC 1.7.4 pinned by SHA-256. An offline run can set TLA2TOOLS to the verified JAR. An invariant violation is required on the control with enforcement disabled. The actual model must have no errors or unfinished states. Read every result with PStack /statechart, using Release.tla with the given config and release-view.mjs. Inspect both the normal and deliberately broken charts. Then run `scripts/enterprise/verify.sh` as documented in verify-scalecad. Neither check substitutes for the other.

## Scope and sync

Last verified source commit: `8c29d4707f09aaa249f02a8f9e5658a99b457d50`. Run `git diff 8c29d4707f09aaa249f02a8f9e5658a99b457d50 -- backend/src/api/rfq_packages.py backend/src/services/{supplier_links,rfq_package_service,cost_decision_service}.py` from a Bash or Zsh shell. Check any changed caller and downstream lookup as well. Update the sync commit after reviewing every covered change and rerunning both checks. Use /maintain-formal-verification-skill to catch drift.

* Init captures the aggregate build outcome in backend/src/services/rfq_package_service.py create_package. The draft bit stays fixed. A change to the required part specifications can also hold the live record.
* ReviewChanges models the aggregate eligibility at the scoped query in require_release. A reapproval timestamp later than creation fails the query. The boolean can toggle more freely in the model than in storage.
* Share, Revoke and ReadLink cover backend/src/services/supplier_links.py create_package_link, revoke_package_link and _public_package. Public detail, ZIP and CAD use that check. Download covers backend/src/api/rfq_packages.py download_rfq_package.
* The bounded model considers one package, two aggregate review flags, link state and a violation flag. A step represents the authorization decision. It does not assume a whole request is atomic. Link activity is an input at lookup. Already running transfers, concurrent revocation between reads, identity, row matching, SQL correctness, other exports and single-record links remain outside the proof.

## File checks outside the model

After authorization, rfq_package_service.py checks each requested source. supplier_links.py also serves individual files. Exercise both paths with `backend/tests/test_rfq_cad_limits.py`. The package can omit a missing or changed file even when a preview showed it was available. Read the resulting ZIP and its manifest. The review model says nothing about file integrity, file size or CAD consent.

## Failure handling

A draft followed by Create link is the shortest negative trace. Reproduce a new trace with the HTTP test. If code permits it, fix the release path. If only the abstraction permits it, document the actual transaction boundary and correct the model. Never drop an invariant to pass. The verify script runs check_release_guard.py on a disposable copy. It removes the require_release call from create_package_link. The API test must fail at 200 versus 409 on the draft link, then pass on the intact source. Inspect control.log and api.log together.
