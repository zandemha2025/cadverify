# Plan a footwear tooling pilot for a buyer like Nike

Start with a factory decision. Can a plant reuse one inspection fixture for two sizes, meet a launch date, and stay under the conversion cost target? If the answer is no, show the shortfall, the viable alternatives, and who can resolve it.

Use a fictional plant, fixture, and program. Spend $0 on software and data. The first result is a local planning exercise. Nike has supplied no brief, facility approval, design, rate, or forecast. ScaleCAD has no basis here to claim a commercial relationship or a validated footwear cost model.

## Run the first decision today

Run this self-contained check in a shell with Python 3. It reads no files, uses no network, and sends no customer data. It is a worked example independent of the app. All inputs are invented.

```sh
python3 - <<'PY'
from fractions import Fraction
from math import ceil

orders = {"S": 60, "M": 120}  # accepted pairs needed
for good_rate in (Fraction(9, 10), Fraction(1), None):
    if good_rate is None:
        print("HOLD | missing paired yield")
        continue
    cycles = sum(ceil(q / good_rate) for q in orders.values())
    available = 480 - 90   # one shift less committed time
    for option, fee, stop, life in [("refurbish", 9000, 120, 160 + 200),
                                    ("replace", 30000, 0, 500)]:
        assert life >= cycles
        minutes = 2 * cycles + 15 * len(orders) + stop
        cents = 80 * cycles + 1500 * len(orders) + fee
        short = max(0, minutes - available)
        extra = cents - 150 * sum(orders.values())
        print(option, good_rate, cycles, "cycles |", short, "min short |",
              extra, "cents vs target |", "HOLD" if short or extra > 0 else "REVIEW")
        if option == "refurbish" and good_rate == Fraction(9, 10):
            assert (cycles, minutes, short, cents, extra) == (201, 552, 162, 28080, 1080)
PY
```

One cycle tests a left and right together. Joint yield counts pairs accepted on that cycle. Round up starts **for each size**. A full replacement is already available in this scenario. Refurbishment restores 200 cycles after the remaining 160 run out. Both options occupy one station. The example charges $0.80 per start and $15 per size for setup. It omits freight, tooling transfers, and finished shoe cost.

At 90% assumed yield, refurbishment takes 552 minutes against 390 free. It costs $280.80, or $1.56 per accepted pair against a $1.50 target. Replacement saves 120 minutes but still misses by 42 minutes and costs $490.80. **Neither option meets both constraints.** Even perfect yield leaves refurbishment 120 minutes short. The planner should request extra staffed time and a cost exception or change the schedule. An unknown yield must suppress the promise. These are planning calculations. A factory would need to confirm yield variation, the work sequence, and real bookings.

## Use public evidence within its limits

| What Nike publishes | Consequence for this proposal |
| --- | --- |
| [Nike describes 3D printed concept prototypes](https://about.nike.com/en-GB/magazine/creating-the-unreal-how-nike-made-its-wildest-air-footwear-yet) and [prototype testing with athletes](https://about.nike.com/en/magazine/nike-prototype-testing-process). | Track prototype iterations, test evidence, and manufacturing intent separately. Avoid athlete measurements and images in the pilot. |
| [The Mercurial account](https://about.nike.com/en/magazine/inside-the-italian-workspaces-where-we-craft-the-nike-mercurial-boot) describes foot lasts, sample work, engineering, and manufacturing across teams. | Test a change between a sample tool and a production fixture. Never extrapolate a public story into a line speed or labor rate. |
| [Nike's facility and sourcing guidance](https://about.nike.com/en/mission/initiatives/foundational-expectations-and-code-of-conduct) describes new source approval and a minimum Bronze rating before full production for new Tier 1 finished goods suppliers. | Treat that scope explicitly. A listing on a factory map cannot establish approval. Ask the buyer which policy applies to a fixture shop or a material supplier. |
| [Nike's chemistry policies](https://about.nike.com/en/resources/sustainability-policies) distinguish the Restricted Substances List (RSL) for materials and products from the Manufacturing Restricted Substances List (MRSL) for manufacturing chemistry. | Store separate evidence for finished materials and manufacturing inputs. A passing product report alone cannot settle the input question. |

Sources reviewed December 11, 2026. Confirm the applicable versions, contract, and facility classifications with the buyer before any real pilot. The implementation details below are ScaleCAD proposals.

## Sequence the work

The N identifiers refer to proposed changes. N01 and N02 can start from the same base. N03 needs N01. N04 and N05 need N01 and N02. N06 needs N03 and N04. N07 needs N02 through N06. N08 needs N07. N09 is an optional research track after N01 and N05. No launch decision depends on N09 while the scope stays limited to fixtures.

| Change | Accountable role | Estimated engineering days | Deliverable |
| --- | --- | ---: | --- |
| N01 | Product data engineer | 3–5 | Versioned family, demand, and fixture records |
| N02 | Sourcing lead | 2–4 | Facility eligibility with expiry and scope |
| N03 | Tooling engineer | 4–7 | Remaining tool life and allocation |
| N04 | Production planner | 5–9 | Shift calendar and feasible schedule |
| N05 | Materials quality lead | 3–6 | Independent evidence checks |
| N06 | Cost engineer | 3–6 | Comparable costs and target gap |
| N07 | Manufacturing engineer | 5–8 | Transfer rehearsal, exception review, and release record |
| N08 | Finance analyst | 3–5 | Reconciled actuals and trial scorecard |
| N09 | Process specialist | 5–10 per process family | Supported scope or an explicit refusal to estimate |

Allow 28–50 engineering days for N01 through N08 by one developer. This is a planning estimate for a local vertical slice using shared access, audit, and revision services. It excludes building those services, waiting for external evidence, enterprise connectors, factory qualification, and independent review. One developer can play every role with invented accounts offline. Independent approvals need separate authorized people in production.

For each change, use a branch from the listed dependencies. Add a fixture and a test named for the change under `backend/tests`. Keep new service modules under `backend/src/services` unless specified. Give every durable record an organization, program, source identifier, revision, effective dates, author, and captured time. Use an additive migration per change under `backend/alembic/versions`. Enforce project and facility access on reads, writes, and exports. A missing access service limits the work to local data.

### N01. Preserve size, side, and revision

- [ ] Extend [parts import](../../backend/src/services/parts_master_service.py) and [revision links](../../backend/src/services/part_revision_service.py) with a new `tooling_family.py`. Ingest a local CSV before connecting to product lifecycle management (PLM). Record style, season, size system, original size, width, side, market, colorway, component, engineering revision, and geometry digest. Keep prototype, trial, and production as separate intents.
- [ ] Give each use a stable ID. Assign one or more approved fixture revisions to each use. Preserve the drawing revision, units, tolerances, and permitted cavity positions. Import demand per use, site, week, and unit. Require an explicit conversion between pairs and individual pieces. Treat a [filename match](../../backend/src/services/manifest_service.py) as a suggestion.
- [ ] Test two sizes, both sides, two markets, and identical meshes. Expect eight separate uses. Replay the import and keep eight. Change a shared fixture and list affected uses. An unmatched right foot cannot fulfill a pair.
- [ ] In the importer, load a duplicate with conflicting units. Quarantine it and preserve the earlier revision. Compare against the buyer's PLM revision export when available. Until then, use synthetic revisions A and B.

### N02. Check whether the site can take the work

- [ ] Build `facility_scope.py` alongside [read-only adapters](../../backend/src/services/connector_adapters.py). Load a fictional legal entity and two separate facilities. Record external site ID, supplier role, approved process, line, scope, market, status, reviewer, evidence digest, expiry, and suspension history. Keep permissions for prototype disclosure, tooling work, and full production separate.
- [ ] Evaluate approval at order, transfer, and planned run dates. Keep unknown, expired, denied, and verified distinct. The buyer owns the approved supplier list and policy interpretation. Leave status unknown if the source is unavailable.
- [ ] Test an approved plant and an unverified sister plant. Switch sites in a draft request. Require fresh approval and prevent file access by the unverified site. Revoke approval mid-run and hold subsequent release. Test a Tier 1 finished goods rule separately from a fixture-only rule.

### N03. Count cycles against real tools

- [ ] Add `tool_ledger.py` and extend [tooling amortization](../../backend/src/costing/cost_model.py). The current engine assumes one tool lasts the order. Track serial number, owner, custodian, site, tool revision, compatible machines, cavity map by side, life unit, rated life, counter reading, and reserved cycles. Keep one ledger per physical asset.
- [ ] Record test shots, scrap, maintenance, refurbishment, transfer, and retirement as dated events. Reject duplicate event IDs and overlapping exclusive reservations. Consume physical cycles even when pieces fail inspection. Restore capacity only after a documented service event. Keep downtime, cost, and remaining life together.
- [ ] Allocate the shared tool once across the family. Use signed allocation weights or recorded cycles and reconcile the rounded shares to the original charge. Separate sunk purchase cost, remaining book cost, and cash needed for the next decision. A supplier price that includes tooling cannot receive a second tool fee.
- [ ] On the local tool page, reserve 160 of 160 remaining cycles. Cycle 161 must require service or another qualified tool. Test a disabled right cavity. Extra left pieces cannot fill the order. Without a maintenance log or toolmaker life estimate, show sensitivity cases and withhold the replacement promise.

### N04. Schedule each constrained resource

- [ ] Add `tooling_schedule.py` beside [machine load](../../backend/src/services/machine_load_service.py). Keep [market lead-time estimates](../../backend/src/costing/leadtime.py) separate from bookings. Read shift time zone, staffed intervals, machine, tool, required skills, inspection slot, material lot readiness, maintenance windows, existing jobs, and ship cutoff. Track setup and changeovers by sequence.
- [ ] Schedule in the intersection of availability windows. Reserve the tool, station, and operator atomically. Model ramp by week using starts per hour and first-pass yield. Keep rework and scrap separate. For unmatched cavities, count usable left and right pieces per size and take the smaller count. Check packing, freight, and receiving dates against launch.
- [ ] Prove the example's 162-minute gap in a local planning view. Rebook a competing job and show the changed earliest completion. Try a holiday, an unavailable inspector, a delayed lot, two simultaneous reservations, and an outage at the only eligible site. Report the blocking resource and the first feasible shift.
- [ ] Obtain actual shifts, cycle events, and downtime from manufacturing execution system (MES) exports only with permission. Without them, label the schedule simulated. A missing calendar means no committed date.

### N05. Separate finished material and input evidence

- [ ] Add `material_evidence.py` alongside the [materials library](../../backend/src/services/material_library_service.py). Its declared prices cannot establish chemical compliance. Store formulation revision, material lot, process step, factory, market, affected use, applicable list name and edition, method, issuer, report reference, result, review date, and expiry.
- [ ] Ask the buyer's quality team for the applicability matrix. Route product material evidence to RSL review and manufacturing inputs to MRSL review. Record why an item is out of scope and who approved that judgement. Keep confidential formulations restricted. Supplier views receive only required findings and authorized documents.
- [ ] In the quality queue, present a fictional passing product report and missing input evidence. Require a hold where both apply. Change adhesive lot, colorant, factory, or list edition and reopen affected checks. A clean mesh cannot close them. A fixture without product contact still needs an explicit scope decision.
- [ ] Use placeholder report IDs marked synthetic and an invented rule set. Require buyer-authorized evidence and qualified review for production. Exclude lab tests and paid standards from the free plan.

### N06. Compare like-for-like bids

- [ ] Add `tooling_scenario.py` beside [supplier replies](../../backend/src/services/quote_back.py). Freeze use, revision, site, route, order unit, quantity breaks, accepted-pair target, validity, currency and dated exchange rate. Split one-time engineering charges, setup, variable cost, tooling, refurbishments, yield loss, inspection, shipping, duties, and transfer fees. Record which costs the offer already includes.
- [ ] Compare reuse, service, replacement, second tooling set, and approved outsourcing under the same deadline. Display total cash, cost per accepted pair, target variance, capacity shortfall, and excluded costs. Never choose a supplier using a missing term as zero. Show the maximum affordable offer when no quotes exist.
- [ ] Reproduce the worked example. The target budget is $270. After $190.80 in variable and setup costs, at most $79.20 remains for refurbishment before any omitted costs. Change the factory currency without an exchange rate. Block ranking. A second supplier using the same subcontractor or tool must share that dependency in the outage scenario.
- [ ] Use the [supplier evidence register](quotes.md) for redacted purchase orders and invoices after permission. Keep invented costs, assumptions, unverified replies, confirmed quotes, and paid actuals distinct. No supplier contacts are needed to test the calculations.

### N07. Rehearse a factory transfer

- [ ] Add `tooling_transfer.py` and a route under `frontend/src/components/v4/many`. Compare sample and production geometry, units, materials, tolerances, required processes, cost change, lead time, and tooling impacts. Require a reason for any material or revision substitution. Keep photos, private lasts, and athlete information outside the example.
- [ ] Show the engineer the geometry changes, the planner the blocked shift, sourcing the comparable bids, and quality the open reports. Give every exception an owner, next action, due date, and evidence link. Show management the delivery risk and unresolved cost range.
- [ ] Bind the transfer packet to a specific approved revision, owner authorization, receiving-site compatibility, packing and transport window, installation, first article, inspection plan, sample result, corrective actions, and receipt. Use [decision approval](../../backend/src/services/signoff_service.py) and [outgoing package controls](../../backend/src/services/rfq_package_service.py) as integration points. Add independent engineering, sourcing, and quality approvals. Reserve the tool in transit so neither site can run it.
- [ ] In a local browser, approve a synthetic revision, then change one insert. Expect only dependent decisions to reopen. Refuse the previous package and retain its history. Test a failed receiving inspection, cancellation, return to origin, duplicate receipt, and expired evidence. Verify keyboard navigation and legible side, currency, and quantity labels at narrow widths. Have the product owner review this interaction before merging.

### N08. Prove outcomes with returned records

- [ ] Extend [actuals import](../../backend/src/services/actuals_service.py) with a local CSV for order line, site, fixture ID, revision, event time, scheduled and actual starts, accepted pairs, rejected pieces by side, rework hours, downtime, shipment, receipt, and final cost. Use ERP records for commercial amounts, MES records for starts, and quality records for acceptance.
- [ ] Reconcile the frozen estimate against receipts by order and use. Record per-pair error, target gap, missed ship date, discarded cycles, missing data, and exceptions. Count realized savings only against a finance-approved equivalent baseline after change and transfer costs. Exclude canceled orders, duplicate invoices, and disputed scope from savings. Show the excluded count.
- [ ] Load one invoice twice and one wrong revision. Expect a single matched actual and a quarantined mismatch. Replay the same events out of order. Keep one final balance. Verify that a synthetic run contributes zero measured savings and zero validation samples.
- [ ] Before a customer trial, freeze a held-out family and later production period. Record all predictions before receiving actuals. Compare with the incumbent process and publish misses alongside wins. Use the [supplier holdout contract](../SUPPLIER_HOLDOUT_EVIDENCE.md) only for its supported pricing claims. Agree separate tolerances for paired yield, tool life, launch dates, and error costs with the buyer.

### N09. Qualify footwear-specific processes separately

- [ ] Keep [the process registry](../../backend/src/analysis/models.py) closed to unsupported shortcuts. Start one family per study, such as a foam midsole, a molded rubber outsole, or a bonded elastomer assembly. Add a proposed `backend/src/costing/footwear.py` only for a defined material, route, machine class, and validated operating range.
- [ ] Record compound grade, density, hardness, expansion or shrinkage, mold and cavity layout, cycle stages, finishing, scrap, rework, and the relevant conditioning, bonding, and inspection results. Ask a qualified process engineer which fields apply. Preserve measured dimensions before and after processing.
- [ ] With no specialist or trials, use fictional records to test data capture and refusal. A generic polymer injection result cannot qualify a foam part. Reject out-of-range material, missing inspection, and a new site with no supporting runs. Show **Requires process review** on the part and in exports.
- [ ] Require an independent review with actual lot records and blind comparison before enabling supported predictions. Archive the validity range and regression cases. Keep this research optional until a partner supplies evidence.

## Verify and control the scope

For every change above, run its named unit cases and local journey. Retain the input revision, output, failed example, and screenshot or API response. For timing, use the same local machine, fixtures, and worker count. Measure the closest existing operation on the parent branch first. For a new operation without a comparable path, use the absolute limit only. Warm once and alternate five measured runs per branch. Verify the output on every run. Re-run noisy results. The following are proposed engineering limits, with no claim about today's measured speed.

| Changes | Local workload | Proposed failure condition |
| --- | --- | --- |
| N01, N02, N05, N08 | Import and validate 1,000 synthetic records per change | Median over 5 seconds or over 20% slower than the comparable baseline |
| N03, N04, N06 | Recompute 100 orders, 10 assets, and 14 shifts | Median over 2 seconds or over 20% slower |
| N07 | Open a 100-use family, select a revision, and render its affected uses | Median over 2 seconds to the correct visible state or over 20% slower |
| N09 | Evaluate 100 process eligibility records without geometry parsing | Median over 1 second or over 20% slower |

Keep each capability off for real accounts until its authoritative inputs exist. Disable the affected change on a regression, preserve events, and replay the last approved snapshot in a local copy. A successful synthetic run allows a workflow demonstration. Paid supplier prices, true production yield, validated chemistry, approved sites, and a committed delivery date remain external evidence.
