# Connect a buyer without a live enterprise account

Start with a versioned file exchange. A connector is ready only for the specific tenant, source version, permission set, object types and operations actually exercised. The [current adapters](../../backend/src/services/connector_adapters.py) normalize SAP product and BOM data and Windchill parts and usage links. [Transport](../../backend/src/services/connector_transport.py), [credentials](../../backend/src/services/connector_credentials_service.py) and [integration runs](../../backend/src/services/integration_service.py) are starting points. An available adapter, a successful probe, a file rehearsal and a reconciled live sync are four separate statuses.

## Contract and data ownership

A file hash identifies the bytes. A part revision identifies a controlled design. A usage identifies where and why that revision is used. A facility may be approved for only one process or commodity class. A decision binds one usage, exact requirement set and run. All keys below include the organization. Authorization uses server-resolved membership, never a caller-supplied organization alone.

| Record | Key, source of truth and additional fields |
| --- | --- |
| Design | PLM authority, part number, revision and iteration. One approved file or drawing set, SHA-256 per representation, units, CAD configuration, effectivity, lifecycle state and provenance. Related files do not imply interchangeability. |
| Usage | Stable ID for part revision, program, site, assembly occurrence, duty and variant. Capture units per parent, demand basis, validity dates, conditions, buyer and sensitivity. Multiple usages can point at one geometry. |
| Requirement | Versioned specification set for a usage with tolerance, grade, source document revision, exemptions, approver and expiry. Freeze its digest on every run, approval and outbound package. |
| Resource | Plant, work center, machine, tool, fixture, labor skill or material lot. Store calendar time zone, capacity unit, downtime, allocation and reservations with source timestamp. Distinguish planned and actual. |
| Supplier | Vendor master, physical facility, qualification owner, commodity, material and process, capability, jurisdiction, approved dates and evidence links. Supplier group, subcontractors and alternate sites are separate. |
| Commercial line | Buyer system, document, line, revision, purpose, supplier site, currency, quantity, unit, price basis, tax, delivery terms, tooling, freight and date. Confidential bid and invoice access are separate. |
| Decision | Immutable input manifest, model and rule versions, predicted results, omissions, confidence basis, disposition, sign-off events and supersession. A new approval cannot retroactively bless a different snapshot. |
| Outcome | Receipt or operation, accepted units, failed units, returns, time, amount and attribution to one decision or an explicitly allocated set. Financial ledger owns actual spend. |

### I01. Keep one design usable in several contexts

**Owner** backend and data engineer. **Dependency** signed-off key definitions. Start with [part context](../../backend/src/services/part_context_service.py), [revision service](../../backend/src/services/part_revision_service.py), [database models](../../backend/src/db/models.py), [manifest matching](../../backend/src/services/manifest_service.py) and [catalog aggregation](../../backend/src/services/catalog_service.py). Allow 8 to 15 engineering days for the first vertical slice.

1. Add `design_revision`, `revision_artifact`, `part_usage`, `usage_requirements` and `decision_usage` tables in an additive migration. Include tenant-scoped composite foreign keys, effective intervals and an optimistic version. A customer-issued identity mapping needs an owner and evidence. Filename matches go to a review queue.
2. Backfill one **unresolved legacy usage** per existing org and hash. Preserve source fields and old IDs. Never invent a site, duty, released drawing or second demand stream. If multiple candidate revisions match, stop and request adjudication. Provide an import-only preview and row counts before committing a mapping.
3. Introduce scoped reads and writes under `/usages/{id}` and a usage picker on the part. Require version preconditions for writes. When more than one usage exists, a bare file write returns conflict and the permitted choices. No automatic “latest” selection. Scope caches and authorization by org, usage, revision and requirement hash.
4. Carry that identity through recheck, batch, part specs, buy prices, RFQ, supplier reply, actuals, audit, exports and portfolio. Deduplicate geometry work by hash, financial demand by occurrence and period. Never add BOM rollup and flat demand for the same usage. Split repair or replacement history from original build demand.
5. Shadow-read old and new results on a copy. Reconcile hashes, counts, volumes and dollar totals per org. Resolve every unexpected difference before switching one tenant. Freeze writes if switching back might erase a new usage. Keep new records intact and replay the journal before re-enabling old readers. Remove the old write path after all readers migrate.

**Proof** same bytes in two sites with different specs, dates and costs. Change one. Only that usage and descendants become stale. Verify different terms on the two supplier packets, no cross-tenant read, no duplicate dollars, stale-editor conflict, safe rollback and no historical change to the first decision. Follow the [migration exercise](usage-transition.md) to reproduce these cases with disposable data.

## Build one adapter shell

See the [file exchange verification record](import-verification.md) for covered cases and external limits on I02 through I08 and I10.

### I02. Replay, reconcile and quarantine

**Owner** integration engineer. **Dependency** I01 identity contract, S02 for any restricted data. Allow 5 to 8 days. Build beside integration_service, with separate staging and published tables.

* Record each batch with source, tenant, schema version, file digest, row count, as-of time, cursor and actor. Record rows with stable source key, source revision, event time, received time, original unit, normalized value, mapping version, payload digest and tombstone flag.
* Validate schema, currency, dates, time zone, units, decimal conventions, referential integrity and allowed locations. Preserve identifiers as strings including leading zeroes. Keep missing distinct from zero. Quarantine ambiguous matches, unsupported pagination, partial BOM children and stale records. Show errors in the import screen with a corrected-file preview.
* A replay of the same revision and digest is a no-op. Same revision with a different digest is a conflict. Older events remain in history. A newer revision supersedes its predecessor after validation. Never infer deletion from absence in a partial export. Use parent-before-child ordering and a transaction per consistent snapshot.
* Read through the buyer's approved interface with minimal permissions. Record the cursor only after the transaction commits. Retry transient failures with a capped delay. Pause on authentication or mapping errors. Compare counts, totals by currency and unit, revisions, rejected rows and data age to a source control report. Display the last complete sync and suppress affected decisions if freshness expires.
* Local drill with 100 fixture lines, one duplicate, a late correction, one bad unit and an incomplete last page. Reimport twice, interrupt after page two, replay and compare result hashes. Restore the prior snapshot if any unexplained totals change. Keep rejects and original IDs visible. With one critical missing child block that BOM even if the rest of the batch is good.

### I03 to I09. Independent sources after I02

For each row below the first deliverable is a read-only fixture importer plus a visible reconciliation report. Budget 3 to 7 engineering days per narrow file contract. Live access, licensing, mappings and network approval are separate. A local success cannot establish a vendor connection.

| ID and owner | What to request and build | Acceptance in the UI, failure drill and real dependency |
| --- | --- | --- |
| I03 · ERP analyst | SAP material, plant, stock status, base unit, BOM alternative and item effectivity. Map purchase order line, schedule, receipt, cancellation, tax and invoice as separate events. Start with [SAP's purchase-order service description](https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f5d3e1005efd4e86acf9a65abf428082/c89eec80ec2043d980cb7b8c89e0a00a.html). | A partial receipt and reversal reconcile to the ERP in original units and currency. Block mixed pack sizes. Require buyer metadata, test company and read-only account before a live read. |
| I04 · PLM administrator | Windchill part, version, iteration, usage link, approved document, lifecycle and change notice. Extend [current normalization](../../backend/src/services/connector_adapters.py). Check the tenant against the [PTC product domain](https://support.ptc.com/help/windchill_rest_services/r1.6/en/windchill_rest_services/prodmgmtdomain.html). | Releasing B leaves A reproducible. Two iterations with one name cannot auto-merge. Missing access to a child blocks the tree. Verify against the site's installed version. |
| I05 · PLM administrator | Teamcenter item, item revision, dataset, named reference, occurrence, revision rule, variant, change and release state. Use an approved report first. [Siemens' architecture description](https://www.plm.automation.siemens.com/en_us/Images/Siemens-PLM-Teamcenter-Service-Oriented-Architecture-wp_tcm1023-24383.pdf) only motivates the service boundary. | Resolve one configured BOM at a specified date. A revised dataset under the same item must invalidate dependent analyses. Require tenant-specific supported APIs and licensing. |
| I06 · Plant planner | MES operation ID, order, work center, setup, run, downtime reason, disposition, staffed calendar, maintenance and tool reservation. Normalize event time and window. [OPC UA machine monitoring](https://reference.opcfoundation.org/specs/OPC-40501-1/5.2) is a possible mapping reference. | Overlapping downtime, midnight shifts and repeated stops never create more free minutes. Confirm totals against a shift report. Use exported events or an approved broker only. No machine-control channel. |
| I07 · Sourcing lead | RFQ line, revision, recipient site, response, break quantity, valid-through, currency, delivery terms, lot charge, tooling, exclusions, award and supplier parent. Extend [quote capture](../../backend/src/services/quote_back.py). | Two suppliers quoting the same file remain independent. A changed finish or quantity prevents price ranking. Revoke one recipient only. Verify with a buyer-owned test event before any external message. |
| I08 · Quality owner | QMS inspection plan, drawing characteristic, sample count, unit, measured result, first article, nonconformance, deviation authority, expiry, lot, certificate and disposition. | Failed inspection holds the affected lot and dependent candidate. An expired deviation reopens review. Only the designated quality authority closes it. Reconcile against an approved test dossier. |
| I09 · CAD administrator | Test [Fusion integration](../../integrations/fusion360) with a local sample, stable document ID, exported units, revision, display label and artifact checksum. Show the controlled source before upload. | Two exports of the same revision must not multiply demand. Reject mismatched units or stale export. Require signed distribution, site policy and actual host-version testing before claiming add-in support. |

### I10. Controlled write-back

Review the [file exchange results](import-verification.md) before considering any change to an external system.

**Owner** integration lead and application owner. **Dependencies** successful read-only reconciliation for that object, S08, S10, owner approval. Default off. First produce a signed proposal with old and new values, unit, source version, change ticket, actor, independent reviewer and idempotency key. Let the owner preview it. Execute only in their sandbox after explicit authorization. Read back the authoritative value, retain an audit event, and reconcile an uncertain timeout before retrying. For an incompatible change issue a fresh proposal. Stop on any permission mismatch or unintended side effect. No automatic order, stock movement, drawing release or supplier invitation belongs in the initial pilot.

For timing, measure the existing adapter on a frozen 100-line file before edits and repeat on the same host after each change. Add 1,000 and 10,000 lines, capture elapsed time, peak memory, queries and rejects. Investigate over 20% regression at fixed size, any uncapped growth per page or incomplete reconciliation. With no live tenant, explicitly record external timing as unknown.
