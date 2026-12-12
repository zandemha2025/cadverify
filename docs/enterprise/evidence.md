# Build engineering evidence without buying supplier data

The first product a buyer can test is a decision about **what to investigate next**. It can show a conflict in geometry, an uncovered requirement, a late job, or the price a supplier would have to beat. Display verified savings only after comparable actuals exist. When every supplier declines to share data, this remains useful.

## What a founder can get independently

These are primary sources checked for this study. Preserve the download time, publisher, exact edition, units and permission to store, transform and redistribute separately. Public access alone grants no customer-data rights. Keep any data with uncertain rights outside the commercial corpus. No partner commitments or commercial database access are assumed.

| Input and source | $0 action | Allowed inference and stopping point |
| --- | --- | --- |
| [NIST models and companion drawings](https://www.nist.gov/ctl/smart-connected-systems-division/smart-connected-manufacturing-systems-group/mbe-pmi-0) | Run the [pinned comparison](nist.md). Retain hashes and results separately. Compare each member with its drawing, file units, solid count, extents and extracted PMI. | Importer regression. Two representations of one design count as one part. Matching extents cannot establish valid geometry, manufacturability or price. |
| [NIST Smart Manufacturing Systems test bed](https://www.nist.gov/laboratories/tools-instruments/smart-manufacturing-systems-sms-test-bed) | Inspect the published test-bed data and available asset metadata. Look for a workpiece, operation, unit and a time-aligned execution trace. If unavailable, generate a local trace with downtime, rework and missing stop time. | Test the MES import and segmentation before calculating duration. Never substitute an example spindle interval for complete labor, setup or factory capacity. No matched production times obtained here. |
| [Florida Gulf Coast University CNC pricing](https://library.fgcu.edu/makerspace/CNC-materials-pricing) | Independently reproduce the published example using one hour at $4.75 and one $3.80 blank. Expect $8.55. Keep this row in a demonstration namespace. | Rate arithmetic only. This is a specific makerspace tariff. It cannot represent commercial machining, KSA or a footwear plant. |
| [US Bureau of Labor Statistics](https://www.bls.gov/ooh/production/machinists-and-tool-and-die-makers.htm) | Store the US machinist wage median by year and occupation as a reference. Do not infer overhead, burden, utilization, depreciation, tooling or a foreign labor rate. | A payroll sensitivity with an explicit geography. It does not establish an hourly shop rate. |
| [Machine shop products price index](https://fred.stlouisfed.org/series/WPU1195) | For a dated, comparable US price with permission, show a separate sensitivity using old price × new index ÷ old index. Freeze both observations and any revisions. | Relative price movement only. Missing base price means no dollars. No extrapolation to other economies or process families. |
| [Open Contracting Data Standard item fields](https://standard.open-contracting.org/profiles/eu/latest/en/reference/schema/) and [UK Contracts Finder](https://www.contractsfinder.service.gov.uk/Search) | Search public notices for generic industrial tooling. Inspect award lines for exact identifiers, drawing access, units, quantity, taxes, currency, date and service bundle. Quarantine mismatches. | A comparable public purchase is context. Never divide a framework ceiling by estimated demand or present public purchases as independent supplier quotes. No matched award asserted. |
| Own controlled experiments | Generate exact metric and imperial coupons, stepped solids, mirrored fixtures, shifted bores, missing members and a shared-capacity calendar. Allocate holdouts by design family. Record the hash and expected answer before import. | Correctness of math and behavior. A synthetic coupon adds zero real quote, factory, safety or demand evidence. |
| Private buyer exports | Give the buyer the [review and import procedure](quotes.md). Let their analyst retain identifiers and documents on premises and return approved aggregate metrics if legally permitted. | Numbers become evidence only when authorized, comparable, verified and attributable. An anonymous reply remains an unverified lead. |

No supplier list is required to start. Give a future buyer a blank intake with a one-click refusal. If they supply only a cost target, show the gap to that target. If no rates exist, show the time or unit-price threshold at which the choice changes. If no demand exists, show the minimum annual demand needed to break even. If neither exists, limit the decision to physical fit, missing inputs and a request for review. Do not scrape quote portals, impersonate a buyer, submit fake RFQs or send customer geometry to a free service.

## Choose a sandbox

Use the local harness in [verify-scalecad](../../.cursor/skills/verify-scalecad/SKILL.md) today. Each run owns a socket-only PostgreSQL instance, local blobs, localhost services and a clean Chromium profile. The scenario calculator requires Python alone. The browser harness needs the existing backend and frontend dependencies. Cost assumes an existing workstation and installation bandwidth. This is development isolation, not a facility authorized to accept confidential CAD.

[Agent37 pricing](https://www.agent37.com/pricing) describes metered environments and card-gated starter credit. Defer it. Useful later for short-lived **public or synthetic** branch rehearsals after checking machine limits, region, disk lifecycle, keys, outbound access, backup deletion and an enforceable spending cap. [Bolt.dev](https://bolt.dev/) points to Bolt. Its [supported technologies](https://support.bolt.new/reference/supported-technologies) focus on JavaScript and Node. It can prototype an interface on fake data. It cannot establish the behavior of the Python geometry worker. Neither product supplies supplier evidence.

For an actual pilot, separate developer, integration, user acceptance and production accounts, keys, queues, storage, tenant IDs and audit destinations. Seed only versioned fixtures in development. Use approved redacted extracts only in the buyer-authorized zone. Block network egress except to approved peers, prohibit production restores into lower environments and document expiry with a deletion receipt. Stop if the buyer cannot accept the location or subprocessors. See [S01–S12](trust.md).

## Engineering qualification backlog

These criteria govern qualification. The section below records which checks run locally and which still require an independent reviewer. Each item is independently reviewable. For every item replay the named scenario, save input and output digests and compare the same fixture against the previous revision. Repeat five times after warm-up. Investigate any change in classification, a new timeout or more than 20% median time regression before acceptance. This is an internal review threshold, not a published benchmark.

| ID, owner, depends on | Implementation | Evidence required to close |
| --- | --- | --- |
| E01 · QA · now | Add a versioned corpus manifest beside [trap-corpus](../../backend/tests/trap-corpus). Fields include representation, units, origin, license, reference method, expected body count, uncertainty, exclusions and family split. Freeze the expected values before running. | Valid STEP and STL, corrupt, inches, mirrors and tiny/large parts. A duplicate family cannot cross the split. Unsupported inputs give a reason and no qualified estimate. |
| E02 · Geometry engineer · E01 | Reproduce FTC 06 AP242 on the worker image. Separate native read, annotation handling, tessellation and finalization. Compare solid-only reference, source units, connectivity, watertightness and PMI links. Make a repeat native failure distinct from queue pressure in [parse_pool](../../backend/src/parsers/parse_pool.py). | Both NIST members and unseen same-family controls pass the published probe. Follow failure with a known good file on the same pool. Count abnormal exits, wall time and peak memory. Block that representation while unresolved. |
| E03 · Manufacturing engineer · E01 | Map every supported process to feature, material, grade, tolerance, machine envelope, rate version, uncertainty and exclusion at [cost model](../../backend/src/costing/cost_model.py). Label inputs measured, declared, reference, inferred, verified actual or missing. Suppress totals that omit mandatory steps. | One reproducible case per supported route plus a counterexample. Changing only quantity changes setup allocation exactly once. A partial route never wins a comparison on omitted cost. |
| E04 · Independent reviewer · E02,E03 | Create blind reference labels for feasibility and exceptions. Two qualified reviewers label independently, then adjudicate disagreements with the drawing. Record uncertainty separately. Track false eligible, false blocked, correct, abstained, missing and denominator by family, site and severity. | Publish the confusion table with abstention coverage, exceptions and reviewer disagreement. Any known critical false eligible blocks that family. Zero observed errors does not prove zero risk. Without reviewers, publish only fixture behavior. |
| E05 · Cost engineer · E03 | Compare setup minutes per batch, run minutes per good unit, unattended machine time, labor, scrap, yield, secondary operations, inspection, order price, delivered cost and lead-time error separately. Tag nonrecurring tooling. Split by family, shop and later dates. | Reconcile quoted, ordered, received, invoiced and accepted quantities. Publish signed bias, median and tail error, interval coverage and count for each. Apply the [blind quote gate](quotes.md) before any accuracy claim. |
| E06 · Engineering authority · E04 | Keep [pressure review](../review/pressure-screen-review-pack.md) unreviewed. Require validated geometry, duty, verified grade and edition, design limits, temperature, corrosion, applicable joining and inspection assumptions. Unknown or unsupported means refer to a qualified specialist. | Named independent review for a strictly bounded use. Reference and negative test set approved, including off-axis geometry and material ambiguity. No pressure trial can issue a release, certification or fitness-for-service statement. |
| E07 · Data steward · E05 | Inventory existing raw receipts, historical source labels, fitted bundles, applied factors, model versions, PDFs and downstream decisions by org. Use a read-only impact report first. Retain original evidence, quarantine suspect records and retrain only after authorization. | Show clean input lineage, independent recalculation, approval and rollback to a known artifact. Mark dependent decisions stale. Never infer the original process of an ambiguous historical quote. An unknown impact blocks promotion of affected estimates. |

### Evidence design

Every result needs input hashes, original units, coordinate frame, revision, usage, assumptions, rate and rules versions, engine SHA, solver or parser version, observation time, validity interval, actor and reproducible reason codes. Distinguish a missing charge from a documented zero. A scenario range is not a measured confidence interval. Compare estimates with what the alternative would have cost for the same delivered quantity, currency, duty, quality and timing. Freeze a copy before the outcome is known.

For a no-data sanity check, the published campus example adds to $8.55. A manufacturing quote with an undisclosed setup charge cannot pass that test as an actual. Test missing material, minutes versus hours, per-100 price versus per-unit, stale exchange rate, foreign currency and tax-included invoices. Each must either normalize exactly once with recorded provenance or stay incomparable.

## Geometry and blind review checks

### Run a dimensional study without supplier files

From the repository root, use the backend Python 3.12 environment. The following study needs no archive, signing key or network connection.

```sh
work=$(mktemp -d /tmp/scalecad-dimensions.XXXXXX)
python_bin=${PYTHON:-backend/.venv/bin/python}
PYTHONPATH=backend PARSE_POOL_WORKERS=1 "$python_bin" scripts/enterprise/reference_corpus.py \
	--family limits > "$work/limits.json"
"$python_bin" scripts/enterprise/blind_review.py demo \
	--family limits --geometry-report "$work/limits.json" > "$work/review.json"
cat "$work/review.json"
```

Both held-out STLs must pass the geometry check. The study asks whether each part fits inside a 100 mm cube without rotation. The prediction uses the measured mesh dimensions. The blind packet contains four vertices from the frozen source coordinates and their units. The scorer checks the coordinate sheet digest and computes each axis span from those vertices. Both synthetic reviewers use that same calculation.

Expect `fixture_pass` with one correct fit and one correct rejection. The second run deliberately accepts the oversized part. Expect `hold`, one `false_eligible` and `limits` in `critical_holds`. Both runs set `qualified` and `independent_human_review_verified` to false. The mesh and the coordinate sheet share a source for each design. They test the importer and scoring logic only.

Five paired runs after warm-up compared the original probe at `0d47ddc7` with `dca1b35f` on the same parser at `0d47ddc7`. All 20 measurements agreed across runs for bounds, dimensions, centre, volume and topology. The small part measured about 0.12 × 0.10 × 0.20 mm and 0.0004 mm³. The large part measured 12,000 × 8,000 × 5,000 mm and 80,000,000,000 mm³.

### E01 and E02

Start from the repository root with Python 3.12 and the backend dependencies. Follow [the archive instructions](nist.md#reproduce-the-check) to set `work` and obtain the pinned NIST ZIP. For an offline smoke check, run the first command alone with `--family triangles` and omit the ZIP. Run the worker check with a trusted local image that has the backend dependencies and a Python entry point. Set `WORKER_IMAGE` to its tag or digest. The script never pulls an image.

```sh
PYTHONPATH=backend PARSE_POOL_WORKERS=1 python scripts/enterprise/reference_corpus.py "$work/PMI.zip" > "$work/host.json"
python scripts/enterprise/reference_http.py --output "$work"
scripts/enterprise/reference_worker.sh "$work/PMI.zip" > "$work/linux.json"
PYTHONPATH=backend PARSE_POOL_WORKERS=3 COMPUTE_MEMORY_BUDGET_MB=4096 python -m pytest -q backend/tests/test_parse_diagnostics.py backend/tests/test_parse_pool_retire.py backend/tests/test_parse_pool.py backend/tests/test_assembly_ladder.py
python -m unittest discover -s scripts/enterprise -p 'test_*.py'
```

The [manifest](../../backend/tests/reference-corpus/manifest.json) pins 12 cases. The [runner](../../scripts/enterprise/reference_corpus.py) checks the manifest, archive, source and companion drawing hashes. A family, file or drawing cannot cross the split. The analytic STL cases cover inch conversion, metric scale, orientation and extreme sizes. The NIST FTC 06 control and FTC 07 holdout each have two representations. The archive stays outside the repository.

The probe compares both bounding corners, size, centre of mass, signed volume and topology. It checks each reference solid with OpenCascade and pins the AP242 annotation and direct link counts. It also checks the recovered STEP fixture after every STEP input. A failed reference read, a native exit or an unsuccessful final attempt holds the family. Our first volume reference for the recovery fixture failed because it missed the centred 6 mm through-hole. The corrected analytic volume is (20 × 15 − 9π) × 10 mm³. Internal relative volume thresholds are 0.1% for tessellated STEP and 0.001% for analytic STL. They flag importer changes. They confer no engineering tolerance.

The [HTTP check](../../scripts/enterprise/reference_http.py) needs Git, PostgreSQL tools, Redis and the backend dependencies. It runs committed backend code from HEAD or a trusted `--revision`, a signed local session and a new private database. At `dfbb23c1` and `8cf835f4`, an invalid STL and an unsupported extension each returned 400 with a reason, zero estimates, zero trial checks and zero persisted results. The valid STEP and inch STL then returned 200 and created one decision each. Their dimensions were 20 × 15 × 10 and 25.4 × 50.8 × 76.2 mm respectively.

The [Linux runner](../../scripts/enterprise/reference_worker.sh) mounts a read-only snapshot of committed backend sources from `HEAD` or `WORKER_REVISION`. It uses an isolated network, two CPUs and a 4 GiB limit. Record the image digest, parser revision and report together. Each STEP test runs the [solid reference](../../scripts/enterprise/nist.py), document annotation reader and production parser in separate processes. The [stage recorder](../../backend/src/parsers/parse_trace.py) tracks each attempt in [the worker pool](../../backend/src/parsers/parse_pool.py) and [the mesher](../../backend/src/parsers/step_mesher.py). Elapsed time includes startup and the recovery part. Peak bytes are the largest single process observation. They cannot establish total memory consumption.

**Local observation on December 12, 2026.** The proof at `8cf835f4` ran against parser revision `dfbb23c1`. All 12 cases passed on macOS arm64 and on an emulated Linux amd64 worker using cached image `sha256:fde650584f314486f550060dba44958db220641a8bb1758c27cdb53a4afdfcd8`. Linux used Python 3.12.16, OCP 7.9.3.1.1, Gmsh 4.15.2 and Trimesh 5.1.0. Each NIST file returned one watertight body with consistent winding, dimensions within 0.1 mm of the reference and a successful recovery part. The largest Linux volume difference from the corresponding solid was 0.034%.

The host columns compare the earlier probe at `dfbb23c1` with the new probe on the same parser. The numbers are median wall seconds from five paired runs after warm-up. All 120 case results matched the frozen dispositions. There were zero abnormal exits. The largest increase across the 12 medians was 1.22%. Linux observations come from one separate run during concurrent work. The CPU cap and exception triggered automatic retries. The table measures the whole parser probe including recovery.

| Input | Prior host | New host | Linux seconds | Linux peak bytes | Linux first attempt |
| --- | ---: | ---: | ---: | ---: | --- |
| FTC 06 AP203 | 7.199 | 7.241 | 18.473 | 931061760 | Completed |
| FTC 06 AP242 | 35.288 | 35.295 | 56.084 | 962535424 | CPU cap |
| FTC 07 AP203 | 20.386 | 20.388 | 56.563 | 1142358016 | CPU cap |
| FTC 07 AP242 | 15.445 | 15.494 | 48.142 | 959471616 | Mesher exception |

Direct shape links were present for 46 of 47 dimensions, 27 of 27 tolerances and 4 of 59 datums on FTC 06 AP242. FTC 07 AP242 had 17 of 27, 25 of 25 and 59 of 59 respectively. Indirect references need human interpretation. Global dimensions, mass properties and link counts cannot validate local surfaces, tolerance semantics, a drawing or a production deployment. Any failed assertion holds the family in the report. The [forced-exit test](../../backend/tests/test_parse_diagnostics.py) separately kills disposable workers and checks recovery on the same pool. Preserve failed reports when rerunning.

**Follow-up at parser revision `0d47ddc7`.** Without the [macOS CPU counter](nist.md#what-failed-and-why-the-fix-works), FTC 06 AP242 exited during tessellation with code −11. The retry reported busy. The family stayed on hold even though the recovery part parsed. With psutil 7.2.2 on macOS, the revised probe at `dca1b35f` passed all 12 cases. One run on the cached Linux image above also passed all 12. Both runs retried FTC 06 AP242 after the CPU cap and FTC 07 AP242 after an exception. Neither observed a native exit. The later [Mac fallback check](nist.md#what-failed-and-why-the-fix-works) covers a small synthetic part and a controlled CPU task. Keep the original FTC 06 failure on record.

### E04

For separate reviewers, use the [offline dimensional review](dimensional-review.md). Give reviewers that procedure without this page or the demo results. A local rehearsal at `a616946f` used four separate folders with simulated participants. One disputed drawing held the study. The tool rejected a changed ballot and accepted the original pair. The final score recorded one disagreement and one adjudication. No human review occurred in that rehearsal.

Run `python scripts/enterprise/blind_review.py demo --geometry-report "$work/host.json"` for two synthetic uses of one design evaluated twice. Omit the report for a standalone scoring test. No geometry was checked when the score shows `geometry_sha256` as null. The first run matches both labels. The second introduces one critical false eligible and holds FTC 07. [The tests](../../scripts/enterprise/test_blind_review.py) also cover false blocks, abstention, absent reviews, split votes, expired authority, signer reuse and tampering. These results describe fixture behavior only.

1. The coordinator builds the input using the `Review` schema in [blind_review.py](../../scripts/enterprise/blind_review.py). Record a dated method, held-out case, site, drawing digest, criterion, severity and prediction. For a NIST part the digest must match the pinned PDF. A second export of the same design at the same site for the same criterion is a duplicate. Include distinct public Ed25519 keys, identities, expiry dates and authority references for roles `a`, `b` and `adjudicator`. Verify credentials and independence outside this tool.
2. Run `python scripts/enterprise/blind_review.py prepare input.json batch --geometry-report "$work/host.json"`. The private freeze includes the report. Preparation and scoring recheck all representations of the selected family. A local test rejected missing members, lost links, wrong archive identity, moved geometry and changed volume. Keep the printed SHA-256 in an independent record before reading labels. Retain `frozen.json` privately. Give each reviewer only `packet.json` and access to the corresponding drawings in the approved environment. Check that the criteria themselves do not disclose predictions.
3. Each reviewer signs the canonical UTF-8 JSON for a `Label` with their own key. The `sign` helper accepts an in-memory signing object. Supply the drawing-based reasoning, any exception and the uncertainty separately. Keep votes separate until both have signed. For a disagreement, the third signer must inspect the drawing and bind both ballots with `conflict`. Combine the signed envelopes in one JSON array.
4. Run `python scripts/enterprise/blind_review.py score batch/frozen.json ballots.json --expected-sha256 "$anchor"` with the recorded digest. Compare each family, site, severity and their intersection. The denominator counts uses. Read `distinct_designs` separately. Coverage divides classified predictions with a resolved reference by all cases. An absent or abstaining reference counts as missing. Predictions that abstain against a resolved reference count separately. Any unresolved case, adverse result, reviewer abstention, uncertainty or exception returns a hold. A clean fixture run still sets `qualified` to false.

No human reviewer has endorsed these fixtures. Signatures authenticate possession of a key. The coordinator remains responsible for identity, competence, applicable scope, drawing access and independent custody of the freeze digest.
