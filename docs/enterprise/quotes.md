# Validate supplier prices without buying a dataset

Start with a disposable local organization and one invented fixture. You can prove that a quote reaches the correct part and stays out of calibration. **Until a buyer or supplier supplies authorized evidence, show price estimates as unvalidated and leave measured savings blank.** The founder needs no supplier contacts for the first test. The plan assumes $0 in new spending. Partner time and access remain uncertain.

Use [named requests and the evidence register](supplier-evidence.md) for controlled work. Follow the [offline scoring procedure](offline-study.md) for a blinded study.

## Exercise a legacy link with test data

1. Check a test part named `fixture.stp` locally. Select aluminum and price 420 units. Save the decision.
2. In the local app, select **Make outside** with a route the decision priced. Share the record for 420 units. Keep CAD and cost sharing off. Use a second local browser profile as the supplier.
3. Verify the process and quantity before entering a fictional price. Submit twice with the same values. Expect one unverified response. Change the price and expect two responses. Check **Shop**, **Actual costs**, then **Logged actuals**. Both replies must stay out of comparisons and recalibration.
4. Change the annual volume after sharing. The original request must retain its scope. Create a new link. The old link must reject another submission.
5. Repeat without a selected outside route. The supplier must choose a process. A missing quantity, unknown material class, or old link without a frozen request disables replies.
6. Exercise the import separately. Save the following lines as `demo.csv`. Use **Import actuals** and verify **Kind** maps to `test`. Keep this exercise in a disposable organization. Synthetic records can affect experiments even when excluded from validation.

```csv
File name,Quantity,Process,Cost each,Kind,Reference,Notes
fixture.stp,420,cnc_5axis,12.75,test,DEMO-A-001,Synthetic workflow check only
fixture.stp,420,cnc_5axis,13.50,test,DEMO-B-001,Synthetic workflow check only
```

The first example demonstrates data handling. A second fictional response does not add an independent supplier. For an automated replay, use the [public route tests](../../backend/tests/test_quote_back.py) against a disposable PostgreSQL database at schema head. The command assumes the backend virtual environment is active and `DATABASE_URL` points to that disposable database.

```sh
(cd backend && PYTHONPATH=. python -m pytest -q tests/test_quote_back.py tests/test_supplier_holdout_gate.py tests/test_actuals_bought.py)
```

## Get evidence without a founder supplier list

Ask a potential pilot buyer to compare one **completed** purchasing decision with a frozen ScaleCAD prediction. A purchasing analyst can use existing records and retain the supplier identities. Avoid commissioning speculative bids. Obtain permission for each use before moving any data. This is a suggested request, unsent.

> Could your purchasing analyst choose one completed, low-risk fixture order? We can test the import with an invented row first. If approved, keep the drawing, prices, and supplier names in your environment. Freeze the drawing revision, quantity, process, terms, and an anonymous supplier code. We will lock the estimate before your analyst reveals the comparison. You can decline any use beyond this private evaluation.

| If the buyer has | Who does what | Evidence you can claim |
| --- | --- | --- |
| No shareable files | Product runs the synthetic exercise. The buyer reviews the proposed field names. | Workflow behavior only |
| Purchase orders or invoices | Procurement exports one closed line and checks it against the received quantity, unit, and revision. | A historical transaction. Track a purchase order separately from an invoice. |
| Historical RFQ responses | Procurement retains all eligible offers and declines in the selected period, including losing bids. Assign stable codes for independent suppliers. | A dated quoted price for each matched offer |
| A live purchase | The buyer uses its existing sourcing channel and normal approval process. Keep our prediction hidden until bids close. | Prospective comparison after the buyer confirms the terms |
| Factory job logs | Operations exports setup, good output, scrap, actual machine hours, and inspection time. | Internal job performance. Separate this from supplier prices. |
| Confidential records that must stay on site | The buyer runs an approved local build or compares exported predictions offline. An authorized reviewer inspects originals there. | Only the reviewed result that the buyer permits. Without review, report a private trial. |

If nobody participates, keep the workflow demo available. Use public benchmarks for tests of geometry or sensitivity. Leave the supplier accuracy gate closed. A hosted sandbox cannot supply evidence, independent review, or permission.

## Prepare a private evidence register

The partner stores the originals and the code-to-name mapping in its own approved location. Use one line per offer, revision, and lot. This optional custodian worksheet stays outside the product. The controlled importer publishes its own CSV header. Keep it outside Git and external AI tools. Record who may see it, the allowed purposes, expiry, deletion contact, and whether a hold applies.

```csv
evidence_id,kind,part_code,revision,cad_sha256,drawing_sha256,spec_revision,process,material_grade,finish,inspection,site_code,supplier_group_code,lot_qty,unit,currency,unit_price,tooling_once,setup_once,freight,tax,terms,valid_until,quoted_at,lead_days,lead_basis,source_doc_sha256,permission_ref,split,reviewer,reviewed_at
```

1. The buyer assigns stable aliases. Put subsidiaries of one supplier in the same group. Retain the quote reference, date, and file digest. The CAD digest identifies the geometry. The drawing and specifications determine which revision the price covers.
2. The engineer checks quantity per order, units, process, grade, tolerances, finish, inspection, revision, and delivery location. Keep annual demand separate. If terms differ, record a reason and exclude the comparison.
3. Procurement checks currency and the price basis. Keep the original amount. Record the conversion rate, source, and date if converting to USD. Omit rows without a documented conversion. Separate freight, tax, minimum charges, and tooling. Leave missing figures blank. Never assume a blank charge is zero.
4. Compare recurring USD per accepted unit on both sides. For an all-in order comparison, add each separately stated one-time charge once and divide the order total by accepted units. Skip that comparison if tooling is shared and allocation is unknown. Report quoted lead days separately from observed delivery dates.
5. The reviewer records **accepted**, **needs evidence**, or **rejected**, with a reason. Keep the rejection count and unmatched rows. Store holdout prices outside the application and all tuning data.

## Keep older actuals separate from the controlled register

Use this header in a separate export for **Shop**, **Actual costs**, **Import actuals**. The [importer](../../backend/src/services/actuals_service.py) accepts CSV or the first sheet of an Excel file.

```csv
File hash,File name,Part number,Quantity,Process,Cost each,Kind,Reference,Date,Notes
```

- Use the checked CAD digest as **File hash**. Set **Reference** to a stable, unique offer revision, for example `SUP07-RFQ31-L2-R1`. Retain supplier identity separately. A file name alone cannot prove revision identity.
- Map **Kind** explicitly to `quote` for verified offers, `invoice` for supplier invoices, `actual` for internal job costs, or `test` for invented rows. Avoid the default if a cell is blank. Use the confirmed process code. Avoid the engine's suggested process for historical records.
- Keep the price in USD. **Cost each** is for one part. Use **Cost per 100** for a price per hundred or **Total cost** for the entire order. At 50 parts, $500 per hundred means $5 each and a $500 total means $10 each. The preview checks that mapped amounts agree and rejects conflicting currency labels.
- For shop jobs, label machine time in hours, minutes or seconds. At 50 parts, 900 under **Cycle time (seconds)** means 15 minutes per part. Under **Total machine time (seconds)** it means 18 seconds per part. If two columns disagree, check the source before selecting just one. Convert other units before importing.
- Check part, material, lot size and method against the register. If the saved class is missing, the importer can fall back to polymer. Hold that row until corrected. Give each revised offer a new reference.
- Confirm submitted, imported, rejected, and retained counts. Compare the IDs and values with the source export. A successful import count alone can conceal repeated rows. Record who performed reconciliation. Deliberately replay the same file in a disposable organization before allowing automated imports.
- The comparison screen uses the current outside price for the part. The local change skips a different process or quantity. It cannot guarantee the same commercial terms, drawing revision, or historical rate card. Use frozen predictions and the register for a blind study.

## Run a blind study

The following sequence proposes an evaluation method. The [release contract](../SUPPLIER_HOLDOUT_EVIDENCE.md) and [validator](../../backend/src/costing/supplier_holdout.py) specify the numerical gates.

1. Before looking at prices, procurement freezes a period, eligibility rules, and list of independent parts. Group copies, related sizes, revisions, shared tools, and mirrored geometry before splitting. Keep a whole group in one split. Reserve the test set before adjusting rates, prompts, process selection, or formulas.
2. A data custodian withholds supplier prices and identities. Engineering saves the exact release commit, configuration, rate-card version, scoped inputs, predictions, intervals, and declined predictions. Record the digests and time before unblinding.
3. The buyer verifies independent supplier counts and checks source permissions. A practical target is 10 CNC, five additive, and five injection-molded parts, with at least three independent suppliers represented **within each family**. The gate requires at least 20 independent parts overall. It does not require three bids per part. More bids on one fixture cannot replace additional independent parts. Use specific coded identifiers for the reviewer, custodian, groups, source lines and permissions. The total supplier count cannot exceed the sum of the family counts. A buyer must check independence across aliases.
4. Prespecify one comparable lot and process per part. Use the median eligible offer per part as the target so a part with many bids has the same weight as another. Retain every offer and also show the supplier spread. Record coverage, exclusions, and every declined prediction by family. Do not replace hard cases after seeing results.
5. Compute signed error as `(prediction - target) / target` for a positive target. Use the mean absolute error fraction across parts for MAPE. For P90, sort absolute fractions and use rank `ceil(0.90 × n)`, counting from one. Show per-family medians of signed errors. Report sample counts and uncertainty by resampling independent part groups. If a single supplier dominates, repeat with that supplier omitted and report the loss of coverage.
6. Require overall MAPE at most 30%, overall P90 at most 50%, and median signed bias within ±25% per family. Show family-level MAPE and P90 too. The offline verifier recalculates the metrics from the private files. The deployment gate checks the signed aggregate, family bounds, freshness and exact release. It cannot authenticate the underlying suppliers. An accountable reviewer checks the underlying data, licenses, split, calculations, and exclusions.
7. A failing, underpowered, or inaccessible study stays unvalidated. Investigate using development data. If a holdout informed tuning, retire it and recruit a fresh one. Keep signed approval and hashes of corpus, quotes, results, and approval separately. Use the exact summary schema for the 40-character release commit. Regenerate per release. Evidence must be current, at most 30 days old, unexpired, and valid for at most 90 days.

The [AWS commercial workflow](../../.github/workflows/aws-commercial-promote.yml) checks the protected v2 summary and detached reviewer signature at staging and production. Verify the actual deployment route separately. An ordinary Render deployment does not establish that the commercial study ran. The [in-house recalibration floor](../../backend/src/services/groundtruth_service.py) requires eight costable jobs and three held-out residuals for a method. The supplier study has separate requirements. The [in-house calibration proposal](../../backend/src/services/accuracy_service.py) excludes bought costs. Keep anonymous responses, private comparison records and blind holdouts out of live fits.

## Check implementation against the original plan

The estimates below describe the original plan. The linked workflows run locally with invented fixtures. They still require authorized source records and independent review for real use.

| Work and owner | Dependency | Estimate | Evidence of completion |
| --- | --- | --- | --- |
| Q01 · Procurement product lead and backend engineer add a named supplier inbox with separate invitations, expiry, revocation, and immutable offer revisions. | Approved identity and access model | 5 to 10 | Two suppliers submit the same amount independently. Both offers survive. A revoked invitation cannot reply. |
| Q02 · Data engineer adds an evidence register, permission scope, reviewer, and expiry checks. | Approved retention and deletion policy | 5 to 10 | Missing rights, withdrawn permission, ambiguous revisions, stale records, and unrelated tenants cannot enter training or release evidence. |
| Q03 · Manufacturing engineer adds weldment-specific requests and verified `weldment_fab` records. | Confirmed fabrication scope, shop process, lot size, inspection, and approved cost breakdown | 3 to 6 | A material-only estimate cannot earn a complete fabrication comparison. A verified job links to one immutable assembly revision. |
| Q04 · Backend engineer adds a staging preview that rejects absent material, currency, process, supplier code, and unit basis. | Register and import mapping | 3 to 6 | Replay tests cover duplicates, changed references, concurrent submissions, and a partial failure followed by retry. |
| Q05 · Evaluation engineer and independent reviewer build offline scoring with a frozen prediction manifest and recomputable digests. | Reviewed, licensed, blinded holdout | 5 to 10 | A second reviewer reproduces scores. A changed digest, split overlap, expired approval, or wrong release fails verification. |

In this branch, the [reply handler](../../backend/src/services/quote_back.py) accepts only frozen requests. It treats identical submissions on one link as retries. The buyer must confirm identity and terms independently. Old replies stay excluded from future calibration through the reserved source tag. Review previously applied calibrations separately. Old links require reissue to accept replies. Archived, overwritten rows cannot be reconstructed from these changes.
