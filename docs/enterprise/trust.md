# Qualify ScaleCAD for restricted engineering data

**Keep both pilots on invented parts until the buyer approves the data boundary.** A safe demonstration lets a reviewer deny a transfer, explain why, and reproduce the decision. It does not require a paid hosting plan or a factory account.

Build S01 first. S02, S03, S04, S05, S06, and S07 can then branch independently. S08 joins the access controls. S09 joins storage and recovery. S10 and S11 exercise operational failures. S12 is the buyer decision. The numbers below are proposed engineering targets for the pilot. Neither customer has agreed to them.

## What we can substantiate

Review date December 11, 2026. Source base `26d4cc649f0bc26df8ffce02aa672d88e03b98b7` plus the local enterprise changes. This review included no cloud account inspection or buyer data.

| Evidence | What it establishes | What to withhold |
| --- | --- | --- |
| [Deployment runbook](../operations/production-deploys.md), [AWS design](../AWS_COMMERCIAL_PRODUCTION.md), [acceptance contract](../PRODUCTION_ACCEPTANCE_CONTRACT.md) | The runbook documents three Render services with manual releases. The AWS design specifies a separate architecture. | Claims that the Render deployment inherits AWS network isolation, key policies, recovery, or promotion checks. |
| [Deployment facts API](../../backend/src/api/deployment_facts.py), [storage adapter](../../backend/src/storage/s3.py), [published data copy](../../frontend/src/components/v4/trust/facts.ts) | The API derives file settings separately from operator declarations. An object storage region can coexist with unknown database, cache, and backup locations. | A complete residency or encryption guarantee based on one region, a screenshot, or an unset field. |
| [Identity lifecycle](../../backend/src/services/scim_service.py), [sign-off](../../backend/src/services/signoff_service.py), [links](../../backend/src/services/share_links.py) | SCIM deprovisioning removes membership and revokes organization keys. The decision policy selects a member or admin threshold. Links can be opened without sign-in. | Per-project isolation, independent multi-party review, or knowledge of who read an anonymous link. |
| [Audit service](../../backend/src/services/audit_service.py), [part deletion](../../backend/src/services/data_deletion_service.py), [compute budget](../../backend/src/services/compute_budget.py) | The code supports transactional audit records, deletion by organization and file hash, and process-level resource reservations. | Complete read auditing, immutable retention, legal holds, deletion of one site use independent of another, or cluster-wide capacity guarantees. |

**Failure to reproduce first.** Create two fictional programs in one test organization. Give a user access to only one program in the test's expected policy. The current organization roles cannot represent that distinction. Repeat with identical CAD used by both programs. Until S02 passes, keep restricted programs out of a common workspace.

Use [NIST's security and privacy control catalog](https://doi.org/10.6028/NIST.SP.800-53r5) to map requests to owners and evidence. A mapping grants no certification. Ask an Aramco sponsor to confirm the applicable classifications and assessment route under its [certificate program](https://www.aramco.com/en/what-we-do/suppliers/supplier-resources/cybersecurity-compliance-certificate-program). Do not infer a mandatory country from the company name. Nike's [published sourcing expectations](https://about.nike.com/en/mission/initiatives/foundational-expectations-and-code-of-conduct) concern suppliers and facilities. Obtain software, design secrecy, and transfer terms separately.

## Work packages

For each package record the owner, base SHA, candidate SHA, environment, test identities, expected decision, actual decision, redacted evidence, unresolved exceptions, reviewer, and expiry. A founder can own several jobs. Where independent approval is required, a second test account demonstrates the flow only.

### S01. Establish which system holds each copy

- [ ] **Platform owner, first.** Trace upload, URL import, Fusion add-in, temporary chunks, queue, parser scratch files, originals, converted meshes, previews, fingerprints, decisions, ZIPs, PDFs, quotes, webhooks, support tickets, analytics, logs, exports, replicas, and backups. For each record the processor, reason, classification, region, key owner, access route, retention, deletion mechanism, and contract reference.
- [ ] Add evidence dates and version to the private inventory behind `GET /api/v1/deployment`. Keep public facts free of secrets and account identifiers. Reconcile the upload notice, security page, privacy page, and sharing dialog. A package or link can explicitly include original CAD.
- [ ] **Local proof.** Populate storage facts and leave backup retention blank. Check the UI still says unknown. Compare a stored synthetic file digest before and after an authorized download. Verify the default link has no CAD. Reject a release record where web, API, worker, or schema versions disagree.
- [ ] **Customer gate.** Obtain current provider attestations and signed transfer boundaries for all copies, including support access and disaster recovery. Classify each as allowed, forbidden, or unresolved. An unresolved destination blocks real data.

### S02. Restrict a part by program, facility, and use

- [ ] **Backend owner, after S01 and the usage identity design.** Key access to organization, program, facility, part revision, and usage ID. Keep a file hash for deduplication only. Introduce an explicit grant with subject, action, scope, effective dates, approver, and policy version. Deny missing or ambiguous grants.
- [ ] Enforce the same policy in [organization resolution](../../backend/src/auth/org_context.py), searches, list counts, similarity, BOM, previews, raw files, costing, jobs, exports, connectors, and notification links. Recheck permissions at job start and before delivery. Require time-limited, customer-approved staff access with a reason and audit trail.
- [ ] **Local proof.** Run two tenants, two programs each, a shared geometry, an expired contractor, and a service identity. Compare the permitted record IDs and counts to a hand-written matrix. Denied searches expose zero names, prices, previews, counts, or exports. Revoke a grant while an export waits. The job must deliver nothing.
- [ ] Migrate known assignments in a dry run. Quarantine conflicting records. Count every migrated or quarantined record. Scope removal must never delete a file still referenced by another authorized use.

### S03. Enforce identity changes across sessions and keys

- [ ] **Identity owner, after S01.** Exercise [SSO](../../backend/src/auth/sso_org.py), [two-step verification](../../backend/src/auth/two_step.py), and [SCIM users and groups](../../backend/src/api/scim.py) with a local identity provider or contract fixtures. Use [RFC 7644](https://www.rfc-editor.org/rfc/rfc7644.html) for provisioning operations.
- [ ] Define who can use local fallback, recovery, and emergency access. Require an owner, allowed operations, expiry, and rotation for every integration credential. For strict SSO organizations validate the identity provider's MFA policy and test recovery separately.
- [ ] **Local proof.** Create, move, suspend, repeat the suspension, then reactivate a synthetic employee. Test an existing browser, a second browser, an API key, scheduled exports, and an unrelated tenant membership. The first request after confirmed suspension must fail in the affected tenant. Reactivation must not restore old keys. Record event-to-denial latency.
- [ ] **Customer gate.** Repeat in the approved test directory with its group mapping and a named emergency owner. Record the observed directory sync delay. Do not promise immediate upstream delivery.

### S04. Bind processing to a permitted location and key

- [ ] **Platform owner, after S01.** Add a tenant deployment profile covering storage, workers, database, cache, logging, support, and backup destinations. Route operations through it before accepting bytes. For an incompatible residency request, decline ingestion or design an approved separate environment.
- [ ] Verify transport security, object encryption including multipart uploads, database and disk encryption, backup keys, secret rotation, and restricted key use. Offer customer-managed keys only after testing that option. A shared key cannot support a per-customer key-destruction promise.
- [ ] **Local proof.** Use a fake key service and two named regions. Reject an unsupported destination before creating an upload. Rotate a key, verify authorized historical reads, deny the wrong tenant, then simulate an unavailable key. No plaintext fallback. Check temporary files after cancellation.
- [ ] **Real gate.** Require provider configuration receipts, access logs, rotation and restoration results, and buyer acceptance. Obtain a quote for isolated hosting, key custody, and regional redundancy before offering any of them.

### S05. Control retention, holds, and exit

- [ ] **Data owner, after S01.** Add versioned retention rules per data class. Set clock origin, expiry, hold authority, and disposal method. Cover originals, derivatives, orphan chunks, records, audit data, third-party copies, and backups. Require a named legal owner to issue and release a hold.
- [ ] Integrate [deletion previews and receipts](../../backend/src/api/data_control.py) with [deletion jobs](../../backend/src/jobs/data_deletion_tasks.py) and [account deletion](../../backend/src/services/account_deletion_service.py). Check holds again when a queued deletion runs. Distinguish disabled access, pending provider disposal, failed disposal, and completed disposal.
- [ ] **Local proof.** Advance a fake clock across expiry. Place a hold after preview and before execution. Confirm the held item survives, the unheld item expires, retries preserve one receipt, and the other tenant remains intact. Restore an older snapshot offline, replay tombstones and holds, then verify access before reconnecting.
- [ ] **Exit gate.** Produce an authorized export with hashes and record counts. Test buyer import, credential termination, residual backup aging, and a final disposal certificate. Agree on backup windows and exceptions with counsel. Defer destructive tests to disposable fixtures.

### S06. Preserve an audit record without collecting more CAD

- [ ] **Security owner, after S01.** Define an event ID, actor type, pseudonymous principal, tenant, scope, resource, revision, action, result, reason, policy version, UTC time, and correlation ID. Use a non-functional share reference. Exclude bearer URLs, file contents, unrestricted metadata, and secrets.
- [ ] Add events for preview, download, denial, link issuance and cancellation, settings changes, approval, support access, deletion, and export. Distinguish a download authorization from a completed transfer. Use a transactional outbox for retries and an access-controlled export for buyer monitoring. Translate identifiers only for authorized reviewers.
- [ ] **Local proof.** Reconcile ten known actions against ten distinct event IDs. Interrupt delivery, replay twice, and verify no omissions or duplicates. Simulate audit storage failure and block restricted releases. Test CSV safety and canary removal in logs, traces, and exception reports. An external immutable archive needs a separate retention and restore test.

### S07. Isolate the CAD workload and external processors

- [ ] **Runtime owner, after S01.** Extend the existing process budget across workers with tenant quotas. Bound file size, expanded archive bytes, member count, mesh complexity, scratch space, memory, execution time, and retries. Run parsing in a low-privilege process without external network access or unrelated storage credentials.
- [ ] Check [customer sync](../../backend/src/services/customer_sync.py), support, SMS, crash reporting, and browser telemetry separately. Provide an enterprise policy to disable nonessential destinations. Keep CAD and proprietary metadata out of AI services, shared training sets, recordings, and build artifacts. Obtain approval before any change to this list.
- [ ] **Local proof.** Mix normal synthetic jobs, an over-limit job, and a cancelled job across two tenants. Verify budget release after work ends, cleanup on termination, no duplicate billing, and completion of the second tenant's work. Inspect a local capture of permitted test destinations for synthetic canary filenames and notes. Require zero unintended disclosures.
- [ ] **Real gate.** Repeat inside the intended Linux container limits. Supply signed deployment evidence for network policy and the processor list. Keep third-party sandboxes on invented data unless each destination is approved.

### S08. Release to a named supplier

- [ ] **Product and security, after S02, S03, S05, and S06.** Add an organization policy disabling anonymous links on protected projects. Require a verified recipient and facility. Store an immutable manifest of revisions, permitted fields, file digests, price visibility, route, quantity, recipient, expiry, and release approvals.
- [ ] Extend [supplier access](../../backend/src/services/supplier_links.py), [package release](../../backend/src/services/rfq_package_service.py), standalone record links, and the share dialog. Separate preview, download, price visibility, quote reply, and redistribution permissions. Default original CAD and internal costs off. Offer redacted derivatives and recipient watermarks on previews and PDFs. Explain that downloaded files cannot be recalled.
- [ ] **Local proof.** Use the [RFQ checks](../../.cursor/skills/verify-rfq-release/SKILL.md) and the [browser journey](../../.cursor/skills/verify-scalecad/SKILL.md). Extend them with wrong recipient, forwarded invitation, expired facility approval, reviewer reassignment, and withheld CAD. Verify denial on previews, ZIPs, individual files, exports, and submissions. A withdrawn approval must block new access. Measure in-flight behavior separately.
- [ ] **Real gate.** An authorized external reviewer must verify a redacted test package. Keep engineering, quality, procurement, and exception authority separate. Reapproval needs a new immutable record. Hold unverified replies outside calibration.

### S09. Recover a complete tenant

- [ ] **Operations owner, after S04 through S07.** Define data-loss tolerance as recovery point objective, and outage tolerance as recovery time objective. Start with an internal exercise budget of 24 hours of data loss and eight hours to restore a noncritical pilot. Negotiate tighter targets only after measuring the whole path.
- [ ] **Local drill.** On a dedicated disposable PostgreSQL instance, seed an accepted quote, revoked link, pending job, held file, and deleted item. Review the [restore drill](../../scripts/ops/postgres-restore-drill.sh) and use only its default side-database mode on disposable data. Restore files and configuration separately into a disconnected environment. Disable external messages and integrations.
- [ ] Check record counts, file hashes, decryption, outstanding jobs, tombstones, holds, tenant isolation, and previous revocations. Re-run one check and download one allowed test report. Record the newest consistent restored transaction and time to verified service. If any check fails, keep the restored environment offline.
- [ ] **Real gate.** [Render documents](https://render.com/docs/postgresql-backups) plan-dependent recovery windows for paid Postgres and same-region backups. Verify the actual plan. Measure an approved staging recovery, including storage and key availability, twice. Budget for any extra instances before starting. A database restore alone cannot substantiate regional recovery.

### S10. Rehearse an incident

- [ ] **Incident lead, after S06, S08, and S09.** Follow [NIST incident response guidance](https://doi.org/10.6028/NIST.SP.800-61r3) to prepare roles, evidence handling, containment, recovery, and follow-up. Assign a technical lead, alternate, privacy lead, buyer contact, and communication approver.
- [ ] **Tabletop.** A synthetic supplier reports the wrong drawing. Start a UTC timeline. Pause affected releases, revoke access, preserve logs under hold, enumerate recipients and completed transfers, and reconcile the manifest. Check whether other tenants or revisions are affected. Restore access only after the same journey passes independent review.
- [ ] Draft an internal notice with confirmed facts, unknown scope, actions, next update, and owner. No exercise messages leave the sandbox. Use contractual and legal clocks confirmed by counsel. Track detection, containment, evidence completeness, and follow-up test owners. Close when the regression test catches the original scenario.

### S11. Demonstrate service levels and rollback

- [ ] **Release owner, after S07 and S09.** Record release SHA, schema compatibility, image digests, dependency inventory, signed build provenance, and review exceptions. Use [NIST SSDF](https://csrc.nist.gov/pubs/sp/800/218/final) for secure development practices. Test a worker with the prior schema before a rolling upgrade. Make destructive migrations a later release.
- [ ] **Local drill.** Exercise a synthetic upload through completed analysis and result retrieval. Stop a disposable worker, observe the backlog, restart, and confirm exactly one result. Simulate a mixed release. Hold traffic until the web, API, and worker agree. Rehearse a backward-compatible rollback without touching production.
- [ ] **Service objective.** Count a minute as good when the scheduled synthetic journey completes within its agreed deadline. Count missing probes as unknown and as bad for the internal objective. At 99.5% over 30 days, the budget is 216 bad minutes. Track job success, queue age, and latency by file class separately. Collect a full 30 days before quoting measured availability.
- [ ] Start with named business-hours support and an internal one-business-hour acknowledgment target for critical reports. Define the time zone, holidays, escalation, and fallback contact. Do not sell continuous coverage, service credits, or a recovery commitment before funding coverage and agreeing measurement terms.

### S12. Decide whether to accept customer data

- [ ] **Founder, buyer security, and counsel, after S01 through S11.** Assemble an evidence index with redacted results, owners, limitations, dates, open exceptions, and renewal dates. Separate measured results, local simulations, provider assurances, and planned improvements.
- [ ] Obtain the buyer's data classification, allowed providers, regions, approved roles, export rules, retention and hold terms, IP ownership, incident deadlines, exit rights, and required assessments. Record the software agreement, data processing terms, subprocessor schedule, and prohibition on unauthorized reuse. Seek independent review where required. Never represent this plan as an audit report.
- [ ] **No-budget outcome.** Deliver the offline exercise and documented exceptions. Keep external connections off. If a buyer requires independent certification, specialized hosting, insurance, or staffed response, request a buyer-funded pilot or defer that scope. Treat unknown cost as unpriced.
- [ ] **Decision record.** Name the allowed tenant, data class, use, facilities, dates, release, accountable reviewers, excluded operations, stop conditions, and deletion owner. Reopen review on provider, region, scope, or policy change. Expired evidence returns the affected activity to hold.

## Assign the checks before coding

Treat each row as one proposed change. Use the supplied paths as starting points. Keep configuration receipts and customer evidence in restricted storage outside Git. Do not mark a row complete until the corresponding local test, authorized staging journey, and measured limit all pass. A proposed deadline below needs buyer confirmation before it becomes contractual.

| Change | Starting file or test | Additional measurement on the same synthetic corpus |
| --- | --- | --- |
| S01 | `backend/tests/test_deployment_facts.py` and `frontend/src/components/v4/trust/facts.test.ts` | Zero unsupported claims across unknown, local, and cloud profiles |
| S02 | `backend/tests/test_cross_tenant_isolation_w4.py` and `backend/src/api/part_context.py` | Access latency and zero unexplained policy mismatches |
| S03 | `backend/tests/test_scim_tenant_boundary.py` and `backend/tests/test_two_step.py` | Zero successful new requests under the revoked grant after acknowledgment |
| S04 | `backend/tests/test_storage_contract.py` and `backend/src/storage/factory.py` | Upload and export latency during key rotation |
| S05 | `backend/tests/test_data_deletion_pg.py` and `backend/tests/test_account_deletion_pg.py` | Zero missing items in the preservation manifest after two retries |
| S06 | `backend/tests/test_audit.py` and `backend/tests/test_sentry_leak.py` | Complete audit replay within five minutes of simulated recovery |
| S07 | `backend/tests/test_compute_budget_worker.py` and `backend/src/parsers/parse_pool.py` | Peak process memory within configured limits and zero stranded reservations |
| S08 | `backend/tests/test_rfq_release_pg.py` and `backend/tests/test_supplier_links_pg.py` | Export latency and zero new transfers after confirmed revocation |
| S09 | `scripts/ops/postgres-restore-drill.sh` and `backend/src/services/source_artifact_service.py` | Recovery time and loss of confirmed work within the stated exercise budgets |
| S10 | Extend `docs/operations/` with an incident log and decision template | Complete recipient list and a first internal status draft within one exercise hour |
| S11 | `backend/src/api/health.py`, `scripts/deploy_prod.sh`, and `.github/workflows/ci.yml` | No traffic admitted on the synthetic version mismatch and no duplicate jobs |
| S12 | Extend `docs/PRODUCTION_ACCEPTANCE_CONTRACT.md` with environment-specific evidence references | Zero unsigned required decisions and zero expired evidence items |

## Verification record

Run the following from the repository root with the backend environment active.

```sh
(cd backend && python -m pytest -q tests/test_deployment_facts.py tests/test_compute_budget.py tests/test_audit_csv_spreadsheet_safe.py)
```

The initial macOS run passed 59 checks. Three CPU fixture cases failed before the assertions because macOS lacks `os.sched_getaffinity`. A process-local simulation of the missing attribute let the fixtures install their fake CPU topology. All 62 then passed. That exercise verifies configuration handling, simulated capacity decisions, and CSV behavior. It leaves actual Linux resource enforcement, provider settings, buyer identity, legal review, and all proposed drills unverified.

For each implementation run the same fixture on trunk and the candidate before merge. Measure access and export p95 over five alternating sets of 100 requests on the same hardware and data. Investigate a repeatable increase above 20% as a provisional engineering threshold. Record errors and skipped cases separately. An incorrect permission decision fails regardless of latency. Require buyer-facing review for changed disclosure and approval flows.
