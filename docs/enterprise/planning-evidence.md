# Reproduce a planning decision

The signed-in planning API calculates synthetic scenarios. A reviewer can inspect the same revision later. Linking a usage supplies its revision and accessible source references. The scenario still carries the synthetic label. No route qualifies a supplier or process, releases a part, changes a stock level, sends an order or books a saving.

## Inspect and edit a request

Use a development or test organization. With a signed-in session, `GET /api/v1/planning/examples` lists the cases. Fetch `GET /api/v1/planning/examples/{id}` and send that JSON object unchanged to `POST /api/v1/planning/preview`. Change one field, preview again and inspect `report.sector`, `report.portfolio`, `report.blockers` and the input and result hashes. Preview creates no scenario rows. Add a title and unique command ID before posting the same body to `/api/v1/planning/scenarios` to save a revision. Protected usage linkage requires both `usage_id` and `usage_version`.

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

The [verification script](../../scripts/enterprise/planning_verify.sh) needs local PostgreSQL tools on PATH and a migrated application environment's Python dependencies. It starts its own socket-only database, exercises migrations, runs the signed API tests and removes its database. It prints the private report directory. Pass `--baseline /path/to/earlier/timing.json` to compare the same synthetic inputs. A change greater than 20% in the median warrants investigation. The 100-use server measurement excludes UI rendering.

| Example ID | Change one input | Observable outcome |
| --- | --- | --- |
| `spares-replay` | Change `baseline.heat_treatment` | The baseline digest changes and the certificate no longer matches. Repeated issue IDs still count once. |
| `spares-outage` | Remove `outage_site` | One site returns, three supplier routes regain comparable costs and the transport schedule becomes available. |
| `tooling-family-100` | Return `tool.revision` from C to B | Affected uses fall from 100 to zero. |
| `tooling-ramp` | Subtract one minute from `ramp[1].available_minutes` | The exact fit becomes a hold. The initial case requires 201 starts for 180 accepted pairs, arrives at minute 582 and costs $270 for refurbishment. |
| `tooling-actuals` | Change the matched invoice revision to A in both repeated rows | The known $0.01 per-pair overrun becomes unknown. One wrong-revision invoice was already excluded. |
| `tooling-review` | Supply a passing inspection on the fictional process | Trial data still require process review. Option cost remains unknown. |
| `portfolio-100` | Remove all shifts from `mill-0` | Jobs on the removed resource leave the feasible set. No second machine may claim the same booked benefit. |
| `portfolio-exception` | Remove `outage_site` | Capacity returns. The open exception remains overdue until the owner addresses it. |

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
| A07 | `_load` books labor, equipment, inspection, setup, material and transport. Removing the only site leaves the arrival unknown. | Calendars and queue times need shop records. Elapsed minutes share one origin. |
| A08 | `_alternatives` prices stock, original, local and on-demand routes with item, carrying, qualification, freight, disposal and interruption amounts. The default break-even ceiling is $8.50 each. | Commercial terms, costs, service risk and actual cash impact need owners. |
| A09 | `_economics` leaves $35 of $100 unattributed when only reseller location is given. Local, imported and unattributed spend reconcile. | No official localization score or supplier certification. |
| A10 | `review` binds named engineering, quality and sourcing decisions to the input digest and current usage. A preparer cannot review. Expired and revoked grants do not count. | These are internal simulation reviews. Independent production sign-off is separate. |
| A11 | The [data-flow checklist](aramco.md#gate-real-data-separately), tenant-scoped API tests and separate [recovery drill](../../scripts/enterprise/tenant_recovery.py) address the local boundary. | Verify provider evidence, region, access, encryption, deletion, backups and buyer acceptance separately. |
| A12 | The replay examples reconcile units, currency, quantities, revisions, opening and closing balances and unique row counts. [Staging](../../backend/src/imports/service.py) tests invalidate a linked dataset. | No live vendor connection or writes. A customer acceptance run needs synchronized source extracts. |

### Paired tooling

See the [tooling engine](../../backend/src/planning/tooling.py), [family calculations](../../backend/src/planning/family.py), [versioned scenarios](../../backend/src/planning/service.py) and [strict request fields](../../backend/src/planning/contracts.py).

| ID | Executable check | Remaining boundary |
| --- | --- | --- |
| N01 | Eight stable uses remain separate across size, side and market. A duplicate ID with changed units holds. Piece demand requires matching sides and explicit conversion by week. | An authorized PLM export must establish real revisions, cavity positions and demand. |
| N02 | `_facility` checks site, process, market, line, permissions, expiry and suspension at order, transfer and run. Trial permission cannot cover production. | A buyer controls the site list and disclosure policy. These records grant no file access. |
| N03 | `_cycle_ledger` counts test, scrap, service and reservations. Reuse cannot claim future or refurbishment cycles. Service needs a record. Fees allocate once by starts. | Future service life and book value are assumptions. No cross-scenario physical reservation occurs. |
| N04 | `ramp` balances first-pass output, rework, recovery and scrap by week. `_option_schedule` intersects staffed slots and adds packing, freight and receiving. | The weekly throughput check and elapsed-minute booking are separate constraints. Live calendars need MES data. |
| N05 | `_chemistry` checks RSL and MRSL separately by scoped lot, process, colorant, formulation, edition, use and facility. Missing reports hold. | Applicability decisions, issuer authenticity and lab results need the quality team. |
| N06 | Five routes use one target and deadline. `_bid` requires matching revision, site, quantity, unit and dated FX. Included charges count once. The default fee ceiling is $79.20. | The entered bid is illustrative. Real pricing requires an authorized scoped record. |
| N07 | `_transfer` checks insert, receiving site, inspection, first article, custody dates and receipt identity. Changing a shared fixture lists affected uses. Revisions retain earlier reports. | Browser rendering and customer acceptance are separate. The exported packet is internal only. |
| N08 | `_actuals` excludes canceled, disputed, mismatched and conflicting invoices. It records rejected pieces, delays, rework, downtime and accepted-pair error. | Synthetic invoices yield zero validation samples and no realized saving. |
| N09 | `process_gaps` reports trial material bounds, missing runs and inspection gaps. Unsupported routes withhold estimates and block packet export. | No footwear process is qualified by the fixture. Specialist review and independent trials are required. |

### Portfolio

See the [scheduler](../../backend/src/planning/schedule.py), [portfolio calculations](../../backend/src/planning/portfolio.py), [exception history](../../backend/src/planning/service.py) and [workload checks](../../scripts/enterprise/planning_benchmark.py).

| ID | Executable check | Remaining boundary |
| --- | --- | --- |
| P01 | 441 bounded calendar pairs agree with exhaustive enumeration. A failed transfer batch cannot consume a slot. The seeded workload checks 100 jobs on 10 resource sets and 14 shifts. | Priority-first scheduling has no general optimality guarantee. |
| P02 | `_capital` counts only scheduled, qualified demand once per order and booked job. It separates initial and annual charges, nonpositive returns and discounted flows. | Finance must supply comparable flows and its discount rate. |
| P03 | `_sourcing` groups spend, capacity and demand by ownership, operation, site, region and subcontractor. An outage removes shared subcontractors. | Missing ownership or recovery information limits concentration and timing claims. |
| P04 | `_family` traverses occurrences, flags cycles and mirrors, and withholds net benefit when requirements or costs are missing. | No automatic substitution. The PLM owner controls release. |
| P05 | `_inventory` models shelf life, quarantine, minimum stock, simulated lead times, lots, holding expense and confirmed interruption exposure. | No stock change is authorized. Replenishment distributions need history and service tests. |
| P06 | `_ledger` reconciles ten units, two returns, one setup and a partial credit. It checks dated comparability and allocation residuals. | Approved estimates and realized benefits remain empty without controlled finance evidence. |
| P07 | The exception inbox records owner, due date, escalation, stale version, resolution evidence, elapsed time and observed revision count. Dropping an open exception fails. | One exception per scenario revision. Corrections use a new revision and preserve history. |
