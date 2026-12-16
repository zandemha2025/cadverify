# Footwear planning with fictional worksheets

A planner can rehearse a fixture transfer before obtaining any supplier data. Use fictional identifiers, amounts, formulations and report references. Saving a simulation preserves the uploaded rows for everyone authorized to view that scenario. No worksheet can qualify a site, approve a material, reserve a machine, release a drawing, place an order or post savings.

## Reproduce a decision

1. In **Decisions → Planning**, open **Check paired demand and weekly capacity**. Expand **Scenario worksheets · CSV**. Download the family uses. Keep identifiers and sizes as text, including leading zeroes.
2. Duplicate one row. **Preview worksheet** counts nine rows and eight distinct uses. Save version one. Change only the duplicate's unit from `pair` to `piece`. The error identifies row ten. The previous calculation remains unchanged and saving is blocked until you correct or discard the file.
3. Select **Material reports** and download the current rows. Keep the finished material report (RSL) unchanged. Restrict the manufacturing input report (MRSL) to market `NA`. Preview and expand **4 uncovered · MRSL**. The affected European uses are MLEU, MREU, SLEU and SREU. Save version two.
4. Add an MRSL row under a separate reference for `EU`. Keep the same list edition, site, lot, formulation, operation, colorant and applicable use IDs. Set the review day and expiry to day 10. Both lists now cover all eight uses on day 10. Save version three. The earlier version can be inspected and replayed. Its packet is out of date.
5. In **Site permissions**, enter `5:6` under suspensions for site Y. The transfer on day five is blocked even if another facility of the same entity is active. Use **Detach site permissions** to keep values as editable assumptions. Move the planned run to day 16. Both reports need review again.

### Correct a fixture and check shift time

1. Reopen **Check paired demand and weekly capacity**. Under **Fixture assignments**, change MLNA and MRNA to F-03. Keep MLEU and MREU on F-02. Run the scenario. The order still needs 120 medium pairs for North America. A pair from the European market cannot cover that demand. **Refurbish calendar** should have no arrival.
2. In the results, select **Review fixture** for MLNA. The cursor should move to **MLNA · fixture ID**. In this exercise both sides belong on F-02. Restore MLNA and MRNA, then run again. The modeled arrival is 09:42 on day one.
3. Reduce **Shift minutes** from 642 to 641. Earlier commitments take 90 minutes. Refurbishment requires 552 minutes but only 551 remain. Its arrival disappears. The replacement option still shows a modeled arrival of 07:42. It has separate cost and approval checks. Restore 642 minutes and check 09:42 again.
4. In **Edit all inputs**, set `tooling.shift_min` to 60. Keep `tooling.committed_min` at 90. Set `tooling.calendar.batch_size` to 50. Set `tooling.calendar.commitments` to `[{"resource":"tool","start":580,"end":590}]`. Run the scenario. The reservation falls inside staffed hours. Only the new work is short of time. The shift needs 582 more minutes because 30 minutes of earlier work also remain uncovered.
5. Add those 582 minutes and run again. Medium takes three batches of 235, 100 and 68 minutes. Small takes two of 115 and 34. Only the first batch of each size includes setup. Production takes 552 minutes. Delivery adds 30, so the modeled arrival is 09:42. This simulation reserves no equipment.

The [saved estimate checks](../../backend/tests/test_planning_footwear_pg.py) keep the earlier record readable when a fixture or shift no longer supports its arrival. An estimate for the wrong fixture cannot supply a new comparison with returned records.

For weekly demand, use one row per demand ID, use ID, site, week and unit. Left and right pieces need an explicit conversion of two pieces per pair and matching size systems. A change in order quantity also needs fresh weekly capacity. Under **Prepare a frozen estimate**, select a route and save before comparing an invoice return. A blank final price preserves the accepted pair count while leaving the invoice total and difference unknown.

## What the local checks establish

| Package | Observed decision and proof |
| --- | --- |
| N01 | The [family tests](../../backend/tests/test_planning_footwear.py) reject a left piece from one size system paired with a right piece from another. The [browser journey](../../scripts/enterprise/footwear-browser.mjs) keeps 1,000 different use IDs on shared geometry, including `000000`, and checks 880 small plus 120 medium demand rows. |
| N02 | The [signed API tests](../../backend/tests/test_planning_footwear_pg.py) match both selected site and external ID, hold a missing or revoked site and deny prototype-only scope for a trial. The directory and selected job use the [same scope check](../../backend/src/planning/tooling.py). The job owns the dates, line, market and process. Each of four outcomes occurs 250 times in the directory test. “Review” always means simulated review. |
| N03–N04 | The [engine tests](../../backend/tests/test_planning_engine.py) account for event replays, exclusive reservations, service, scrap, setup, skills, inspection and transport. The [planning journey](../../scripts/enterprise/planning-browser.mjs) closes a 162-minute refurbishment gap, then reserves 150 cycles on a 300-cycle tool. The [reservation tests](../../backend/tests/test_planning_tool_life.py) require a 51-cycle shortfall and no arrival. The [transfer journey](../../scripts/enterprise/planning-transfer-browser.mjs) removes the inspector from an exact fit. One physical asset is modeled per tooling case. The separate portfolio schedule does not book live assets. |
| N05 | [Coverage](../../backend/src/planning/material.py) counts only the intersection of named uses and market. Expired, future and incomplete records cannot supply coverage. A current replacement under a distinct reference may cover the same uses. An applicable failure or conflicting reference keeps a hold. Lot-only illustrations establish no individual coverage. A scope exemption needs a reason and reviewer. |
| N06 | The [starter checks](../../backend/tests/test_planning_starters.py) distinguish omitted fees, included charges and unknown prices. The example allows $79.20 above $190.80 against a $270 target. The [scope checks](../../backend/tests/test_planning_industry.py) reject mismatched quantity, route, currency or use. [Omission checks](../../backend/tests/test_planning_tool_bid.py) withhold an incomplete bid. An older starter may display a currency conversion alone. It cannot qualify the price for comparison. |
| N07 | A saved 100-use family contains 52 uses of fixture F-02 and 48 of F-03. Changing one insert reopens exactly the 52 visible IDs. The old eight-use bid stays excluded. The [transfer checks](../../backend/tests/test_planning_transfer_record.py) remove receipt, authorization and receiving inspection independently. Each omission holds production. The eight-use transfer also checks three independent test accounts and a superseded reviewed packet. |
| N08 | All 1,000 unpriced invoices in the browser match distinct production and inspection references. The screen presents the count and lets the reviewer open all IDs. There are zero validation samples and external writes. The [pilot journey](../../scripts/enterprise/pilot-browser.mjs) also checks a wrong revision, repeated rows and correction against the original forecast. |
| N09 | The [benchmark](../../scripts/enterprise/planning_benchmark.py) repeats an unsupported process assessment 100 times. Every result requires process review and every option cost is unknown. The transfer journey checks the packet refusal. |

## Files and verification

The authenticated [worksheet endpoint](../../backend/src/api/planning.py) takes a preview body plus `table`. Omit `source` to download the current table. To preview a replacement, send `source.csv` and `source.file_sha256` for its exact UTF-8 bytes. The [reader](../../backend/src/planning/worksheets.py) accepts at most 1,000 rows and 500,000 bytes per file. Use commas between columns, `|` between identifiers and `start:end` for half-open suspensions. Use the current headers. Case, surrounding spaces and spaces in place of underscores are accepted. The combined scenario with worksheets must fit within one megabyte. Each preview, save and replay checks the file against the table used in the calculation. Industrial cases can use the same controls for plant scope and movements.

The [worksheet controls](../../frontend/src/components/v4/decisions/plan-worksheets.tsx) submit changes through the active user and organization. The [report view](../../frontend/src/components/v4/decisions/plan-material.tsx) shows the run date, uncovered uses, report reasons and reference search. Earlier saved tooling calculations without the coverage check require a fresh version before review or export.

Run from the repository root with the local dependencies installed, PostgreSQL and Redis available, and a non-root test account.

```sh
bash scripts/enterprise/planning_verify.sh
proof=$(mktemp -d /tmp/sc-footwear-check.XXXXXX)
backend/.venv/bin/python scripts/enterprise/workspace_lab.py "$proof" --only footwear planning-timing planning planning-transfer planning-guide pilot
backend/.venv/bin/python scripts/enterprise/workspace_lab.py "$proof" --verify --expect HEAD --only footwear planning-timing planning planning-transfer planning-guide pilot
```

The signed loopback measurements below compare planning sources at `81de1a40` with changes in `a23c51be` and `9a4f443d`. The private build used the baseline archive plus those planning files. The six browser contracts checked 110, 13, 130, 61, 31 and 144 assertions respectively. A negative control marked the 52-use check failed and the verifier rejected it. All 211 planning tests passed against disposable PostgreSQL.

| Workload | Baseline median | Updated median | Proposed ceiling |
| --- | ---: | ---: | ---: |
| 1,000 family, site, evidence, weekly demand and returned rows per file, separately, from file selection through visible results | New worksheet journey | 203, 120, 133, 85 and 129 ms respectively | 5,000 ms each |
| 100 uses, revision D selected through the exact visible list | 111 ms | 110 ms | 2,000 ms |
| In-memory validation of 1,000 uses, sites, reports and invoices | 14.224 ms | 15.044 ms | 5,000 ms |
| Portfolio computation for 100 orders across ten equipment sets and fourteen shifts | 1.786 ms | 1.764 ms | 2,000 ms |
| 100 unsupported process assessments | 25.739 ms | 26.390 ms | 1,000 ms |

Browser timings use one warm-up and five measured runs. The 100-use comparison alternated the two builds with the same input hash. File timings include the signed preview and rendering. The returns test reopens the frozen estimate before each timed comparison. The in-memory comparison used one warm-up and 21 alternating runs per build. Host load varied. These local observations give no production latency guarantee.

A real pilot still needs the buyer's controlled revisions, applicability matrix, current site permissions, actual tool and shift logs, supplier terms, qualified independent review and a held-out production period. No proprietary design, commercial agreement, laboratory decision or verified factory performance is represented here.
