# Rehearse an enterprise release and review its scope

Keep the [production acceptance contract](../PRODUCTION_ACCEPTANCE_CONTRACT.md) in force. Run this exercise on a trusted local checkout with synthetic files. Keep customer data and private signing keys out of the checkout.

## Rehearse the upgrade and rollback

Use the backend Python environment with test dependencies, PostgreSQL tools, Redis, Git and tar. The checkout must include commit `d332c034` and the proposed release at `HEAD`. Run as a user who can start a private PostgreSQL cluster.

```sh
python=backend/.venv/bin/python
out=$(mktemp -d /tmp/enterprise-review.XXXXXX)
"$python" -m unittest discover -s scripts/enterprise -p 'test_*.py'
"$python" scripts/enterprise/tenant_recovery.py --output "$out"
"$python" scripts/enterprise/release_drill.py --output "$out"
```

Review `release-*.json` in the output directory. Keep failed receipts alongside successful reruns. Treat a missing receipt or `completed: false` as a failed exercise.

1. Compare the source revisions, schema heads, dependency locks and local package inventory. Record the deployed image digests and verified build attestations separately. The drill runs archived Python source.
2. Check that the candidate worker completed the synthetic analysis on the previous schema. The old API and new worker must show a closed traffic gate.
3. Check both HTTP health codes during the outage. Expect 503 and a queue depth of at least one after the diagnostic upload. Only the synthetic probe may cross the closed gate in this exercise.
4. Check that stale web identity keeps traffic closed even after both health checks recover. Look for a matching release and schema after the restart. Verify the queue reaches zero.
5. Compare `candidate_result` and `rollback_result`. Require one stored analysis, the same analysis ID and identical CSV hashes. Check that the prior release also completes a fresh upload against the expanded schema.
6. For an incompatible migration, stop the rollout. Keep the prior schema until you test a compatible expansion. Defer destructive changes to a separate release after the rollback window.

The drill starts a socket-only database, loopback Redis, signed HTTP requests and real ARQ workers. It disables scheduled work, uses a short heartbeat and simulates web identity from Git. A worker startup hook reports the revision to local Redis. The admission decision is local. Check routing, browser behavior and independent service identities again in the target environment. This exercise does not switch live traffic.

## Measure a candidate window

Agree on a deadline and file classes before collection. Schedule one synthetic upload, analysis and result retrieval per UTC minute. Log each probe as an object in a JSON array. Use the scheduled minute, total elapsed milliseconds and time to start processing. For timeouts, record the time spent waiting up to the deadline. Use `completed`, `failed` or `timeout` as the outcome.

```json
[{"minute":"2026-12-01T00:00:00Z","file_class":"STL","outcome":"completed","queue_ms":120,"duration_ms":815}]
```

```sh
"$python" scripts/enterprise/release_policy.py window samples.json \
	--end 2026-12-01T00:01:00Z --deadline-ms 60000
```

The example leaves 43,199 minutes unknown and exits with code 1. Replace its dates and deadline with the agreed values. The scorer excludes the end minute. It counts a minute as good only when one valid probe finishes on time. It charges missing and duplicate minutes to the 216-minute budget for 99.5% over 30 days.

Keep the availability figure unpublished until the window is complete. Review completion fraction, maximum queue time and 95th percentile latency for each file class. The local restart probe uses a 60-second example deadline. Its receipt cannot establish a service commitment.

## Assign support before a pilot

Use this proposed internal schedule until the parties record their own. Cover Monday through Friday from 09:00 to 17:00 in `America/New_York`. Exclude only dates listed in an agreed holiday calendar. Name the release owner and a different operations fallback. Record both contact routes and test them privately before the pilot.

For a critical report, start the clock at receipt during covered hours. Otherwise start at the next opening. Escalate to the fallback at 30 covered minutes without acknowledgment. Target acknowledgment within one covered hour. Follow any shorter incident deadline in the signed terms. If staffing or contacts remain unresolved, keep the pilot on hold. Do not promise continuous coverage, service credits or recovery times without a funded agreement.

## Review customer data acceptance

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

With no funding, keep connections off and deliver only the offline exercise and open exceptions. Record unknown costs as unpriced. Defer any required certification, hosting, insurance or staffed response until the buyer funds it or an owner secures coverage.
