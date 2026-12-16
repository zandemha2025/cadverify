# What the two industry exercises prove

Use the [isolated workshop](planning-evidence.md#workshop-setup) and open **Decisions → Planning** in its disposable organization. [Try both examples without a supplier quote](planning-evidence.md#try-both-examples-without-a-supplier-quote). For a larger case, open **Reconcile inventory and four routes** or **Check paired demand and weekly capacity**. Change a single assumption, run again and compare the results. A preview creates no scenario. Saving writes an internal version. No step contacts a supplier, reserves real capacity, changes stock, authorizes a release or posts a saving.

These exercises use fictional inputs. The [spare-parts proposal](aramco.md) and [fixture proposal](nike.md) do not establish a customer relationship. A matching measurement or reported qualification can support a simulated comparison. The customer still has to confirm scope, supplier access, supporting records, location and authority.

## Check four exports for one spare

In a disposable workspace, open planning for a noncritical label holder with drawing B and ten pieces. Open **Reconcile inventory and four routes**. Choose **Match part reference**. The exercise copies the part identity, checks the duty and drawing and clears the sample supplier price. No supplier contact is necessary.

1. Compare **Imported usable pieces** with **Scenario opening pieces**. In the pilot both are four. The planning movements remain invented. Inspect **Source versions** for the mapping, drawing, time limits and snapshot hash. Four exports contribute nine directly linked records and one dependency. A missing export, unknown stock status, different pack or conflicting currency needs investigation.
2. Open the order line. Six receipts less two reversals leave four received and six outstanding. The pilot initially has no invoice. Compare each later invoice at the order rate for the billed quantity, excluding tax. Import administrators can inspect amounts in the original export. Planning shows the comparison and line fingerprint without prices, supplier names or order identifiers.
3. Save the run. Have three different accounts record simulation reviews in engineering, quality and sourcing. Download **Review packet**. The preparer cannot review it. The controlled part and internal scenario have separate reviews.
4. The local exercise adds a four-piece invoice at $9.26 against a $9.25 order rate. Inspect the changed snapshot in Planning. The original packet now returns HTTP 409. Run again to see the discrepancy. Save the new version, correct the invoice in the source export and repeat. The third version requires fresh reviews. A rate match establishes neither payment nor a saving.

The [source controls](../../backend/src/imports/lineage.py) check directly linked lines within a published snapshot. The [comparison](../../backend/src/planning/pilot.py) shows up to 100 order lines and withholds the aggregate quantity beyond that limit. The [tests](../../backend/tests/test_planning_pilot_sources.py) include offsetting price errors, an absent invoice, insufficient receipts and a file with inventory only. For older snapshots without these controls, publish a new complete export with a fresh cursor before using this comparison.

## Compare a returned fixture file

Open **Reconcile duplicate invoices and rejects**. For a linked fixture, check the site, process, drawing and pair count before choosing **Match part reference**. A private simulation can use its own identifier instead. Under **Prepare a frozen estimate**, enter order line `00042`, choose **refurbish** and select **Run estimate**. The draft clears the illustrative invoices. Save the estimate before adding returned records.

1. Choose **Download practice CSV**. Keep the leading zeros and use one invoice per distinct production and inspection record. Fill the site, fixture, revision, order line and use version from the saved comparison. Use purchasing for the final USD amount, production for start times and inspection for accepted pairs and rejected pieces. Dates need a UTC offset. The template contains invented events.
2. Leave `final_cost` blank and use **Compare returned file**. The comparison retains 180 accepted pairs and shows the cost and error as unknown. Save a new version. Anyone authorized to read that scenario can see its saved CSV. Use fictional records only.
3. Try $271.80, repeat that invoice and include a different invoice for drawing A. One invoice matches. The extra copy counts once as a duplicate. The mismatched invoice stays excluded. Against the frozen $270.00 for 180 pairs the overrun is $1.80, or one cent per accepted pair. A cost with three decimal places fails before saving.
4. Replace the entire CSV with the corrected $270.00 line. Save and review that version. The difference is zero. Verify the earlier version still replays and its obsolete packet stays unavailable. A preview alone does not replace saved work.

The [file reader](../../frontend/src/components/v4/decisions/plan-files.ts) preserves the UTF-8 bytes, including a byte order mark. Keep the header, at most 1,000 data rows and at most 500,000 bytes. The [signed tests](../../backend/tests/test_planning_pilot_pg.py) reject changes to the original inputs, result digest, file hash and scenario scope. The [invoice tests](../../backend/tests/test_planning_pilot.py) cover disjoint splits, conflicts, repeated receipts, cancellations, missing prices and late shipments. No amount becomes a measured saving. The exercise does not independently verify an invoice, the date of a prediction or a factory qualification.

## Reproduce the checks

The [interactive examples](../../frontend/src/components/v4/decisions/plan-guide.tsx) send edits to the same preview endpoint as manual input. The [starter tests](../../backend/tests/test_planning_starters.py) check shift length, inspection windows, yield, extra charges and absent prices. The [browser driver](../../scripts/enterprise/planning-guide-browser.mjs) also delays a real preview and checks that its response cannot overwrite a later edit.

Follow the [planning setup](planning-evidence.md#inspect-and-edit-a-request). The [calculation tests](../../backend/tests/test_planning_engine.py), [acceptance cases](../../backend/tests/test_planning_acceptance.py), [sector tests](../../backend/tests/test_planning_industry.py), [decision tests](../../backend/tests/test_planning_decisions.py), [signed scenario tests](../../backend/tests/test_planning_api_pg.py) and [synchronized source test](../../backend/tests/test_planning_exchange_pg.py) run in the disposable database suite.

```sh
PYTHON="$PWD/backend/.venv/bin/python" scripts/enterprise/planning_verify.sh --runs 21
node --test frontend/src/components/v4/decisions/{simulation,plan-files}.test.ts
```

For the browser runs, use the [local signed-in setup](../../.cursor/skills/verify-scalecad/SKILL.md#signed-in-browser) and a V4 production build on loopback. Set `APP_URL`, `API_URL`, `DATABASE_URL` and the absolute path to `PYTHON`. Each driver creates fresh synthetic accounts. Read its `results.json`, screenshots and any failure before interpreting the result.

```sh
for driver in planning-guide-browser planning-browser planning-portfolio-browser planning-transfer-browser planning-timing
do
  out=$(mktemp -d)
  echo "$driver → $out"
  E2E_ARTIFACT_DIR="$out" node "scripts/enterprise/$driver.mjs" || exit 1
done
```

The [planning driver](../../scripts/enterprise/planning-browser.mjs) changes all eight examples. The [transfer driver](../../scripts/enterprise/planning-transfer-browser.mjs) checks the review controls with separate authenticated people represented by scripted accounts. The [timing driver](../../scripts/enterprise/planning-timing.mjs) verifies the exact visible list after a revision change. The [portfolio driver](../../scripts/enterprise/planning-portfolio-browser.mjs) exercises the [100-order reconciliation](planning-evidence.md#reconciliation-and-timing-receipt). These scripted trials provide no independent human acceptance or accessibility assessment.

The [signed pilot driver](../../scripts/enterprise/pilot-browser.mjs) supplies the two linked uses and all four exports above. Use the disposable workspace lab with its local import sandbox enabled and full Playwright Chromium for native zoom. After configuring the loopback variables above, run the driver with an empty output directory.

```sh
out=$(mktemp -d)
E2E_ARTIFACT_DIR="$out" node scripts/enterprise/pilot-browser.mjs
echo "$out/results.json"
```

The local run passed 144 checks, including denial of self-review, withdrawal of prior review authority, exact file hashes, correction and signed packet download. Inspect `paired-exports.png`, `linked-zoom.png`, `retired-review.png`, `order-variance.png`, `cost-precision.png`, `no-price.png`, `returned-records.png`, `returned-narrow.png` and `reconciled.png` beside the result.

## Noncritical spare

The [spares engine](../../backend/src/planning/spares.py) owns the dates, stock, supply alternatives and eligibility. The [financial breakdown](../../backend/src/planning/finance.py) keeps the evidence for local origin and inventory exposure separate from portfolio costs.

| Case | What to test and observe | Boundary |
| --- | --- | --- |
| A01 | `test_one_source_and_one_use_per_limit` adds conflicting duty data at the same occurrence. The server withholds the threshold and eligible plants. The signed packet route denies an excluded scope and the preview withholds replenishment suggestions. | Only the allowlisted noncritical label-holder trial is in scope. Pressure, lifting, safety and unknown duties stay out. |
| A02 | `test_synchronized_local_packet_and_superseded_drawing` maps source IDs to one usage and version. The transfer driver creates two independent uses of one mesh. Replaying the same staged rows applies zero changes. Changing only the program, occurrence or variant invalidates the linked comparison. | Matching filenames grant no authority. A buyer needs to validate the actual source mappings. |
| A03 | Edit the tolerance in the synchronized test. The old record remains readable with historical reviews, its packet returns 409 and the new version needs new reviews. The expanded baseline digest covers drawing, use, geometry, inspection, instructions, specification and BOM. | Each new comparison needs a released source baseline. |
| A04 | `test_synchronized_spare_records_and_single_source_removal` counts the repeated issue once. Four available pieces fall to minus one on day 10 and return to zero on day 12. The late receipt and first shortfall both remain visible. The location, reversal and missing-period cases test reconciliation. | Demand history and actual lead-time distributions are unavailable. |
| A05 | `test_each_inspection_requirement_needs_valid_dated_evidence` varies unit, reviewer, date, site and result. In the browser, 30,051 micrometres exceeds the 30,050 limit by one. The lot stays held. Removing reviewer independence in a disposable copy fails the preparer test. | The [quality workflow](quality-evidence.md) needs independently verified documents and measurement methods. No material or duty rating follows. |
| A06 | `test_dated_facility_release_and_alternative_horizon` suspends Y on the proposed release day. A previously in-scope site drops out. Wrong commodity, expiry and aliases with conflicting status or a dated suspension also block. | The fictional classification and dates cannot establish plant approval. |
| A07 | Remove Y, then restore it. Arrival changes from unknown to one elapsed day in the fixture. `test_dated_transport_and_site_eligibility_control_the_comparison` removes a mill slot and then sets an unknown outside queue. Both prevent an on-demand total. | Shift calendars and transport need dated shop evidence. |
| A08 | Compare stock, original, local and on-demand routes. A different horizon excludes a route. The synthetic local route has a $9.57 ceiling per unit if price alone is absent. Removing freight suppresses that ceiling. | Cash and timing are assumptions. No source order or measured benefit follows. |
| A09 | Clear the origin reference. Documented local spend moves from $30 to $0. `test_origin_reclassification_preserves_total_and_rejects_expiry` checks expiry and category changes against the $100 total. | A local reseller address supplies no origin proof. The system awards no official localization score. |
| A10 | Three separate members review a frozen internal version. Changing a draft hides the prior review controls. Changed inputs, a revoked role or an expired grant remove current authority. | An internal scenario review never authorizes procurement. A temporary quality exception still leaves the certificate ineligible. |
| A11 | Check the [data-flow requirements](aramco.md#gate-real-data-separately), [tenant tests](../../backend/tests/test_tenant_controls_pg.py) and [recovery drill](../../scripts/enterprise/tenant_recovery.py) separately. The planning run denies an unrelated tenant. | The planning suite does not establish provider safeguards, restore objectives, residency, assessor findings or sponsor acceptance. |
| A12 | [Four-export exercise](#check-four-exports-for-one-spare). The signed browser checks scope denial, four source digests, one-cent price drift and corrected review. The service test verifies review leaves publication counts unchanged. | No live ERP or PLM writes. Source prices never replace entered scenario amounts. |

## Paired inspection fixture

The [family rules](../../backend/src/planning/family.py), [tooling engine](../../backend/src/planning/tooling.py), [scheduler](../../backend/src/planning/schedule.py) and [CSV driver](../../scripts/enterprise/planning_examples.py) use one [input contract](../../backend/src/planning/contracts.py). All role decisions belong to an immutable [scenario version](../../backend/src/planning/service.py).

| Case | What to test and observe | Boundary |
| --- | --- | --- |
| N01 | Keep eight uses across two sizes, sides and markets. The CSV round trip preserves leading zeroes. Duplicate identities with conflicting units are held. Editing use 100 in the browser preserves earlier edits and the full family. | No PLM data, customer cavity map or actual demand was supplied. |
| N02 | `test_unverified_market_process_and_machine_cannot_borrow_a_sibling_approval` varies line, sibling site, suspension and supplier scope. An unrecognized requested facility returns unknown. Trial coverage cannot authorize production. | Facility eligibility is simulated. The supplier cannot obtain a file through this workflow. |
| N03 | Reserve all 160 cycles in the browser. The next demand has no remaining cycles. The ledger charges test and scrap cycles and rejects restoration beyond rated life. Future service cannot rescue reuse. | One physical asset per exercise. No toolmaker guarantee or global reservation across independent scenarios. |
| N04 | The default refurbishment lacks 162 minutes. Adding time and reducing the fee allows review. In the larger case, removing the inspector prevents arrival. A shorter first week leaves seven starts uncovered. | Weekly ramp and calendar feasibility are separate tests. Neither reserves a live station. |
| N05 | Expire only the manufacturing list report. The product report still passes and MRSL stays open. The sector tests also remove method, issuer, reviewer and use coverage. A scope exception requires a reason and reviewer. | Only fictional reports and a proposed applicability matrix. The lab must establish actual compliance. |
| N06 | The example allows $79.20 for refurbishment after $190.80 of modeled costs against a $270 target. The fee is allocated by starts. `test_scope_matching_at_pair_threshold` rejects an unknown route, unlisted use, quantity mismatch, absent exchange rate or missing component. | No anonymous response or synthetic quote becomes a confirmed price. |
| N07 | The transfer driver records three internal reviews, downloads version one, changes the insert and reopens the four dependent uses. The prior packet returns 409, its three reviews remain historical and the separate drawing stays approved. In transit, the tool has no schedulable window. | Receiving inspection, custody, owner authorization and independent human review must come from an authorized pilot. |
| N08 | [Returned fixture CSV](#compare-a-returned-fixture-file). A saved route and use version anchor the error. A correction changes the result, preserves the earlier replay and retires the prior packet. | Zero validation samples and no realized saving. A genuine holdout needs a future period, verified production and quality sources, accepted receipts, an approved baseline and agreed thresholds. |
| N09 | Supply an in-range density for the unsupported foam case. The trial still requests specialist review and emits no option price. The browser hides packet download and the API denies it. | No process model is qualified. A blind study and real lot records remain external. |

## Follow the evidence through the product

In the transfer driver a missing certificate changes the active plan to **On hold**. The packet disappears. **Inspect this lot** opens only the affected use. The [quality checks](quality-evidence.md) cover a later correction and the expired or rejected certificate paths. The [version checks](planning-evidence.md#reopen-a-reviewed-version) exercise a replacement after a signed internal review.

For A05 open **Lot measurements**. The [report](../../frontend/src/components/v4/decisions/plan-report.tsx) shows 30,051 against a range of 29,950 to 30,050 micrometres alongside the method, reference and simulated reviewer. The [display tests](../../frontend/src/components/v4/decisions/simulation.test.ts) keep an observed zero and its actual unit, match by identifier and leave conflicting results unknown. The browser checks the visible value, range and hold at desktop width and checks layout at 320 CSS pixels in right-to-left mode.

## Local measurements

The first pass of the sector counterexamples produced 22 failures and five passes. All 27 passed after the fixes. The combined local suite then passed 131 tests and seven standalone lab checks. The planning browser passed 130 checks and the transfer browser passed 53. A selector error in the initial transfer driver was corrected using the accessible role. A separate failure exposed review controls on an edited draft. The final test verifies they disappear.

The following engine medians compare the same hashed fixtures on one host, with five alternating launches per revision and 21 warm calculations per launch. The comparison starts at `b872f00c` and ends at the sector calculations in `71e304b6`. The highest process memory observed in the updated runs was 49,446,912 bytes.

| Workload | Earlier median | Updated median | Local limit |
| --- | ---: | ---: | ---: |
| 1,000 uses, evidence rows, invoices and facility evaluations | 9.615 ms | 9.721 ms | 5,000 ms |
| 100 jobs, 10 resource sets and 14 shifts | 1.021 ms | 1.012 ms | 2,000 ms |
| 100 affected uses, calculation only | 0.400 ms | 0.402 ms | 2,000 ms |
| 100 unsupported process assessments | 14.288 ms | 14.264 ms | 1,000 ms |

The 1,000-row measurement covers validated synthetic calculations in memory. It excludes network and staging time. A separate Chromium run at `82458991` measured 98, 93, 96, 96 and 96 ms from opening the family through changing the revision and checking the visible list, after one warm-up. The median was 96 ms against the two-second local target. Neither measurement predicts production latency.
