# Rehearse an enterprise release and review its scope

Keep the [production acceptance contract](../PRODUCTION_ACCEPTANCE_CONTRACT.md) in force. Run this exercise on a disposable GitHub runner with synthetic files. Keep customer data and private signing keys out of the checkout.

## Check what a receipt establishes

A CI build identifies images on the runner. A public reference part tests the parser. Neither identifies an image deployed for a buyer or qualifies an estimate. Keep those outputs with the technical review. For customer data approval, record current measurements or provider records for the actual release, scope and environment.

The intake and final assessment reject the repository’s rehearsal markers, including earlier build and upload reports with no authority field. They also inspect the manifest and report fields used by the repository’s audit exports. Human reviewers must still check source, scope, expiry and limitations for other document formats.

## Verify tenant recovery and incident response in hosted CI

The rollback runner verifies S09 through S11 together. It runs tenant recovery, incident review and the [service restore](../enterprise/release-verification.md) on separate disposable data. Use the full workflow checkout, installed Python and Node dependencies, Git, PostgreSQL 16 server and client tools, Redis, tar and `shasum`. Run as a non-root user. PostgreSQL accepts only private socket connections. The exercise uses generated files, sends no notices and keeps all customer connections closed.

```sh
backend/.venv/bin/python scripts/enterprise/operations_drill.py recovery \
  --expect "$GITHUB_SHA" --output "$RUNNER_TEMP/recovery.json"
```

The [runner](../../scripts/enterprise/operations_drill.py) restores the files and database, replays nine restrictions and reconciles 13 tables. It checks that seven deliberate changes fail verification. It traces two transfers to one recipient, checks four blocked access paths and verifies one authorized download after recovery. Changing the recipient count, marking the notice as sent or removing authorization from the restored download must each fail the review.

S11 must reject the prior startup on the expanded schema. The old process serves a held link only in the isolated negative control. The compatible build must keep it closed while serving the other link, both before and after restore. The original cluster must keep its later write. Only the restored cluster may contain the new upload. The runner must also replay the release observations against the exact checkout.

Retain only `recovery.json` from this command. Version 2 binds the checks to the workflow revision, tree, run and attempt. The runner discards private records and suppresses raw tool output. A failed command or missing summary leaves the exercise incomplete.

The [summary verifier](../../scripts/enterprise/recovery_receipt.py) accepts `verify_summary(data, revision, tree, run_id, attempt)`. Read the summary with duplicate JSON keys rejected. Supply the expected full commit and tree from Git and the run ID and attempt as decimal strings from the same workflow. The verifier returns the exact S09, S10 and S11 counts or raises `ValueError`. Anyone who can replace the report can recompute its digest. This synthetic exercise leaves customer admission on hold.

## Diagnose a failed exercise on an isolated runner

Use the same disposable environment and a full checkout containing each [pinned revision](../../scripts/enterprise/release_identity.py) and the proposed release at `HEAD`. The [S11 guide](../enterprise/release-verification.md) covers the three web builds and the migration sequence.

```sh
umask 077
python=backend/.venv/bin/python
out=$(mktemp -d /tmp/enterprise-review.XXXXXX)
"$python" scripts/enterprise/operations_drill.py run --output "$out"
```

Save the printed bundle path and SHA-256 separately. Keep the digest in an independently controlled log. The [runner](../../scripts/enterprise/operations_drill.py) exercises recovery against the checkout, then uses Git archives for the upgrade and rollback. Keep that checkout fixed during collection. Each run creates a private directory, including when a service fails. Keep earlier failures.

Use the saved values below. The verifier reads the bundle offline, checks the exact file inventory and original HTML, then recalculates the decision from the receipts. An independently retained digest detects subsequent changes. Anyone who can replace both the bundle and the digest can defeat this check.

```sh
bundle='/replace/with/the/printed/bundle/path'
pin='replace-with-the-separately-retained-digest'
"$python" scripts/enterprise/operations_drill.py verify "$bundle" --sha256 "$pin"
```

| Exit | Operator action |
| --- | --- |
| 0 | Read `review.html` offline. Local checks passed. Keep customer access on hold. |
| 1 | Read the failed checks in the verified report. Resolve them and repeat in a fresh directory. A side database alone cannot prove service recovery. |
| 2 | Stop. Obtain the original bundle and independent digest before trusting any report. |

To exercise the verifier, use a completed bundle. The [negative controls](../../scripts/enterprise/test_operations_drill.py) check that the admission policy rejects every local file as evidence, change one fact at a time in memory, then create a separate incomplete example containing only the side database receipt. The optional [browser check](../../scripts/enterprise/operations-browser.mjs) needs the frontend dependencies and local Playwright Chromium. It opens the two reports, expands the evidence by keyboard and saves screenshots outside the bundle.

```sh
"$python" scripts/enterprise/test_operations_drill.py "$bundle" --sha256 "$pin" \
    --withhold-service "$out/incomplete" > "$out/checks.json"
node scripts/enterprise/operations-browser.mjs \
    "$bundle/review.html" "$out/incomplete/review.html" "$out/screens"
```

## Decide which copy to keep offline

Open **Inspect recovery evidence** and match the saved transaction marker. The [reconciliation](../../scripts/enterprise/incident_review.py) compares tenant and record IDs and selected fields across 13 tables. It separates new exercise activity from missing or changed records. A new transfer cannot offset a lost review.

1. **Keep the older copy offline.** Its accepted quote and review are missing. Replaying restrictions removes stale access and reinstates holds. It cannot recreate the missing approvals. If a hold or disposal conflicts, replay rolls back its own changes. Reconcile the original register before considering another attempt.
2. **Verify the complete copy before use.** The [read-only check](../../backend/src/services/tenant_recovery.py) compares the saved restrictions and fingerprints of policy history, holds, encrypted files, disposal markers, audit events, deliveries and their receipts. A separate throwaway copy exercises seven single-field changes. Every change must stop verification. Never repair a discrepancy by editing the original checkpoint or resealing the bundle.
3. **Resume the pending export.** The simulation retries the original command and compares the ordered events and digest against the checkpoint. The exercise leaves the delivery unacknowledged. In an authorized recovery, reconcile the receipt with the destination before acknowledging or retrying a delivery there. If any event or receipt differs, keep the copy isolated and preserve both records.

The checkpoint uses the tenant's database-held audit key. It can detect local inconsistencies when the checkpoint is retained separately. It cannot establish independent custody or protect against someone replacing both the database and the checkpoint. Earlier exercises that lack these comparisons cannot pass the current check. Retain the old files and collect new evidence in a fresh directory.

The marker age measures the local recovery point against a 24-hour loss budget. Time through service verification has an eight-hour exercise budget. Neither measure covers transactions after the checkpoint, a provider outage or regional recovery. Before admitting customer data verify the actual backup plan and run two approved staging recoveries with file storage, configuration and keys.

## Review the wrong-drawing incident

Open **Read internal draft and UTC timeline**. The exercise uses two distinct CAD files. The synthetic part changes from 15 to 18 mm in thickness. Compare the recorded SHA-256 for each drawing with the file inside its own release package. One exercise recipient downloaded B. The team revoked B, held the original CAD and manifest, and reviewed C separately. After recovery, the test records one successful download of C. Attempts to open B still fail. A prior offline copy of B may exist. Keep the evidence on hold. The draft due within one exercise hour remains internal.

Record each review in a restricted incident log.

| Record | What the incident lead records |
| --- | --- |
| Ownership | Technical lead, alternate, privacy lead, buyer contact and communication approver. Replace exercise roles with confirmed people before a pilot. |
| Scope | Report, detection and containment times in UTC. List each affected tenant, revision, recipient, transfer and digest. Identify unknown copies. |
| Decision | Keep releases paused until revocations, holds, replacement approvals and restored access have been checked. Record the owner, rationale and evidence digest. |
| Update | Confirmed facts, open questions, actions, next update and owner. Confirm deadlines with counsel and record approval before any external notice. |
| Follow-up | For each open action record an owner, deadline and regression result. Reproduce the original failure before closing it. |

## Investigate recovery, upgrade and rollback separately

Use these individual runners for diagnosis. They leave independent receipts without a combined decision. Use a fresh release directory for each attempt.

```sh
"$python" scripts/enterprise/tenant_recovery.py --output "$out"
release=$(mktemp -d)
"$python" scripts/enterprise/release_drill.py --output "$release"
"$python" scripts/enterprise/release_drill.py --output "$release" --verify --expect "$(git rev-parse HEAD)"
```

Review `release-*.json` in the output directory. Keep failed receipts alongside successful reruns. Treat a missing receipt or `completed: false` as a failed exercise.

1. Compare the source revisions, schema heads, dependency locks and local package inventory. Record the deployed image digests and verified build attestations separately. The drill runs archived Python source.
2. Check that `bridge.candidate_allowed` is false on 0071. Keep the prior services running through `0076_release_monitor`. Compare `expanded_read` with `prior_result` and check `expanded_write` for a fresh analysis.
3. Check `new_worker_prior_api` on 0076. The prior API's diagnostic upload must complete while mixed revisions block admission. Require the [scheduled review and direct replay](../enterprise/release-verification.md#what-proves-the-scheduled-review-ran) to process exactly one due usage between them.
4. Check both HTTP health codes during the outage. Expect 503 and a queue depth of at least one after the diagnostic upload. Only the synthetic probe may cross the closed gate in this exercise.
5. Inspect `stale_worker` and `stale_web` separately. Each must block traffic with both health checks returning 200. Compare `aligned.reported_schema` and `aligned.heartbeat_release` under `observations` with the candidate schema and commit. Verify the queue reaches zero.
6. Compare `candidate_result` and `rollback_result`. Require one stored analysis, the same analysis ID and identical CSV hashes. Check that the prior release also completes a fresh upload against the expanded schema.
7. Check `fallback_later` and `restored_result`. The compatible build must preserve both links' restrictions. Inspect `isolation` to confirm the writes stayed on their own clusters. A candidate restart alone cannot pass.
8. For an incompatible migration, stop the rollout. Keep the prior schema until you test a compatible expansion. Defer destructive changes to a separate release after the rollback window.

The drill uses a socket-only database, loopback Redis, signed HTTP requests and real ARQ workers. It preserves the worker schedule and shortens heartbeat expiry only for the outage. The collector compares the served login scripts with the archived build and sends a fresh challenge through the worker queue. Check routing, browser behavior and service identities again in the target environment. The rehearsal never switches live traffic.

## Measure a candidate window

Agree on a deadline and file classes before collection. Schedule one synthetic upload, analysis and result retrieval per UTC minute. Log each probe as an object in a JSON array. Use the scheduled minute, total elapsed milliseconds and time to start processing. For timeouts, record the time spent waiting up to the deadline. Use `completed`, `failed` or `timeout` as the outcome.

```json
[{"minute":"2026-12-01T00:00:00Z","file_class":"STL","admitted":true,"outcome":"completed","queue_ms":120,"duration_ms":815}]
```

```sh
"$python" scripts/enterprise/release_policy.py window samples.json \
	--end 2026-12-01T00:01:00Z --deadline-ms 60000
```

The example leaves 43,199 minutes unknown and exits with code 1. Replace its dates and deadline with the agreed values. The scorer excludes the end minute. It counts a minute as good only when one valid, admitted probe finishes on time. It charges missing, invalid and duplicate minutes to the 216-minute budget for 99.5% over 30 days.

Set `admitted` to false for a diagnostic that bypassed the closed gate. Older files without that field assume an ordinary admitted request. Inspect `bad_by_reason` for closed, late, failed and timed-out probes separately from unknown minutes. The stopped-worker exercise records a completed analysis and one closed minute. It contributes zero good minutes.

Keep the availability figure unpublished until the window is complete. Review completion fraction, maximum queue time and 95th percentile latency for each file class. The local restart probe uses a 60-second example deadline. Its receipt cannot establish a service commitment.

## Assign support before a pilot

Use this proposed internal schedule until the parties record their own. Cover Monday through Friday from 09:00 to 17:00 in `America/New_York`. Exclude only dates listed in an agreed holiday calendar. Name the release owner and a different operations fallback. Record both contact routes and test them privately before the pilot.

For a critical report, start the clock at receipt during covered hours. Otherwise start at the next opening. Escalate to the fallback at 30 covered minutes without acknowledgment. Target acknowledgment within one covered hour. Follow any shorter incident deadline in the signed terms. If staffing or contacts remain unresolved, keep the pilot on hold. Do not promise continuous coverage, service credits or recovery times without a funded agreement.

## Review customer data acceptance

The [offline worksheet](../enterprise/acceptance.md) can capture gaps, check scope against an independent request and assemble the reviewer messages described below.

1. Obtain the buyer's requested scope independently. Use every field in [SCOPE](../../scripts/enterprise/release_policy.py) as a nonempty string in `request.json`. Record the exact release SHA, tenant, use, provider and facility boundaries, policy revision and dates. Include the support roster, exclusions, stop conditions and deletion owner. Use timezone-aware ISO timestamps.
2. Prepare `packet.json` with `scope`, `exceptions` and `evidence`. Keep every open exception visible. A nonempty exception list puts this request on hold.
3. Index each entry in `REQUIRED` by name. Include the owner, environment, observation date, renewal date and limitations. Use `measured` or `provider` for eligible evidence. Keep simulations and plans labeled separately. For `assessment_disposition`, record the independent assessment or the buyer's documented decision that none applies.
4. Store each redacted evidence file in `objects/` under its lowercase SHA-256 digest. Confirm the content covers the exact scope. Verify the build signature against the approved builder and match the image digests to the deployment. The checker verifies bytes and reviewer signatures. Reviewers must evaluate the evidence itself.
5. Pin each reviewer's identity and public key in a separately controlled `trust.json`. Obtain distinct approvals from the founder, buyer security and counsel. Keep private keys with their owners. Use `message(packet, role, reviewer)` from the policy script for the exact signed bytes.
6. Run the check below with that trusted map and the independent request. Keep the decision, renewal date and exact input digests in the restricted review record.

An evidence entry has this shape. Replace the illustrative digest with the file hash.

```json
{
  "digest": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "kind": "measured",
  "environment": "approved-pilot",
  "owner": "release-owner-id",
  "observed": "2026-12-01T00:00:00Z",
  "renew": "2027-01-01T00:00:00Z",
  "limitations": "Only the named release and facility"
}
```

Key both approval files by `founder`, `buyer_security` and `counsel`. In the trust map, each value contains `reviewer` and `public_key`, the raw Ed25519 public key in hexadecimal. In `signatures.json`, each value is a detached hexadecimal signature.

```sh
"$python" scripts/enterprise/release_policy.py assess \
	--packet packet.json --request request.json --objects objects \
	--trust "$PINNED_REVIEWERS" --signatures signatures.json
```

Treat any nonzero exit as a hold. An eligible packet can proceed to the owner's deployment review. The tool grants no access. Rerun it before admitting data, at the earliest renewal and whenever scope, region, provider, release or policy changes. Suspend the affected activity on expiry.

For `trust:<role>` obtain an independently pinned identity. For `approval:<role>` obtain the reviewer's signature for this exact packet. The checker rejects known local exercise receipts and explicit failures even if the packet describes them as measured. It cannot authenticate claims embedded in arbitrary documents. Review origin and applicability independently.

With no funding, keep connections off and deliver only the offline exercise and open exceptions. Record unknown costs as unpriced. Defer any required certification, hosting, insurance or staffed response until the buyer funds it or an owner secures coverage.
