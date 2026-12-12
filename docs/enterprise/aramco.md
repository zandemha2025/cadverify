# Plan a noncritical spare-parts pilot for Aramco

Can an inventory planner find a local alternative for an obsolete spare and show why procurement should pursue or reject it?

Start with a fabricated store-room label holder at two fictional sites. Use the `spares` case in `scripts/enterprise/lab.py` for the local exercise. The example below extends that exercise into an acceptance test. No customer records, supplier contacts, paid datasets, or live interfaces are needed.

Keep the first pilot read-only. Exclude pressure boundaries, lifting parts, load-bearing parts, hazardous duties, safety functions, and operational technology. If criticality or intended use is unknown, assign the part to the asset owner for classification. Leave stock levels, orders, and released drawings unchanged. A qualified customer representative must approve the scope before a real pilot.

## What the public sources establish

| Public evidence checked on December 11, 2026 | Product requirement to test with the buyer |
| --- | --- |
| [Aramco supplier registration](https://www.aramco.com/en/what-we-do/suppliers/become-a-supplier) varies by location and supplier type. [Aramco Europe](https://europe.aramco.com/en/what-we-do/suppliers/aramco-e-marketplace/e-marketplace-faqs) distinguishes registration from plant qualification for approved materials. [Aramco India](https://india.aramco.com/en/what-we-do/become-a-supplier/faqs) defines 9COM as a commodity class and 9CAT as a catalog item. | Keep company, facility, commodity class, and item separate. Ask procurement which qualification scope and approved list govern each site. The regional examples do not determine the contract. |
| [Aramco describes iktva](https://www.aramco.com/en/what-we-do/commercial-ecosystems/iktva) as a localization program. [Its participation guide](https://malaysia.aramco.com/en/what-we-do/commercial-ecosystems/iktva) describes a supplier survey and certification by a listed audit firm. | Show spend associated with documented local work. Keep official scores in a separate, evidence-backed field. A Saudi address cannot establish local value added. |
| [SACS-210, February 2026](https://www.aramco.com/-/media/downloads/working-with-us/ccc/sacs-210-third-party-cybersecurity-standard.pdf#page=3) includes SaaS in cloud computing. The [certificate program](https://www.aramco.com/en/what-we-do/suppliers/supplier-resources/cybersecurity-compliance-certificate-program) calls for classification with the Aramco sponsor, cumulative controls across applicable classes and authorized assessment. Critical Data Processor classification requires CCC+ with on-site assessment. | Treat cloud as a candidate classification. Obtain the sponsor's template and applicable version before claiming a certificate path. Do not infer Critical Data Processor status from CAD alone. |

The workflow below is a proposal. The sources establish no engagement, internal approval matrix, approved plant list, hosting authorization, or access to customer data.

## Run the local exercise

1. Import two invented part IDs with the same geometry. At site A, tag the use as noncritical. At site B, leave criticality empty. Use mock identifiers such as `DEMO-COM-01` so nobody can mistake them for an issued code.
2. At site A, set usable stock to six, reserve two, and enter demand for five on day 10. Add one confirmed receipt on day 12. The expected shortfall is one on day 10. The planner must still see the missed date on day 12. Site B remains blocked.
3. Give plant X an expired approval and plant Y a current approval for another class. Leave both prices blank. Expect zero eligible alternatives, two distinct reasons, and no dollar savings.
4. Add a matching synthetic qualification for plant Y and an inspection plan. Expect a request for independent review. Then change the drawing revision. The earlier review and any draft referencing it must become stale.
5. Restore a consistent snapshot. Schedule two jobs against the same remaining four machine hours. Each requires three hours by the same deadline. Show a two-hour deficit and test an alternate date. Keep the supplier lead time unknown unless a dated source supports it.
6. Export an internal review packet with all unresolved inputs, their owners, and the denied transitions. Reimport the same input twice. Expect the same coverage and no additional stock movement, evidence, or approval.

These are proposed acceptance cases. Only behaviors shown by a test receipt count as implemented.

## Build in this order

Effort is an estimate in engineering days for one developer after shared identity, access, evidence, and import services exist. Parallel roles identify who supplies or validates evidence. Local fixtures substitute for their input during development. The estimates exclude vendor onboarding, independent assessment, and customer review.

| ID and dependencies | Owner and work | Evidence that closes the item |
| --- | --- | --- |
| A01 · Start · 1–2 days | Product and asset owner. Define allowed duties, criticality vocabulary, scope, escalation owner, and prohibited actions. Put a server-side scope rule before the comparison and export steps. | Unknown, conflicting, or excluded duties stay in a review queue. No recommendation, package, or reorder action appears. |
| A02 · A01 · 4–6 days | Data engineer. Extend [manifest import](../../backend/src/services/manifest_service.py) with staging tables and explicit mappings to sites, equipment tags, programs, and uses. Separate the use from the [geometry context](../../backend/src/services/part_context_service.py). | Two uses share bytes without sharing operating limits, buy prices, or approval. An unmatched filename stays unresolved. Replaying a source event changes no totals. |
| A03 · A02 · 3–5 days | Configuration manager. Extend [revision links](../../backend/src/services/part_revision_service.py) with a released baseline. Bind CAD, approved drawing, bill of materials, instructions, inspection plan, and applicable specification editions to a revision. | Identical geometry with a changed tolerance creates a new baseline. A superseded drawing invalidates approval and stops package reads. |
| A04 · A02 · 4–6 days | Inventory planner. Import stock movements, issues, reversals, purchase receipts, reservations, backorders, and obsolescence by location. Add an event timeline beside annual demand. | Reconcile opening and closing inventory to the source extract. Preserve late deliveries and missing periods. Resolve the day 10 and day 12 example. |
| A05 · A03 · 4–6 days | Materials engineer and quality lead. Record duty limits, grade, product form, heat treatment, lot, material certificate, required tests, and each standard's edition. Pair every requirement with its evidence, reviewer, and disposition. | The [material filter](../../backend/src/costing/makeability.py) may exclude candidates. A general material flag cannot approve a specific lot or service. An out-of-scope certificate or missing review blocks release. |
| A06 · A03, A05 · 3–5 days | Supplier quality. Build a dated facility register. Match the plant, applicable 9COM or 9CAT, operation, material class, size limits, and qualification period to the line. | A qualified sibling plant cannot lend approval. Test suspended, expired, revoked, missing, and conflicting records at review and again on release. |
| A07 · A04, A06 · 4–7 days | Production planner. Extend [machine load](../../backend/src/services/machine_load_service.py) beyond annual hours. Allocate material, machine, operator, inspection, existing commitments, setup, and transport against dated calendars. | Shared jobs cannot consume the same slot. Removing the sole qualified plant flags dependency and recalculates dates. An unknown queue leaves delivery unknown. |
| A08 · A04, A07 · 3–5 days | Buyer and finance. Compare current stock policy, original purchase, local purchase, and qualified on-demand production. Include one-off qualification, carrying cost, expedited freight, interruption exposure, and disposal. | Show comparable quantities and dates, currency basis, missing costs, and the break-even threshold. Never report realized savings from an estimate. |
| A09 · A06, A08 · 2–3 days | Localization lead. Split documented local work, imported content, unallocated amounts, and evidence gaps. Attach current certified supplier evidence only where supplied. | A local reseller with unknown origin remains unallocated. Moving money between categories preserves total spend. No official iktva score appears without evidence. |
| A10 · A05–A09 · 4–6 days | Engineering, quality, and procurement. Extend [sign-off](../../backend/src/services/signoff_service.py) and [RFQ packages](../../backend/src/services/rfq_package_service.py) with independent role decisions over a frozen packet. Record reasons, exceptions, scope, owner, and expiry. | A preparer cannot approve their own packet. Expired reviews, changed inputs, rejected inspections, and missing qualifications stop release. A temporary exception cannot lift A01. |
| A11 · Start alongside A01 · 3–5 days locally | Security owner. Produce the data-flow matrix below. Exercise the isolation, deletion, and restore tests on disposable files. | Document all untested controls and customer decisions. Local evidence permits a demonstration only. Real-data use awaits the applicable external process. |
| A12 · A10, A11 · 4–6 days locally | Integration engineer and pilot lead. Replay synchronized inventory, product, quality, and purchasing exports. Add connector dry runs and an internal acceptance packet. | Reconcile row counts, units, revisions, and financial totals. Demonstrate one denial, one reviewed candidate, one invalidation, and zero source-system writes. |

## Set the source contracts

Use the following proposed fields in local CSV fixtures first. Every row needs a tenant, source name, source ID, version, effective time, import time, evidence digest, and origin. Mark synthetic rows at ingestion. A missing field stays null. Quarantine duplicate versions with different contents.

| Authoritative owner | Required data when available | If access is unavailable |
| --- | --- | --- |
| Maintenance and enterprise resource planning | Plant, store, equipment tag, material ID, unit, movement ID, signed quantity, reservation link, receipt status, due and actual dates, replacement ID, discontinuation date | Generate dated receipts and reversals locally. Show a scenario range. Never infer demand from CAD upload count. |
| Product lifecycle management | Document number, revision, released status, effectivity, part-use ID, source hash, drawing hash, supersession, approved substitutes | Use local sample geometry plus invented revision pairs. Treat file-stem matches as suggestions. Require a human to confirm interchangeability before consolidation. |
| Quality and engineering | Medium, temperature range, pressure basis, corrosion and sour-service declarations, certificate issuer, lot, method, acceptance criterion, measured result, unit, inspection record, deviation closure | Exercise missing and expired documents. Store only authorized references to restricted standards. Missing applicability or inspection evidence stays open. |
| Procurement and supplier quality | Vendor, facility, scope, approval source, expiry, commodity, item, process, quantity, price, currency, freight terms, validity, promised date, purchase order and receipt references | Use invented facilities and dated offers. An anonymous reply stays unverified. Keep the supplier search empty when no qualified source is known. |
| Finance and operations | Dated holding rate, landed cost, overtime, expedite premium, interruption hours and approved cost per hour, inventory floor, service target, actual invoice | Leave savings blank and solve for the maximum affordable alternative. Display hours separately when the hourly rate is unknown. |

Start with [read-only SAP and Windchill adapters](../../backend/src/services/connector_adapters.py). Their product and bill-of-materials previews do not provide the remaining feeds. Add separate movement, inspection, sourcing, and work-calendar imports. Keep source keys intact. If an upstream revision changes during review, retain the old packet for history and require a new comparison.

## Show the planner what would change

Compute available units by date using opening usable stock plus confirmed receipts through that date, less uncovered reservations and demand. Count each requirement once. Display the first shortfall, duration, and affected use. Show historical receipt lead times with sample counts. Without receipt history, label each assumed date.

Compare alternatives over the same horizon. Multiply average inventory value by the annual carrying rate and the year fraction. Add landed purchases, qualification, and incremental rush costs once. Show downtime exposure separately as attributable lost hours times the approved rate. Without an agreed probability model, label this a scenario. Distinguish cash released by lower inventory from annual expense reduction.

If a supplier price is missing, subtract the alternative's known non-unit costs from the comparable baseline and divide by required good units. Show the result as a price ceiling only when all other costs are known. If the denominator is zero, the baseline is absent, or cost categories differ, list the missing evidence instead. Require a documented trial, inspection acceptance, a fallback source, and inventory-owner approval before recommending less stock.

## Keep pressure work separate

The branch adds a separate trial under **Specs**. The [stored-source endpoint](../../backend/src/api/part_recheck.py) requires an explicit rated pressure and grade. An STL also requires declared units. The trial writes no service limits, approval, or cost decision. It can decline uncertain geometry. The [review pack](../review/pressure-screen-review-pack.md) remains unreviewed. Keep pressure service outside this pilot even when the measured wall exceeds the estimate.

For later research, have a qualified independent reviewer label reference cases before viewing the results. Include off-center bores, unsupported shapes, uncertain inputs, temperature limits, and marginal cases. Report false positives, false negatives, and declines separately. Retain the reviewer, reference edition, expected values, and discrepancy record. A numerical regression test cannot substitute for that review.

## Gate real data separately

Map every data copy, including uploads, derived meshes, worker queues, logs, backups, support tools, downloads, and subprocessors. Record the operator, region, retention, key owner, and deletion path for each. Map the applicable [SACS-210 controls on pages 9–11](https://www.aramco.com/-/media/downloads/working-with-us/ccc/sacs-210-third-party-cybersecurity-standard.pdf#page=9), including provider audit evidence, storage safeguards, key management, tenant segregation, and geographic restrictions. Control TPC-2.30 describes restriction capability. Confirm allowed countries with the sponsor for this deployment.

Exercise tenant separation and access revocation with invented files. Restore an encrypted sample backup. Verify retention and deletion on restored copies. Record actual recovery time and the last recoverable change. Keep customer files out of hosted sandbox tools. Stop before a real trial if the provider cannot demonstrate required controls.

The local budget is **$0 in new purchases**. Provider attestations, audit fees, access to standards, engineering review, vendor test tenants, and site inspections depend on outside parties. Leave their cost and dates unknown until the sponsor or provider supplies them. A useful zero-budget endpoint is a reproducible list of viable research cases, disqualifications, and evidence requests.
