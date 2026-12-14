# Trust controls and their verification

**Customer data remains on hold.** These are local engineering results from December 12, 2026. They use invented parts, test users and disposable keys. No provider or buyer approved the setup. The named owners below are roles. An independent reviewer must sign the specific deployment and set its renewal date before use.

The [work packages](trust.md) started from `26d4cc64`. The candidate at `e45f410a` passed 352 backend checks against migrated PostgreSQL on macOS with Python 3.12, with zero skips. The focused checks below overlap that run. Earlier measurements identify the revision they exercised. None establishes the state of a deployed service.

## What each check establishes

| Package and owner | Implementation and observed behavior | Evidence still required |
| --- | --- | --- |
| S01 · Platform | [Tenant inventory](../../backend/src/services/tenant_controls.py) records purpose, processor, classification, region, key owner, access, disposal, retention, evidence dates and contract reference across 24 copy types. Public deployment facts stay separate. [Controls browser](../../scripts/enterprise/controls-browser.mjs) passed 34 Chromium checks including mixed versions, unknown retention, multilingual inventory and byte comparison. Missing or expired evidence stopped both vault directions. | Verify each declaration against actual provider, backup, support and transfer records. Some destinations are declarations only. Public pages, notices and sharing terms still need buyer review. An ordinary record link excludes CAD by default. An explicitly shared original can leave the system. |
| S02 · Backend | [Usage tests](../../backend/tests/test_usages_pg.py) exercise shared geometry, two organizations, scoped actions, separate review seats, expired or ambiguous grants, staff expiry, key scope, version conflicts and [backfill](../../backend/scripts/backfill_part_usages.py). Lists, source reads and previews change with the grant. Matching an exact part number or digest hides the complete legacy assembly and protects its replacement. The original six edges survived. | Reconcile every real assignment and quarantine ambiguous aliases before migration. Exact identifier checks do not resolve free-text references. The fixtures cover selected roles and sites, not every customer project, historic connector or derived export. Recheck each new reader. |
| S03 · Identity | [SCIM lifecycle](../../scripts/e2e/scim-idp-lifecycle.mjs) ran against local Uvicorn with both directory simulators. Two users became inactive, no memberships remained, two test keys were revoked. Missing credentials returned 401, the other admin 403. Tenant and protocol suites passed 34 and 24 checks. [Identity tests](../../backend/tests/test_tenant_controls_pg.py) recorded 5 ms for parallel refusals after local suspension. Reactivation left prior access disabled. A Chromium run used a simulated OIDC proof and a real password and TOTP challenge. Only the designated local administrator could restore standard sign-in within 15 minutes. Replay failed. | Verify the real issuer, MFA claim, groups, provisioning delay, operator roster and credential rotation. Voluntary departure requires handoff. Unexpected loss of the last custodian needs a reviewed offline procedure. The 5 ms excludes upstream delay. |
| S04 · Platform | [Ingress](../../backend/src/services/tenant_ingress.py) defaults to denial for restricted tenants, dedicated mode and incident holds. A restricted import was refused before its JSON generator ran. A hold arriving midway through a write returned 409 and left zero records. [Vault tests](../../backend/tests/test_tenant_controls_pg.py) exercised two regions, rotation, historical reads, missing keys, wrong organization, expiry and disposal. The vault accepts up to 4 MiB. Standard file stores and legacy computations remain separate. | Verify TLS, disks, databases, provider multipart capture, backup keys, recovery and geographic routing. The temporary keyring is a simulation. No assurance about customer key custody or isolated hosting cost. |
| S05 · Data owner | Versioned class rules use creation time. The legal owner controls holds. Deletion, account and vault tests cover expiry, a hold between preview and execution, release, and idempotent disposal. [Offline replay](../../backend/src/services/tenant_recovery.py) preserved restrictions on a restored copy. The vault reports backup disposal as unverified. | Confirm every processor's lifecycle, orphan cleanup, legal exceptions, backup aging and disposal certificates. An authorized file download with a checksum is only part of an exit. Verify full export, buyer import and credential termination independently. |
| S06 · Security | [Event delivery](../../backend/src/services/tenant_audit.py) exported ten distinct pseudonymous events, retried the delivery twice, rejected an invalid acknowledgment, then returned an empty next batch. A failed audit insert rolled back a usage change. Tests checked CSV formula safety and omitted a canary. A download authorization and a supplier release record do not prove the recipient saved the bytes. | Reconcile every legacy route, support read, connector, log, crash report and external sink. Test delivery interruption and recovery against the buyer monitor. Off-host immutability and archive restoration remain open. |
| S07 · Runtime | [Capacity tests](../../backend/tests/test_tenant_workload_pg.py) used independent processes, two tenants, denied growth, cancellation, duplicate delivery and exhausted retries. Two held or restricted jobs read zero source files, produced zero prices and used zero trial checks. A separate offline native ARM64 Linux run used UID 1000, removed storage credentials, denied networking, bounded memory and files, parsed STL and embedded AP242, and cleaned scratch on cancellation. [Processor checks](../../backend/tests/test_tenant_processors.py) observed no prohibited local callbacks. | Profile the production image, memory peaks, all formats, processor captures and retries under actual cluster limits. Full B-rep ran on macOS. Emulated x86 Linux refused the isolation filter and stopped. A dead worker can retain a lease for two minutes. Dedicated restrictions disable nonessential processors across the installation. |
| S09 · Operations | [Recovery drill](../../scripts/enterprise/recovery_cases.py) at `e8640dbb` restored a private PostgreSQL side database, objects and keys. The consistent marker was 0.076 s old. Verification took 1.857 s. It checked counts, retained bytes, pending job, accepted quote, removed item, report, rerun and tenant isolation. The older copy replayed two holds, one disposal, one revoked grant, one invitation, one decision withdrawal, one membership, one key and one public link. The second replay made no changes. | Keep the restored copy disconnected until its checkpoint is reconciled. Missing keys, stale authority or any unexplained count difference stop activation. Confirm the provider plan and twice measure approved staging recovery across all stores. The internal 24-hour loss and eight-hour recovery budgets carry no contractual guarantee. |
| S10 · Incident lead | The same drill timed a wrong-revision report in UTC. Detection took 0.034 s and containment 0.310 s. One named recipient received one ZIP. The drill preserved its manifest, blocked new access, revoked the invitation, withdrew a review and required independent approval of the replacement. It produced an internal draft and sent nothing. | Assign the actual lead, alternate, privacy lead, buyer contact and approver. Counsel must supply deadlines. Previously downloaded files cannot be recalled. Investigate in-flight receipts separately. |
| S11 · Release owner | [Release drill](../../scripts/enterprise/release_drill.py) exercised `d332c034` and `e3806bb2` across schemas 0071 and 0074. The new worker ran on the old schema. Stopping the worker produced a 503 and one waiting upload. Restart completed one persisted analysis in 3.640 s including 2.493 s queued. Simulated release disagreement blocked admission. Prior code then read and wrote against the expanded schema. | Collect image digests, signed provenance, dependency review, independently observed web identity and 30 days of probes. One measured minute leaves 43,199 unknown. The internal 99.5% budget allows 216 bad minutes. Confirm support hours, holidays, fallback and escalation before offering support terms. |
| S12 · Founder, buyer security and counsel | [Acceptance tests](../../scripts/enterprise/test_release_policy.py) passed five checks including changed artifacts, missing signatures, stale evidence, reused reviewer, scope mismatch and missing minutes. The local release receipt still says hold. | Verify the trust file independently. Obtain all S01–S11 evidence including S08 supplier review, data and transfer terms, licensed use, facility boundaries, incidents, exit, assessments and reviewer approvals. Reopen on change or expiry. Unpriced services, certification, insurance and staffing remain outside this trial. |

## Confirm access before file selection

The [membership response](../../backend/src/api/org_routes.py) reports the account’s write permission and the active workspace’s upload policy separately. A customer administrator needs both a writable account and an admin membership. A read-only account can still open authorized records. During an incident pause, the [ingress rules](../../backend/src/services/tenant_ingress.py) limit access to recovery and containment.

Run the [session check](../../scripts/enterprise/session-browser.mjs) against a disposable organization. Pause uploads, confirm that neither the owner nor a viewer has a standard picker, open the owner’s controls at 320 pixels and restore the policy. The [entry tests](../../backend/tests/test_workspace_entry.py) also check a different active organization, a restricted deployment and a read-only credential. Repeat the check after choosing a file. If the organization, permission or policy has changed, the browser must withhold the bytes.

The account can owe a phone check for a free batch even when its single checks are paid. The [batch tests](../../backend/tests/test_catalog_allowance.py) cover that distinction. The [website journey](../../frontend/scripts/site-conversion.mjs) simulates a delivery outage and recovery without sending messages. Delivery, processor authorization and incident response still need evidence in the buyer’s deployment.

## S07 parser admission

Three concurrent requests from one tenant for the same NIST periodic STEP file dispatched one parse and returned three independent meshes of 112,410 faces each. On the same macOS host, three distinct STEP files reserved 902 MiB apiece. They reached one, two and three overlapping pool submissions at configured budgets of 1,434, 2,048 and 4,096 MiB respectively. These are application reservations and observed submissions. They do not measure peak resident memory or establish production throughput.

The [shared parse tests](../../backend/tests/test_single_flight_parse.py) cover failures, timeouts, a caller already holding the only available room, disconnects and a retry during cleanup. [PostgreSQL](../../backend/tests/test_tenant_workload_pg.py) recorded one lease for two callers in a one-slot tenant. A second tenant with no free slot received a 429 on the same bytes. Both leases cleared after the work ended. Sharing applies to cold parses in one event loop. A request can still be refused earlier at API admission.

With a disposable migrated PostgreSQL database, the backend environment and gmsh installed, run the following from the project root. The [real pool test](../../backend/tests/test_parse_pool.py) also respects available workers, CPU quota and the memory left above the process baseline.

```sh
for mib in 1434 2048 4096
do
  COMPUTE_MEMORY_BUDGET_MB="$mib" backend/.venv/bin/python -m pytest -q \
    backend/tests/test_single_flight_parse.py backend/tests/test_tenant_workload_pg.py \
    backend/tests/test_parse_pool.py::test_pool_parallelizes_concurrent_distinct_parts
done
```

## Reproduce the measurements

Use a trusted checkout containing both commits, backend dependencies, PostgreSQL tools, Redis and tar. Run from the repository root. Each drill creates its own database. Keep output outside Git.

```sh
out=$(mktemp -d /tmp/sc-trust.XXXXXX)
python=backend/.venv/bin/python
"$python" scripts/enterprise/trust_benchmark.py --prior b83b5e96 --output "$out"
"$python" scripts/enterprise/tenant_recovery.py --output "$out"
"$python" scripts/enterprise/release_drill.py --output "$out"
"$python" -m unittest discover -s scripts/enterprise -p 'test_release_policy.py'
```

The [HTTP benchmark](../../scripts/enterprise/trust_benchmark.py) used the first compatible local comparison chosen for this pass, `b83b5e96`, and candidate `e8640dbb`. The original trunk lacked these endpoints. Each group sent 100 requests per operation to each process, alternating process order across five groups after five warm-ups. The table reports the median of the five group p95 values in milliseconds.

| Request | Prior | Candidate |
| --- | ---: | ---: |
| Administrator access | 3.748 | 3.723 |
| Encrypt and store 64 KiB | 4.953 | 5.079 |
| Read 64 KiB sealed before rotation | 3.851 | 3.830 |
| Replay a three-event audit export | 4.371 | 4.607 |

Each response had to identify the expected organization, match its digest or bytes, or reproduce the same event batch. Five restricted routes and four held reads returned 409. No median rose above the 20% investigation threshold. This serial loopback comparison does not estimate production load. See the [operations guide](../operations/enterprise-rehearsal.md) for the support roster, monitoring window and evidence review.
