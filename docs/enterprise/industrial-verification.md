# Check a spare part without a supplier quote

Open **Decisions → Planning → Reconcile inventory and four routes** in a disposable workspace. The example uses a fictional noncritical store-room label holder. You can save, correct and replay the exercise without vendor access. Use invented records throughout. Saving a scenario retains its attached CSV contents. The exercise cannot qualify a supplier, release a drawing, order parts, change stock or post savings.

## Reproduce a decision

1. Open **Scenario worksheets · CSV**. Choose **Part uses** and **Download current rows**. Keep identifiers as text, including occurrence `01`. The two uses share geometry. Only Tag-A at Rack-A has a noncritical duty in scope. Repeat the exact Tag-A row. **Preview worksheet** reports three rows and two distinct uses. Replacing only the duplicate’s criticality causes a conflict. A blank match or `filename` leaves the use unresolved.
2. Download **Lot measurements**. Change the measured value from 30000 to 30051, leave the claimed disposition alone and preview. Save version one. The fictional measurement exceeds the required range of 29950 through 30050 micrometres. The lot stays on hold even though the row says `accepted`.
3. Change only the value to 30050. Preview and save version two. The measurement matches. A file naming a different certificate, lot, site, issuer or baseline is rejected. Version one remains readable and replayable. Its review packet is out of date.
4. Under **Scope and stock policy**, change **Drawing tolerance** from 50 to 25 and run again. Save version three. **Compare drawing and certificate** shows two different baseline hashes. The measurement still falls inside the original inspection range, but the old certificate no longer applies. The exercise never infers new inspection limits from a changed tolerance.
5. Reopen the original exercise. Download **Supply costs** and clear only the local unit price. Preview. **Cost breakdown** shows the known charges. Blank freight removes the price limit. Zero freight means you have explicitly assumed no charge.
6. Download **Plant scope**. Change Y’s `valid_through` from 30 to 11. Y qualifies at review on day 10 and fails at the proposed release on day 12. A revoked Y also removes availability and any supplier delivery date. **Stock movements** still shows the one-piece shortage on day 10, followed by zero closing pieces after the receipt on day 12.
7. Reopen the original exercise. Under **Capacity and cost**, clear **Capacity calendar site** and run again. Y remains eligible but no shifts, arrival or on-demand price apply. The stock route still totals $100.25. Restore the physical site ID `Y` and set **Transport minutes** to 25. The modeled arrival moves to minute 410 and the on-demand total returns to $96.25.
8. Set **Mill free minutes** to 360. Each of the two jobs needs 180 minutes of machining and five minutes of setup. The shift windows fit both jobs, but the mill is ten minutes short. Check that the stock route keeps its $100.25 total. The on-demand route has no arrival, price or limit. Set 369 to see a one-minute shortfall. Leave the field blank to check the unknown case.
9. Enter 370 minutes. Arrival returns to minute 410 and the on-demand total returns to $96.25. Raise **Setup minutes per job** from five to six. The two jobs now need 372 minutes. Delivery is unconfirmed again.

**Detach** keeps worksheet values as editable assumptions. Older saved versions retain the original bytes and digest. To restore the original artificial evidence after changing scope, reload the bundled exercise. A hash supports comparison. It cannot authenticate an issuer, commercial term or reviewer.

### Why the limits differ

| Assumption | Calculation against a $100 lot of ten pieces | Result |
| --- | --- | --- |
| Trial in **Capacity and cost** | Subtract $3 freight and $12 qualification. Divide $85 by ten. | $8.50 per piece. An assumed price of $8 produces a modeled $5 difference for the lot. |
| Local route in **Supply costs** | Subtract $3 freight, $0.50 disposal and $0.75 interruption. Assume zero carrying and qualification cost. Divide $95.75 by ten and round down to cents. | $9.57 per piece. Without a price the total and difference are unknown. |
| Local route with $9.20 entered | Ten pieces at $9.20 plus $4.25 in charges. | $96.25 total and $3.75 estimated difference. |

The trial and each route have separate price inputs. No amount counts as a realized saving. The basic **Try spare parts** starter uses assumed quantities. For a full item or inspection reconciliation, the source must independently supply opening and closing stock, movement count, currency and lot total.

## Use the same worksheets offline

Run from the repository root with backend dependencies installed. The five sheets use the [same parser](../../backend/src/planning/worksheets.py) as the signed preview. Each UTF-8 CSV allows up to 500,000 bytes and 1,000 data rows. There can be up to 128 distinct measurements and 32 distinct route and plant combinations. The combined inputs, including the attached source files, must fit within 1,000,000 bytes. Enter monetary values as whole cents and keep empty cells for unknown amounts.

```sh
set -eu
umask 077
out=$(mktemp -d /tmp/sc-spare.XXXXXX)
py=backend/.venv/bin/python
example=scripts/enterprise/planning_examples.py
for sheet in usages movements plants inspections offers
do
  "$py" "$example" spares-replay --template "$sheet" > "$out/$sheet.csv"
done
"$py" "$example" spares-replay --evaluate \
  --worksheet usages "$out/usages.csv" \
  --worksheet movements "$out/movements.csv" \
  --worksheet plants "$out/plants.csv" \
  --worksheet inspections "$out/inspections.csv" \
  --worksheet offers "$out/offers.csv" > "$out/result.json"
echo "$out"
```

Omit `--evaluate` to emit a preview request. The older `--table` and `--replace` options use a different CSV format. Keep those separate from browser worksheets.

## What the local evidence covers

The [industrial browser exercise](../../scripts/enterprise/industrial-browser.mjs) runs against signed loopback services using a private tenant. [Calculation tests](../../backend/tests/test_planning_industrial.py) and [PostgreSQL tests](../../backend/tests/test_planning_industrial_pg.py) check source controls, corrections, role boundaries and historical access. The [earlier industry map](industry-verification.md) covers the connected four-export pilot and separate role reviews.

| Work | Observable result and boundary |
| --- | --- |
| A01–A03 | [Scope and drawing checks](../../backend/src/planning/industrial.py) bind a unique use to its geometry, site, program, equipment, occurrence, variant, duty and revision. Ambiguity or exclusion suppresses comparison and packet access. A changed use cannot inherit the original source amounts or lot. Earlier versions created before these checks need recalculation. |
| A04–A05 | [Stock and inspection](../../backend/src/planning/spares.py) count the repeated issue once. An omitted control total, mismatched quantity or a one-cent discrepancy stops source reconciliation. Missing, conflicting or unexpected measurements, a different specification, a late reviewer or unsupported facility hold the lot. |
| A06–A07 | The [dated checks](../../backend/tests/test_planning_industry.py) cover suspension and expiry. The [calendar tests](../../backend/tests/test_planning_calendar_site.py) check two eligible plants and aliases. After Y closes, Z needs its own calendar and cannot inherit Y’s inspection. Missing site IDs, insufficient hours and unplaced operations exclude on-demand delivery. All dates are modeled. |
| A08–A09 | The [report](../../frontend/src/components/v4/decisions/plan-industrial.tsx) separates the trial assumptions from route costs. [Finance](../../backend/src/planning/finance.py) withholds documented local amounts when the source differs. Unsupported origin stays unallocated. No official localization score is calculated. |
| A10–A12 | [Signed API tests](../../backend/tests/test_planning_api_pg.py) and [linked source tests](../../backend/tests/test_planning_exchange_pg.py) cover stale versions, scoped access and independent internal review. The [pilot](../../scripts/enterprise/pilot-browser.mjs) checks source corrections and holds. [Real-data controls](aramco.md#gate-real-data-separately) require separate approval and evidence. |

For the automated checks, run `bash scripts/enterprise/planning_verify.sh` on a disposable local setup with PostgreSQL tools installed. With the isolated V4 application, API and database already running, set `APP_URL`, `API_URL` and `DATABASE_URL` to those loopback services. Run the following from the repository root.

```sh
proof=$(mktemp -d /tmp/sc-industrial-check.XXXXXX)
E2E_ARTIFACT_DIR="$proof" node scripts/enterprise/industrial-browser.mjs
echo "$proof"
```

Read `results.json` for the individual checks and `worksheet-review.json` for the combined file and result digests. Inspect `outside.png`, `corrected.png` and `changed.png` in that order.

At `89c16935` and `136f6877`, the isolated checks ran 243 planning tests, seven standalone lab tests, eleven form tests and 53 industrial browser assertions. The pilot, transfer, planning, guide and footwear journeys added 476 browser assertions. The browser used the planning changes on a private copy of `6d774f32`. The narrow and wide checks covered 320 to 1440 CSS pixels, including right-to-left layout and a long mixed-script equipment tag. Removing the use, baseline and lot-total checks in an isolated copy caused 12 calculation tests to fail.

For the five-file comparison, preserve the generated line endings, change 30000 to 30051 in the inspection and leave the local price blank. The browser and offline calculation agreed on all five file digests and the full [canonical report digest](../../backend/src/planning/common.py), `133d8eaf97f83114f24b46d0b65c131c9a26972e067c28e505c884de139fb562`. Changing line endings changes the file digest.

A customer pilot still requires an approved noncritical scope, controlled drawings and specifications, actual stock history, verified site and certificate records, authorized reviewers, real commercial terms and permission to process the data. No customer, supplier, assessment body or production system participated in these exercises.
