# ScaleCAD enterprise plan

[Check the 71 work packages](package-verification.md) against the exact revision in hosted CI. Start with [the blank planning form](planning-evidence.md) when supplier numbers are unavailable. Review [engineering coverage](calculation-coverage.md), [access and recovery](trust-verification.md) and [release authority](release-authority.md) before any pilot.

## Original study and sequencing

The December 11, 2026 study used base `26d4cc64`. The findings, estimates and schedule below describe that starting point. Use the [current verification map](../../scripts/enterprise/package_cases.json) for implemented behaviors and open conditions.

**Start with a decision the buyer can check without sharing a price.** Show the planner exactly when stock runs out, which approval is missing, or how many machine minutes a launch needs. Let a buyer add a single past order privately when they are ready. Leave savings and accuracy blank until comparable evidence exists.

This is a plan for two hypothetical buyers. Neither company supplied data, endorsed a workflow or agreed to a pilot. The study ran locally. Both examples use invented inputs. The immediate budget is **$0 in new purchases** with an existing developer machine. Time, independent review, enterprise licenses, assurance and customer infrastructure have real costs. Do not buy data or a sandbox to start.

## Two decisions we can demonstrate now

| Buyer scenario | What the rehearsal found | What a planner should do |
| --- | --- | --- |
| [Aramco-like noncritical spare](aramco.md) | A late receipt hides a one-unit shortage on day 10. Two jobs exceed mill capacity by 120 minutes and staffed time by 20. One facility's approval expired and the other covers the wrong commodity. | Hold both sites. Show the first shortage, request qualification and try a different calendar. A label holder is the limit of this exercise. No operational equipment release. |
| [Nike-like footwear inspection tooling](nike.md) | For 180 good pairs at 90% yield, rounding each size separately takes 201 cycles. With 390 minutes free, refurbishing is 162 minutes short and replacement is 42 short. Both exceed the target. | Hold both options. Rerun with more capacity and a changed budget independently. A faster tool can still cost too much. Require a first article before a factory transfer. |

Run from the repository root with Python 3. The [inputs](../../scripts/enterprise/scenarios.json) and [expected results](scenario-results.json) are portable. The [calculator](../../scripts/enterprise/lab.py) runs outside the application. It exercises arithmetic and decision rules. The [industrial](industrial-verification.md) and [footwear](footwear-verification.md) browser checks cover subsequent work in the application.

```sh
python3 scripts/enterprise/lab.py | diff -u docs/enterprise/scenario-results.json -
python3 -m unittest discover -s scripts/enterprise -p 'test_*.py'
```

## What changed in the original study

| Area | Local result and evidence | Remaining condition |
| --- | --- | --- |
| Supplier consent | The [buyer dialog](../../frontend/src/components/v4/share/share-dialog.tsx) starts with CAD and internal cost off. The browser checked both toggles and the outgoing request. | Check the full signed-in shell, file permissions, link expiry and an actual revoke in staging. A shared link still confers access. |
| Supplier prices | [Quote handling](../../backend/src/services/quote_back.py) freezes the request and requires a quantity and process. A reply stays unverified. The old path could turn 1,200 five-axis parts into 100 three-axis parts. | Reissue old links for replies. Review old fitted rates and historical price evidence before trusting prior results. No automatic repricing. |
| Package approval | [Release checks](../../backend/src/services/rfq_package_service.py) apply at creation of a public link, public reads and downloads, and buyer ZIP download. A changed or unapproved line holds the package. Revocation remains available. | Existing packages can become unavailable. Rebuild after review. Exercise concurrent changes and replace obsolete assumptions in the optional browser matrix. |
| Weldment costing | [Calculation](../../backend/src/costing/weldment.py) separates setup, material, unit and batch prices. The synthetic order shows $35.38 each and $353.82 for ten from unrounded amounts. | Expose omissions such as edge preparation and finishing. Collect comparable jobs and a fabrication review before accuracy claims. |
| Pressure screening | The [stored-part screen](../../frontend/src/components/v4/part/pressure-screen.tsx) requires explicit inputs and retained geometry. The local cylinder case exercises a screening calculation. | Remain unreviewed. No operating limit, code compliance, equipment approval or safety decision. E06 requires external engineering authority. |
| Reused geometry | [Context API](../../backend/src/api/part_context.py) rejects unsupported scope and the UI warns about moving a part. The offline exercise keeps two uses separate. | **Partial.** The initial app kept one context per organization and mesh. [I01](usage-transition.md) follows the move to independent histories. |
| Public STEP benchmark | [NIST FTC 06](nist.md) exposed a macOS worker timing failure. The corrected worker returned watertight AP203 and AP242 meshes. | **Local recovery only.** Replay in the deployment image, check annotations separately and add unseen parts before broadening support. |

The [local verification record](verification.md) shows what passed, what failed and the limits of each test. The [study protocol](workflow.md) and [decision log](decisions.tsv) explain the method.

## First ten working days

This proposed sequence assumes one implementer and short reviews by the named specialists. Each day produces an artifact or failing test. Large changes continue behind gates. Waiting for a buyer never blocks the local work.

| Day | Lead and task | Required result by the checkpoint |
| --- | --- | --- |
| 1 | Release engineer. Freeze baseline, diff, browser receipts and previous build. Inventory affected shares, packages and training sources on a disposable restored copy. | Report counts by eligible, held and unknown. No writes to production. Give support a reissue and rebuild script in plain language. |
| 2 | QA. Port the [optional package matrix](../../scripts/e2e/compare-rfq-key-golden-matrix.mjs) to draft, fresh approval, expired approval, revoke and rebuild. Exercise v4 and the legacy entry point. | A held download is denied in both clients and directly. The allowed supplier archive excludes internal approval notes. Capture denial and success on a signed-in staging session. |
| 3 | Geometry engineer. Start E01 and E02 on the deployment image. Record which native stage exits and the fate of the next valid part. | Hash-pinned red case plus recovery check. Isolate failure, preserve the original file and decline affected estimates if unresolved. |
| 4 | Cost engineer. Start E03, E05 and E07. Reconcile the ten-unit frame, a single part and a repeated setup with a hand worksheet. | Match unrounded totals and exclusions. Identify any historical fit touched by anonymous replies and disable suspect versions before reuse. |
| 5 | Platform owner. Start S01. Map every CAD copy, outbound destination, backup, key and operator. Sign the I01 identity examples with product. | Unknown locations prevent sensitive use. A repeated file at two sites has one design and two usage IDs in a fixture. |
| 6 | Backend. Add I01 tables and constraints in a disposable database. Exercise one unambiguous historical row, a conflict and a deletion. | Reconcile counts and ownership. Quarantine ambiguity. Prove rollback before enabling any new writer. |
| 7 | Integration engineer. Implement I02 staging for product, stock and quote CSVs. Add source IDs, checksums and row errors. | Unchanged replay has zero effects. A late revision cannot overwrite a newer one. A failed batch can be corrected and replayed. |
| 8 | Product and QA. Prototype U01 and U02 with site switching, missing evidence and a restricted user. Use S02 to define the server checks. | Switching site changes the decision and scope. An unauthorized person cannot see or approve it. Record keyboard, narrow and long-text cases under U09. |
| 9 | Planner and tooling owner. Replay A01 and N01, one impossible option and one feasible counterexample each. | Show the first blocking constraint, the next action, and the result after changing just that constraint. Record every assumption. |
| 10 | Release owner and independent reviewer. Review the evidence ledger, restore drill, open failures and proposed rollout. | Decide separately on the corrective patch, synthetic demonstration and restricted pilot. Keep a written hold with owner and next test for every missing receipt. |

## Delivery order after the first checks

The ranges below are planning windows for parallel streams. They are neither a quote nor a production date. With one developer, finish one dependency chain at a time. The roles describe responsibilities. The same person can cover several roles except where an independent decision is required.

| Sequence | Work and dependency | Decision to advance |
| --- | --- | --- |
| Weeks 1–2 | Local corrective changes, verification and release rehearsal. Start [engineering evidence E01–E07](evidence.md) and [security S01](trust.md). | Ship only reviewed fixes that pass the release checks below. Keep unsupported processes and files on hold. |
| Weeks 2–5 | [Design identity and import I01–I02](integrations.md), access and identity S02–S03, [workspace and approval U01–U02](product.md). Start S04–S07 on synthetic infrastructure. | The same drawing supports two independently approved uses. A revoked identity loses access. Replay, export, retention and scoped search agree. |
| Weeks 4–8 | File adapters I03, I06–I08 and one of I04 or I05. Qualify I09 separately. Deliver U03–U06, U08 and U09 per view. Run E03–E05. | Reconcile a frozen end-to-end manifest against source totals. A buyer can dispute a number, correct it and inspect the history. |
| Weeks 5–10 | [Procurement and evaluation Q01–Q05](quotes.md) with S08, followed by S09–S11. Plan capacity and options P01–P02. | Rehearse named supplier access, recovery, incident and overload. Keep all real-price claims off until the study clears its independent gate. |
| Weeks 7–12 | Build one synthetic vertical slice first. Default to N01–N06 for inspection tooling. In parallel when staffed, run A01–A08 and A11 for noncritical spares. | Both pilots must explain refusal, repair one failed input and preserve the original result. Choose the first real pilot by available buyer sponsorship and permitted data. |
| After the foundation passes | Complete N07–N09, A09–A10 and A12 in scope. Add portfolio P03–P07 and executive view U07 only after the required imports. Decide S12 for each buyer and location. | Require a signed scope and a successful exit rehearsal before receiving restricted data. Validate each additional process and site independently. |
| Buyer-dependent | I10 write-back, E06 pressure review, named-source connectivity, external assessments and blind calibration all have separate approvals. | Keep read-only or disabled until the system owner signs the exact action and test evidence. Do not infer approval from pilot success. |

## How to proceed with zero supplier contacts

1. **To start** use [public and generated inputs](evidence.md) on a disposable runner. Compare time, capacity, assumed rates, break-even price and missing evidence. Leave verified price and realized savings empty.
2. **When a buyer becomes available** offer a private replay of one completed, low-risk order. Their analyst keeps vendor names and the original order. Freeze the prediction before revealing the outcome. A single result can diagnose a miss. It cannot validate a process family.
3. **When enough independent evidence exists** run the [blind evaluation](quotes.md). Keep permission, source, part revision, quantity break, currency and commercial terms attached. Segregate development, calibration and holdout sets. If evidence is unavailable, keep selling the workflow only.
4. **Spend only against a confirmed blocker.** Use the existing hosted checks for isolated public fixtures. Price a buyer-controlled environment, commercial connector, independent engineer or audit after a sponsor identifies a specific requirement. No buyer data goes into a coding assistant by default.

## Release and rollback

- **Before merging** run the [proof and browser checks](verification.md), existing CI, signed-in acceptance and the updated archive matrix. Review changed API responses and old links. Send no external invitations during rehearsal. Test simultaneous change, approval, revocation and download at the authorization boundary.
- **Before deployment** record the web, API and worker revisions and configuration together. Test a restored snapshot and a compatible previous build. Confirm evidence exclusions and unresolved rows. Publish a release note on sharing defaults, reissue, changed totals, unavailable drafts and pressure limitations.
- **At rollout** use an internal tenant first. Compare denied and successful exports, receipt counts, unexpected cost deltas, native exits, queue age and error rates to the frozen baseline. A wrong recipient, stale export, cross-tenant result, false approval or contamination of validated prices stops the rollout immediately.
- **On failure** pause the affected path, revoke relevant links and preserve minimal audit evidence. Restore compatible services only if they retain the release protections. Otherwise keep outbound access paused and roll forward. Reconcile written receipts and retry work before reopening. Require an independent rerun of the failed case.
- **For a restricted buyer** obtain the named security, operations, engineering, procurement and data-owner decisions in [S12](trust.md). A public demo, company logo, browser success or formal model is insufficient evidence for a contract.
