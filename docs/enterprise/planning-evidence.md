# Reproduce a planning decision

The signed-in planning API records simulations. A reader with access can inspect the same revision later. The API marks each calculation as synthetic, including calculations with your own inputs. No route qualifies a supplier or process, releases a part, changes a stock level, sends an order or books a saving.

## Open the offline exercise

In the **Signed enterprise decisions** job summary, download **Try a decision**. Unzip the file and open `Try-a-decision.html` in a browser with JavaScript enabled. You can disconnect before opening it. The exercise uses five fixed calculations and takes no uploads. A bookmark remembers only the selected scenario.

* **Spare parts** starts with six label holders, two reserved. Move the receipt from day 12 to day 9. Five units cover demand on day 10. No spare remains. Neither plant has the required approval.
* In **Footwear tooling**, choose **450 min**. Replacement takes 432 minutes. Refurbishing takes 552. Both stay on hold because the costs and target price are missing. **Reset exercise** restores the starting choice for the current question.

The hosted job calculates both exercises with the planning engine, opens the exported file offline and compares its bytes with a fresh export. Its download is separate from the 71-package report. For a saved version with editable inputs, use the signed workspace described below.

## Check one item with your own numbers

On **Decisions → Planning**, any signed-in organization member can use **Check quantities**. Start with one site and item or one footwear size. The form leaves the counts blank. Enter zero only when it is known.

* **Stock shortage** subtracts reserved pieces from stock on hand, then compares the balance with additional demand. Include reserved stock in the first number. Exclude the reserved orders from the demand you enter.
  * Choose **Add a day** to project stock. Day 0 includes current demand. For each later day, enter the number of days from today, confirmed receipts and new demand. Enter up to 365 rows in increasing order, through day 3,650. The calculation adds confirmed receipts before subtracting demand. It excludes unconfirmed receipts. A later delivery can clear a shortage while the first shortage day remains visible.
* **Starts for usable pairs** divides usable demand by the expected yield and rounds up to a whole start. Enter a whole percent from 1 to 100. Leave available starts blank if capacity is unknown.
  * Choose **Use shift time** to calculate capacity from one shift. Enter whole minutes for the shift, setup and each start. The shift can last up to 1,440 minutes. After setup, the calculation counts only starts that fit in full. **Use available starts** switches back to a manual count.

**Check quantities** creates no saved record. You need no supplier quote, price or import access. Cost stays unknown. Editing a quantity clears the answer until the next check.

## Save and compare your quantities

1. After checking your entries, enter a **Scenario name** and choose **Save scenario**. Viewers can run checks. Saving requires write access. A scenario without a reference stays private to its author in that workspace.
2. For a check opened from a part, the link records the use and its version. Anyone who can read that use can read the linked scenario. Saving requires an active use and write permission on it. If the use changes, check your entries again against the current version. Losing read access removes the linked draft when the app rechecks access.
3. Open the scenario under **Saved scenarios**, edit an assumption, check the quantities and choose **Save new version**. **Version comparison** shows what changed from the preceding version. **Previous version** opens a read-only record. **Replay** compares a fresh calculation with the selected record. A match establishes repeatability only. The simulation remains on hold and cannot enter review or issue a purchase order.

The **Website to first part (v4)** job opens the [ordinary member flow](../../scripts/enterprise/ordinary-planning.mjs) with practice disabled. Inspect the blank form, saved schedules and comparison under `website-redesign/quantities`. A useful control is the day 10 shortage. The unconfirmed 100 pieces cannot fill it. Confirming one piece on day 10 removes it and changes the closing balance from seven to eight. The [linked check](../../scripts/enterprise/scoped-browser.mjs) exercises interrupted reads, reference changes and revoked access. Outside the workshop, direct requests for a practice case return 404.

## Workshop setup

The **Signed enterprise decisions** job creates an isolated workspace and enables exercises for its API only. On a disposable runner, use `ENABLE_LOCAL_PLANNING_EXERCISES=1`, `APP_ENV=test` and `RELEASE=test`. Keep this setting out of deployed environments. The gate rejects hosted Render services and release names outside the local allowlist.

## Try both examples without a supplier quote

Open **Decisions → Planning** in the isolated workshop. These two examples use invented numbers. Leave the controlled reference blank. In either example, **How the example works** explains the assumptions. Each button under **Try one change** recalculates the result and keeps your other inputs. After typing a value, choose **Run scenario** or reset the edits before trying another change. The shared schedule and finance tabs use separate practice orders.

### Can the store cover demand?

1. Choose **Try spare parts**. On day 10 the store is one piece short. **Move the receipt to day 9** removes that gap.
2. Choose **Match total minutes**. The mill needs 360 minutes, the operator 320 and inspection 40. All three windows start at minute zero. Inspection closes at minute 40, before the second job can start. **Keep stations open through minute 360** lets both jobs finish.
3. Choose **Try $7.25 per piece**. From the $100 budget, subtract $12 for qualification and $3 for freight. That leaves $85 for ten pieces, or $8.50 each. The assumed price puts the lot $12.50 below budget. The site and inspection holds still apply. **Clear the assumed price** removes the comparison and keeps the limit.
4. Under **Job durations**, change the second job’s mill time to 210 minutes. Run again. The suggested common window now extends to minute 390.

### Can the shop refurbish the fixture in time and on budget?

**If you have no quote**, choose **Plan footwear tooling**. Start with size S, 60 accepted pairs and 90% paired yield. Enter 540 shift minutes, 90 committed minutes, two minutes per start and 15 minutes of setup per size. Choose refurbishment with 120 minutes of downtime and 360 available cycles. Leave prices and the target blank.

After the first preview, choose **Assumptions** on a phone. **Add size** M with 120 pairs. **Add alternative** for replacement with zero downtime and 500 available cycles. Run the scenario. Rounding each size up takes 67 + 134 starts. The two setups add 30 minutes. Refurbishment needs 552 minutes and misses by 102. Replacement needs 432 of the 450 free minutes. Both costs stay unknown. Adding demand for M supplies neither a CAD match nor a fixture approval. Save the plan and reopen it to check the quantities.

**If you have costs but no budget**, choose **Try footwear tooling** and clear **Target per pair**. Run the scenario. The $280.80 total remains visible. Reset the assumptions before testing these changes.

1. Choose **Try footwear tooling**. In **Tool life and alternatives**, change additional freight for refurbishment from $0 to $10. Run again. The fee limit falls from $79.20 to $69.20. Replacement still allows $79.20. Clear the freight amount and run again. With that charge unknown, the refurbishment total and suggested fee disappear.
2. Choose **Reset assumptions**, then **Discard changes**. At 90% yield, 60 small and 120 medium pairs need 67 and 134 starts respectively. **Test a 642-minute shift** allows 552 minutes for refurbishment after 90 minutes of earlier commitments. Cost still exceeds the target by $10.80.
3. Choose **Try the $79.20 fee limit**. The total reaches the $270 target. The option passes to internal review. A shift calculation cannot promise a shipment date.
4. Choose **Test 80% paired yield**. The same 180 pairs now need 225 starts. The shift falls short by 48 minutes and the fee limit drops to $60. **Clear the refurbish fee** to leave total cost unknown.

To test a competing order, return to the 642-minute shift, 90% yield and $79.20 fee. Set **Reserved cycles** to 150. Even if service restores the tool to its 300-cycle rating, the order falls 51 starts short. Change the reservation to 99 to fit exactly.

An older saved comparison may have applied one fee limit across options with separate charges or counted reserved cycles after refurbishment. You can still inspect it. Run the calculation again and save a new version before seeking review or downloading a decision packet.

## Inspect and edit a request

With workshop exercises enabled and a signed-in session, `GET /api/v1/planning/examples` lists the cases. Fetch `GET /api/v1/planning/examples/{id}` and send that JSON object unchanged to `POST /api/v1/planning/preview`. Change one field, preview again and inspect `report.sector`, `report.portfolio`, `report.blockers` and the input and result hashes. Preview creates no scenario rows. Add a title and unique command ID before posting the same body to `/api/v1/planning/scenarios` to save a revision. Protected usage linkage requires both `usage_id` and `usage_version`.

The [example generator](../../scripts/enterprise/planning_examples.py) emits the same bodies without a session or a network. Run from the repository root with the backend Python environment. The CLI accepts synthetic CSV replacements for uses, demand, evidence, invoices, plants and movements. Identifiers stay text. Use integers for counts and money in minor units, JSON for arrays and lowercase JSON booleans. Empty cells omit optional fields.

```sh
work=$(mktemp -d)
python scripts/enterprise/planning_examples.py tooling-actuals --table invoices > "$work/invoices.csv"
python scripts/enterprise/planning_examples.py tooling-actuals --replace invoices "$work/invoices.csv" > "$work/request.json"
python scripts/enterprise/planning_examples.py tooling-actuals --replace invoices "$work/invoices.csv" --evaluate
python scripts/enterprise/planning_examples.py spares-replay --evaluate
python scripts/enterprise/planning_examples.py portfolio-100 --evaluate
PYTHON="$PWD/backend/.venv/bin/python" scripts/enterprise/planning_verify.sh --runs 35
```

The [verification script](../../scripts/enterprise/planning_verify.sh) needs local PostgreSQL tools on PATH and a migrated application environment's Python dependencies. It starts its own socket-only database, exercises migrations, runs the signed API tests and removes its database. It prints the private report directory. Pass `--baseline /path/to/earlier/timing.json` to compare the same synthetic inputs. A median slowdown above 20% warrants investigation. The 100-use server measurement excludes UI rendering.

| Example ID | Change one input | Observable outcome |
| --- | --- | --- |
| `spares-replay` | Change `baseline.heat_treatment` | The baseline digest changes and the certificate no longer matches. Repeated issue IDs still count once. |
| `spares-outage` | Remove `outage_site` | One site returns, three supplier routes regain comparable costs and the transport schedule becomes available. |
| `tooling-family-100` | Return `tool.revision` from C to B | Affected uses fall from 100 to zero. |
| `tooling-ramp` | Subtract one minute from `ramp[1].available_minutes` | The exact fit becomes a hold. The initial case requires 201 starts for 180 accepted pairs, arrives at minute 582 and costs $270 for refurbishment. |
| `tooling-ramp` | Under **Weekly ramp**, change **Due week · M** from 2 to 1. | Only 60 of 180 due pairs are available that week. Later output cannot erase the 120-pair gap. Restore week 2 to recover the date. The [weekly check](../../backend/tests/test_planning_weekly_demand.py) compares cumulative pairs across sizes. The production mix still needs confirmation. |
| `tooling-ramp` | Clear **Production material ready minute**. | Material readiness is unknown. No arrival appears. Enter 0 for material already on hand. The [calendar checks](../../backend/tests/test_planning_tool_calendar.py) also withhold shifts for a revoked facility or an option with insufficient cycles. |
| `tooling-actuals` | Change the matched invoice revision to A in both repeated rows | The known $0.01 per-pair overrun becomes unknown. One wrong-revision invoice was already excluded. |
| `tooling-review` | Supply a passing inspection on the fictional process | Trial data still require process review. Option cost remains unknown. |
| `portfolio-100` | Remove all shifts from `mill-0` | Jobs on the removed resource leave the feasible set. No second machine may claim the same booked benefit. |
| `portfolio-exception` | Remove `outage_site` | Six of ten units return through one shared mill. The open exception remains overdue until the owner addresses it. |

## Compare invoice totals with a production route

For the footwear exercise, select **Invoice comparison route** to identify what the invoice covers. When there are several options and the route is missing, keep the billed total and target gap but withhold the error per pair. Changing the order of the options must leave the result unchanged. A single option identifies the route without another selection.

In **Invoice observations**, leave any unknown quantity or date blank. An aggregate is unknown when a matched invoice lacks that measurement. Enter zero for a measured zero. The [browser steps](../../.cursor/skills/verify-scalecad/features/quantities.md#reconcile-a-tooling-invoice) cover the same invoice with a missing date and a confirmed on-time shipment. Older unsupported figures remain historical. Recheck the inputs before preparing a new review packet.

## Reopen a reviewed version

**Previous version** keeps the recorded inputs and reviewers visible after a change. **Calculation and review fingerprints** shows the input, result and review hashes for a linked usage. **Review packet** requests the version and review hash visible on screen. A concurrent review causes a conflict so the reader can reload. A draft can be downloaded for internal review while decisions are pending. A rejection, expired assignment, expired review or stale source blocks the packet. Resolve the issue and save a new version. A preparer cannot review their own scenario. Each reviewer may fill only one seat per version.

The [scenario service](../../backend/src/planning/service.py) checks the stored inputs, source basis and report against their hashes. A mismatch hides the unverified result, marks it held in the list and prevents replay, revision, review and packet download. Keep the original database and audit backups. Hashes held in one database do not independently authenticate it.

Follow **Inspect this lot** from a linked quality hold. The [review tests](../../backend/tests/test_planning_integrity_pg.py) and [transfer driver](../../scripts/enterprise/planning-transfer-browser.mjs) check rejection, changed expiry on retry, replacement, stale review sets, altered calculations and the route from a held plan to the matching usage. All planning values remain synthetic. A usage link supplies traceability to records the user can read. It confers no supplier or engineering approval.

### Check the day a fixture arrives

The [transfer journey](../../scripts/enterprise/planning-transfer-browser.mjs) compares the saved input and result hashes with the preview. Open **Previous version**. A superseded result keeps its recorded inputs and reviewers. It shows a hold in the library, the worksheet and the result.

In a disposable scenario, suspend the receiving site on day 6 only. The fixture leaves on day 5, arrives on day 6 and would be installed on day 8. Rerun the old inputs with the suspension. All five routes must withhold their arrival dates. At 320 pixels in right-to-left layout, reset the assumptions, discard the changes and reopen **Results**. Verify that the hold returns and that neither saved version changed.

## What the checks cover

The [engine tests](../../backend/tests/test_planning_engine.py) isolate resource and evidence changes. The [acceptance tests](../../backend/tests/test_planning_acceptance.py) exercise counterexamples and CSV round trips. The [signed API tests](../../backend/tests/test_planning_api_pg.py) exercise all eight examples plus access, revision, retry and review behavior. These tests run against synthetic data. The final column lists limits to retain in any pilot report.

### Noncritical spares

The [spares calculation](../../backend/src/planning/spares.py), [scenario service](../../backend/src/planning/service.py), [preview and packet routes](../../backend/src/api/planning.py) and [staging tests](../../backend/tests/test_import_staging_pg.py) cover the following checks.

| ID | Executable check | Remaining boundary |
| --- | --- | --- |
| A01 | `_scope` permits one matching noncritical label-holder usage. Filename matches, unknown duties, hazards and critical uses suppress comparison and internal packet export. | A buyer must define duty and criticality. Pressure service stays excluded. |
| A02 | Two sites share geometry with distinct use keys. Staging tests recheck grants, duplicate events and supplier references. | Production identity mappings need an authorized source extract. |
| A03 | `baseline_sha256` binds drawing, tolerance, instructions, BOM, inspection and edition. Referenced usage changes stale earlier reads. | The buyer owns the released baseline and effectivity. |
| A04 | `_inventory` reconciles opening and closing units, duplicate events, reversal references, late receipts and location. The day 10 shortfall remains after the day 12 receipt. | The sample has no observed demand distribution. Missing periods prevent reconciliation. |
| A05 | `_evidence` checks lot, form, grade, test list, inspection, specification, treatment and expiry. A changed requirement invalidates the match. | Document authenticity, suitability and review remain with quality and engineering. |
| A06 | `_qualification` checks facility, commodity, item, operation, material and bounds on the review and proposed release dates. Suspension applies to an alias of the same site. | The site register is fictional. A future date in a scenario grants no permission. |
| A07 | `_load` checks labor, equipment, inspection, setup, material and transport. [Site checks](../../backend/tests/test_planning_calendar_site.py) require the physical site ID on dated shifts. Each station needs setup time once per job that uses it. [Saved scenarios](../../backend/tests/test_planning_industrial_pg.py) need another review when the site is missing or counting setup changes a shortfall. | Calendars and queue times need shop records. Elapsed minutes share one origin. |
| A08 | `_alternatives` prices stock, original, local and on-demand routes with item, carrying, qualification, freight, disposal and interruption amounts. Only a matching plant can use the dated shifts for an on-demand price, difference or ceiling. The separate trial limit is $8.50 each. | Commercial terms, costs, service risk and actual cash impact need owners. |
| A09 | `_economics` leaves $35 of $100 unattributed when only reseller location is given. The [origin check](../../backend/tests/test_planning_origin.py) counts each documented line once. A repeated reference disqualifies all local amounts using that line. Enter the record and line number together for distinct entries from one document. | No official localization score or supplier certification. |
| A10 | `review` binds named engineering, quality and sourcing decisions to the input digest and current usage. A preparer cannot review. Expired and revoked grants do not count. | These are internal simulation reviews. Independent production sign-off is separate. |
| A11 | The [data-flow checklist](aramco.md#gate-real-data-separately), tenant-scoped API tests and separate [recovery drill](../../scripts/enterprise/tenant_recovery.py) address the local boundary. | Verify provider evidence, region, access, encryption, deletion, backups and buyer acceptance separately. |
| A12 | The replay examples reconcile units, currency, quantities, revisions, opening and closing balances and unique row counts. [Staging](../../backend/src/imports/service.py) tests invalidate a linked dataset. | No live vendor connection or writes. A customer acceptance run needs synchronized source extracts. |

### Paired tooling

See the [tooling engine](../../backend/src/planning/tooling.py), [family calculations](../../backend/src/planning/family.py), [versioned scenarios](../../backend/src/planning/service.py) and [strict request fields](../../backend/src/planning/contracts.py).

| ID | Executable check | Remaining boundary |
| --- | --- | --- |
| N01 | Eight stable uses remain separate across size, side and market. A duplicate ID with changed units holds. Piece demand requires matching sides and explicit conversion by week. | An authorized PLM export must establish real revisions, cavity positions and demand. |
| N02 | `_facility` checks site, process, market, line, permissions, expiry and suspension at order, transfer and run. Trial permission cannot cover production. | A buyer controls the site list and disclosure policy. These records grant no file access. |
| N03 | `_cycle_ledger` counts test, scrap, service and reservations. [Refurbishment tests](../../backend/tests/test_planning_tool_life.py) cap service at rated life less all distinct reservations and withhold arrival if this breaks a fit. Fees allocate once by starts. | Future service life and book value are assumptions. No cross-scenario physical reservation occurs. |
| N04 | `ramp` balances first-pass output, rework, recovery and scrap by week. `_option_schedule` intersects staffed slots and adds packing, freight and receiving. | The weekly throughput check and elapsed-minute booking are separate constraints. Live calendars need MES data. |
| N05 | `_chemistry` checks RSL and MRSL separately by scoped lot, process, colorant, formulation, edition, use and facility. Missing reports hold. | Applicability decisions, issuer authenticity and lab results need the quality team. |
| N06 | Five routes use one target and deadline. A comparable bid needs the matching revision, site, route, covered uses, quantity, unit and dated exchange rate. Included charges count once. Missing scope withholds the detailed bid while leaving the $79.20 fee limit available. | The older starter can show a currency conversion without a route or use list. It cannot rank that price. Real pricing requires an authorized scoped record. |
| N07 | A [documented transfer](../../backend/tests/test_planning_transfer_record.py) requires the sending site, fixture, owner authorization, shipment dates, receipt, inspection and first article. The destination must have approval on the planned dates and on the recorded packing, departure, receipt and installation days. For a suspension from day six up to day nine, day nine is eligible again. A received flag alone cannot restore delivery. Changing a shared fixture lists affected uses. | The simple starter assumes a receipt. The exported packet is internal only. A customer must confirm the records and approve the transfer. |
| N08 | `_actuals` excludes canceled, disputed, mismatched and conflicting invoices. It records rejected pieces, delays, rework, downtime and accepted-pair error. A complete return of $271.80 for 180 pairs against a $270 forecast is one cent over per pair. Without a budget, the budget gap stays blank and the plan stays on hold. | Synthetic invoices yield zero validation samples and no realized saving. |
| N09 | `process_gaps` reports trial material bounds, missing runs and inspection gaps. Unsupported routes withhold estimates and block packet export. | No footwear process is qualified by the fixture. Specialist review and independent trials are required. |

### Portfolio

Use **Decisions → Planning** with a disposable organization. Open **Review a shared supplier outage** for the cost, risk and exception exercises. **Schedule 100 orders across 14 shifts** opens a separate schedule with one posting for every job. **Reconcile inventory and four routes** has the stock events. After editing, choose **Run scenario**. The **Finance** tab shows the denominator and the individual exclusions. Saving records an immutable version.

Follow the [signed browser setup](industry-verification.md#reproduce-the-checks). The [main planning driver](../../scripts/enterprise/planning-browser.mjs) covers the shared window, alternate, outage, conflicting save and currency controls. The [portfolio driver](../../scripts/enterprise/planning-portfolio-browser.mjs) checks corrections and individual orders. Run it with a fresh artifact directory on the local stack.

```sh
out=$(mktemp -d)
E2E_ARTIFACT_DIR="$out" node scripts/enterprise/planning-portfolio-browser.mjs
cat "$out/results.json"
```

The [portfolio tests](../../backend/tests/test_planning_portfolio.py) vary each guard independently. The [decision cases](../../backend/tests/test_planning_decisions.py) cover the interactive scheduler and finance totals. The [signed API suite](../../backend/tests/test_planning_api_pg.py) verifies persistence and access.

The [planning controls](../../scripts/enterprise/planning_controls.py) copy the calculation code and focused tests to a private temporary directory. Each broken rule must fail its own assertion. The intact suite must pass before and after each group of changes. Run from the repository root with the backend environment active. No server or database is required.

```sh
out=$(mktemp -d)
python -B scripts/enterprise/planning_controls.py "$out"
cat "$out/planning-controls.json"
```

| Package and code | Reproduce and check | Remaining boundary |
| --- | --- | --- |
| P01 · [Schedule](../../backend/src/planning/schedule.py) | The engine checks 441 small calendar pairs against exhaustive search. Two 180-minute jobs cannot share a 240-minute resource window. A three-unit job split into two batches misses minute 249, frees both windows and fits by minute 250. Moving a job, removing an operator and choosing an alternate show the displaced jobs. A concurrent save returns 409. | Priority, due date and ID determine first feasible placement. The check establishes no general optimum. Unknown outside queues withhold delivery. No real booking occurs. |
| P02 · [Capital](../../backend/src/planning/portfolio.py) | In **Investment assumptions**, select the extra shift. Set annual staffing to $25. The $300 gross benefit less $46.50 annual expenses gives $253.50 net, $3 initial outlay and $836.62 net present value over four years at 8%. Change readiness to day 13. Neither order counts on day 12. Missing cost produces unknown payback. A nonpositive net produces no payback. | Overtime, contract, alternate site and acquisition use the scheduled orders in the exercise. Only one selected route contributes. Enter comparable site calendars, expiry, costs, ramp and buyer rate before relying on a comparison. |
| P03 · [Supplier allocation](../../backend/src/planning/portfolio.py) | Clear the X outage. Six of ten units can be covered through the shared mill. Restore the outage and mark both the physical resource and subcontractor of Y as independent. Five units return. An idle eligible facility counts in the capacity denominator. Expired and shared rows have exclusion reasons. A missing parent suppresses parent HHI. Exact repeats count once. If two supplier rows use a single spend reference, the buyer must distinguish invoice lines before comparing money. Demand and eligible capacity keep their own evidence. | Allocation consumes a shared resource once in recovery-time and identifier order within each process. Ownership, specialist dependencies and recovery times require buyer records. |
| P04 · [Family review](../../backend/src/planning/portfolio.py) | Change the right part’s hand to L. The family comparison reports $4.80 after qualification, inventory, scrap, commitments and retooling. Another material suppresses it. The tests isolate a different envelope, traverse two BOM levels and reject cycles. | Geometry and dimensions find candidates. Match revision and requirements before reviewing the economics. Only the PLM owner can release a change. |
| P05 · [Inventory](../../backend/src/planning/spares.py) | Ten pieces with no demand cost $10 to carry for a year at 10% and $10 per piece. A partly consumed reservation or backorder affects available stock once. Reversing a linked issue restores the hold. Reversed receipts leave the lead sample. In the browser, the day 10 gap survives a later receipt. Two confirmed hours at $50 add $100 of interruption and $1 of freight remains separate. | Lead times are alternative scenarios. The owner reference is an assumption. A passing service test, independent sign-off and a qualified route are necessary before considering a policy change. No reorder or stock-to-order action is available. |
| P06 · [Ledger](../../backend/src/planning/ledger.py) | Ten receipts less two returns at $20 each give a $160 baseline. Add $20 setup and $0.10 freight to the $140 invoice and deduct the $10 credit. Order postings of $57.70 and $92.40 reconcile to $150.10. Moving two cents between orders flags both despite the unchanged total. Repricing a saved baseline under its old reference returns 409. | A ledger covers one period, currency and set of terms. Each order can vary by at most one minor unit, and the posted total must match exactly. Shared charges use largest remainders with stable ID ties. Identified and committed amounts are modeled. Approved estimates and realized benefits stay empty without authorized finance records. |
| P07 · [Exception history](../../backend/src/planning/service.py) | Save a disputed outcome, resolve with a reference and reopen it. Version 3 records one correction. Version 2 keeps its decision. Changing assumptions behind a closed disposition fails. All nine categories accept assignment, deadline and escalation. A rejected, superseded or withdrawn case cannot claim savings. | Counts cover the visible page. A correction is a recorded reopening. Time runs from the latest opening until closure. The inbox tracks one current exception per scenario. It sends no external notifications. |

### Check a dated estimate after an order drops out

The [two-order example](../../backend/tests/test_planning_dated_cash.py) has $1 and $2 in annual benefits and a $3 cash flow on day 365. To reproduce the [portfolio browser exercise](../../scripts/enterprise/planning-portfolio-browser.mjs), open **Review a shared supplier outage**. Choose **Edit all inputs**, replace only `portfolio.cash` with the object below and run the scenario.

```json
{
  "selected": "both",
  "flow_candidate": "both",
  "candidates": [
    { "id": "both", "orders": ["order-1", "order-2"], "qualified": true },
    { "id": "first", "orders": ["order-1"], "qualified": true }
  ],
  "annual_benefit_cents": { "order-1": 100, "order-2": 200 },
  "annual_costs_cents": 0,
  "capital_cents": 0,
  "discount_bps": 0,
  "flows": [{ "day": 365, "cents": 300 }]
}
```

1. Under **Shared schedule**, shorten the first workstation window to minute 330. The second job drops out. **Finance** shows $1 annual net and names the missing order. It withholds net present value and the dated schedule.
2. Restore the end to 480. Under **Dated cash estimate**, set the day 365 amount to 275 minor units. Net present value is now $2.75.
3. In **Edit all inputs**, set both `portfolio.cash.selected` and `portfolio.cash.flow_candidate` to `"first"`. Add `flow_orders` with the value `["order-1"]` and replace `flows` with `[{"day":365,"cents":100}]`. Only that route can use the new $1 estimate. Save and replay the revision.

When comparing alternatives, use **Route covered by this estimate** to identify the source of the amounts. Changing the active route leaves the estimate with its original route. A contract and an extra shift may cover the same orders at different costs. Enter a separate forecast for each comparison. Without a match the annual figures remain available and net present value stays blank.

If `flow_orders` is absent, a dated estimate covers every order in `annual_benefit_cents`. A narrower estimate requires distinct IDs from that list and new amounts for that scope. The calculation never prorates a dated total. Annual projections using `horizon_years` still use the annual net for assigned orders. Recalculate any older result that included an unmatched dated estimate before seeking review.

### Resolve a shift conflict and a posting error in the same scenario

Open **Schedule 100 orders across 14 shifts**. Save the initial scenario. The [plant and finance exercise](../../scripts/enterprise/plant-browser.mjs) uses seven versions, two browser sessions and a separate organization.

```sh
out=$(mktemp -d)
E2E_ARTIFACT_DIR="$out" node scripts/enterprise/plant-browser.mjs
cat "$out/results.json"
```

1. Under **Schedule**, find `operator-0` and choose **Edit first shift**. Set the start to minute 31. Reservation 3 covers minutes 0–30 outside staffed hours. The $300 annual opportunity disappears. A competing save based on the previous calendar returns HTTP 409.
2. Move reservation 3 to 31–61. Add a reservation for 60–80 on that operator. The one-minute overlap survives filtering. Moving the second booking to 61–81 lets `order-000` start at 81. The [calendar](../../backend/src/planning/schedule.py) proposes one opening at a time, with all other bookings and outages fixed. Run the change to check which jobs move.
3. Remove the second booking. Add a staffed shift at 20160–20640. Week 3 shows an eight-hour shift with no jobs.
4. Under **Finance**, open **How order-000 was calculated**. The day 1 baseline is 118 accepted units at $20. The $1,666 invoice less a $5 credit plus $0.34 of shared charges gives $1,661.34. The modeled difference is $698.66.
5. Give that order the reference from `order-001` and post $1,661.36 in the exercise. Both orders appear under **Only flagged orders**. Restoring the reference leaves a two-cent discrepancy. Restore $1,661.34 and save. **Posting changes** identifies the person who saved the version and both edits. The downloaded packet includes the preceding input fingerprint. A superseded version still replays. Its packet is unavailable.

The [calendar and ledger tests](../../backend/tests/test_planning_portfolio.py) compare 480 staffing cases and 640 possible moves with minute-by-minute enumeration. Full returns retain the costs and withhold any attributed benefit. The [integrity checks](../../backend/tests/test_planning_integrity_pg.py) require a rerun before using a legacy result that overlooked an unavailable shift. All postings are invented and the exercise cannot approve savings or reserve factory time.

### Trace an outage, an assembly change and a stock hold

Use the [signed local setup](industry-verification.md#reproduce-the-checks) with full Chromium. The [disruption exercise](../../scripts/enterprise/disruption-browser.mjs) runs with invented data and saves six versions of the outage and four of the inventory case. A signed-in planner can try both examples without supplier contacts or price files.

```sh
out=$(mktemp -d)
E2E_ARTIFACT_DIR="$out" node scripts/enterprise/disruption-browser.mjs
cat "$out/results.json"
```

1. Open **Review a shared supplier outage**. Under **Finance → Supply risk**, site X takes out both suppliers because they depend on the same mill. All ten units are uncovered. Clear the outage. At site Y, give Two a separate machine and subcontractor. Three days from review day 12 puts recovery on day 15. Validity through day 13 still leaves four units short. Day 15 restores coverage.
2. Select **Legal parent** and **Spend**. Remove Two’s parent and rerun. The missing assignment accounts for $40 of $100. Group 1 has 60%. The largest share and concentration stay unknown. Give Two a different parent. **Eligible capacity** now shows six and five of eleven units, even though only ten are assigned. Squared shares sum to 0.50413223. Shared resources count once. An unnamed machine cannot add to a site total. This is a first-fit exercise within each operation, based on the dependencies you enter.
3. Under **Assembly impact**, compare the opposite hands. Set both to L. Clearing certification on both parts still blocks comparison. Restore `DEMO spec`, then add link `o-2` from `assembly` to `Press`. Both affected links appear. With $10 gross and $5.20 of costs, the modeled net is $4.80. Raise commitments from $0.50 to $6.50. The result becomes a $1.20 cost. A cycle back to `left` removes the comparison. No substitution is authorized.
4. Save that version without the cycle. In **Exceptions**, filter this page by **Quality** and **Needs escalation**. Day 10 is overdue on review day 12. Assign the follow-up to Quality, enter Plant lead as the new escalation contact, and set day 16. Close with `LAB-04` and reopen. Reusing `lab-04` fails with HTTP 409 and leaves version 5 open. `LAB-06` closes version 6. The inbox shows one correction. These actions record a handoff locally. A reference alone provides no evidence of acceptance by the recipient.
5. Open **Reconcile inventory and four routes**. Add a five-piece reservation named `crew-1` on day 11. Check **Source stock totals** against the exercise controls of three movements and −5 closing pieces. A mismatch or a receipt from a different location withholds inventory valuation and proposed lots. In a real review obtain those totals from the independent stock record.
6. Use a minimum lot of one and alternative lead times of 1, 3 and 21 days. After the day 10 trigger, available stock drops to −6 on day 11 and rises to −5 on day 12. Reaching one piece takes seven pieces on day 11 or six on day 13. Day 31 falls beyond the horizon and has no estimate. Issue three against `crew-1` on day 12 and reverse the issue on day 13. Increase the control count for each movement. The reservation falls to two and returns to five. Free stock closes at −5 in both versions. No stock moves or orders are placed.

### Reconciliation and timing receipt

The [benchmark](../../scripts/enterprise/planning_benchmark.py) uses seed 71401. The 100 jobs use 10 machine, operator and tool sets over 14 shifts. The original aggregate case and the new per-order case share job definitions. The checks independently sum each batch, reject overlaps and missed deadlines, verify one attribution per order and require the exception to remain visible.

At revision `0675cb3b`, the 100 postings covered 26,895 accepted units after 10 returns. The scenario allocated 3,383 cents of shared charges, including setup, inspection, rework, qualification, implementation, tooling and freight. A tax already in the invoice stayed out of the extra charges. Actual cost totaled 37,665,383 cents with zero residual. The simulated difference of 16,124,617 cents remained outside realized savings. Searching for `order-099` and raising its posting by $0.02 isolated exactly one flagged order and suppressed that difference.

For the comparison with `6bfc590f`, the earlier sample inputs were frozen in both runs. Five paired launches of 21 warm measurements gave 1.110 ms before and 1.058 ms after for the original 100-job case. The per-order check is a new workload. Its initial local median was 1.299 ms. One repeat reached 1.569 ms, which triggered the 20% investigation. Five further launches of 21 runs with identical input and output hashes produced a pooled median of 1.276 ms and process high-water memory of 48,578,560 bytes. The slowdown did not persist across these launches. These timings cover in-process synthetic calculations only.

The integrated run at `82458991` passed 250 backend tests, seven lab cases and seven form tests. Browser runs checked 31 guided-example assertions, 130 planning assertions, 43 portfolio assertions, 61 transfer assertions and 13 visible-list timing assertions. The [61 quality assertions](quality-evidence.md) ran separately. The [industry checks](industry-verification.md) describe the spares and fixture cases.

Disabling four checks in an isolated copy of `82458991` caused four of five targeted tests to fail. They caught the missing inspection warning, freight omitted from the fee limit, earlier commitments omitted from shift length and reuse of an outdated limit. An earlier exercise weakened four guards across qualification, reversal validity, order tolerance and usage identity. Seven tests failed. Restoring those guards gave 34 passing portfolio cases.

In an isolated copy of `b63475fa`, weakening eight checks caused 13 failures among 20 targeted tests. These covered historical version selection, incomplete certificate evidence, independent quality roles, altered journal entries, changed calculations, review expiry on retry, review after rejection and the review fingerprint on downloads. The full unmodified suite passed.

For the planning changes through `49eb82a4`, 180 planning tests, 12 form checks and 437 signed browser checks passed on disposable local services. The latter include 59 in the plant exercise. The browser checked a 320-pixel right-to-left layout and native 200% desktop zoom. An isolated copy with checks weakened for staffing, proposed openings, duplicate references and fully returned units failed seven of 41 portfolio tests.

Using the same synthetic inputs as `2195677e`, nine measured runs yielded medians of 1.033 ms before and 1.073 ms after for 100 jobs, and 1.402 ms before and 1.273 ms after for their postings. Input and output fingerprints matched for both workloads. Process high-water memory after the posting case was 50,954,240 bytes. These measurements exclude browser, database and network time.

For the changes through `7c71caf3`, 190 planning tests, 14 form tests and 538 signed browser checks passed. The 69 disruption checks include 320-pixel right-to-left layout, 200% desktop zoom, replay and denial in another organization. In a separate copy, five weakened guards caused five failures in 49 [portfolio tests](../../backend/tests/test_planning_portfolio.py). They caught recovery after expiry, missing certification, duplicate machine capacity, a receipt from another location and use of the trigger balance instead of the arrival balance.

Against `b959713c`, nine warm runs gave local medians of 1.392 ms before and 1.272 ms after for 100 jobs, and 1.542 ms before and 1.603 ms after for postings. The input and result fingerprints matched on all five benchmark fixtures. These measurements concern the calculation process only.
