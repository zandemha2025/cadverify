# What the 71 checks establish

Find a package ID in the [verification map](../../scripts/enterprise/package_cases.json). Read `shows` for the behavior under test and `gap` for the decision still owed. `source` points to the original requirement. Follow `tests` to the named cases and `browser` to the exact action labels in a signed-in journey.

For example, I01 checks that two uses of one design keep their plant prices separate. The browser checks a second use and a swapped response. The database test checks replay and a stale history. A plant owner must still confirm the actual assignments. Similarly, a hold on an unreviewed supplier file can be the correct test result.

## Review a specific change

1. In **CI / Build Proof**, check the run ID, attempt and branch head. A pull request tests the merge with its base. The evidence records the tested merge commit. Compare its tree with the proposed release tree.
2. Open **Verify evidence for 71 work packages**. Download `package-evidence-RUN-ATTEMPT` and read `packages.json`. It must report all 71 IDs. Version 2 records the digest of the verification map in `cases_sha256` and the digest of the sorted, compact JSON for the [pytest parameters](../../scripts/enterprise/package_variants.json) in `variants_sha256`. Check the test names and browser actions for the package of interest. A shared check can support several decisions.
3. In **Signed enterprise decisions**, use `proof-signed-RUN-ATTEMPT`. Match `decision-proof/status.json` to the commit and tree. Open the named journey's `results.json` or `progress.json`, then inspect its frames. Check the input, action, answer and any reason to withhold approval. A screenshot by itself cannot establish a database write.
4. Inspect the other relevant jobs. Supplier release and model proofs, migrations, service recovery, container builds and the ordinary first-use journey have their own boundaries. See [release verification](release-verification.md) and [customer data acceptance](acceptance.md).

The [workflow](../../.github/workflows/ci.yml) uses temporary runners and invented or public inputs. It never needs a supplier account or real CAD from a buyer. Keep private records, credentials and raw service logs out of the artifacts.

## Reproduce the join

The [collector](../../scripts/enterprise/package_receipts.py) processes each suite on its own runner. It requires a complete pytest or TAP summary and the named passing cases. Node TAP identifies a test by its exact title, so an ambiguous match fails. The lab checks require passing named methods. A lab test that runs only in the separate rollback job cannot count as a pass here.

For each backend test in the map, the collector checks the exact parameter IDs. For example, the buyer price import test must pass with a cached part (`[True]`) and a fresh read (`[False]`). Omitting either ID or substituting a different one fails the check, even if pytest reports a passing suite. Each mapped backend test absent from the parameter list must pass once without parameters.

The browser collector checks the full [journey list](../../scripts/enterprise/browser_contracts.json), result digests, minimum counts and named assertions after the browser harness verifies the bundle. It rejects a partial run even if every requested action in one package succeeded.

For S09 through S11 the recovery job restores a tenant, reconciles the incident record and exercises a distinct compatible release on both the primary and a fresh cluster. The join requires [all three sets of counts](../../scripts/enterprise/recovery_receipt.py) from the same workflow revision, tree, run and attempt. The counts and digests cannot authorize a production recovery or release.

For E02, the Linux image runs [all 12 reference cases](evidence.md#e01-and-e02) with network access disabled. The worker checks its installed source against the revision. The [reader](../../scripts/enterprise/reference_receipt.py) checks the archive and test hashes, all native exits, two AP242 comparisons and five recovery trials. A missing archive or failed case leaves E02 open. These public drawings cannot establish performance on a customer's files.

For U09, the browser artifact contains `queue.json`. Its [reader](../../scripts/enterprise/queue_receipt.py) checks the selection and filters, omits warm-up and reload times from the medians, and checks the runner, browser and fixture. A single run contains no comparison with the previous release. To compare compatible, independently verified attempts, pass their `queue_sha256` values from the two combined artifacts.

```sh
python3 -ESB scripts/enterprise/queue_receipt.py compare prior/queue.json current/queue.json \
  --before-sha256 "$prior_pin" --after-sha256 "$current_pin"
```

The six case artifacts expire after seven days. The combined report lasts 14 days. Set `run` and `attempt` to the workflow's numeric IDs and `revision` to the 40-character commit in the report. In a clean checkout of that revision, run the following from the repository root with Python 3.12 and GitHub CLI.

```sh
(
  set -eu
  test "$(git rev-parse HEAD)" = "$revision"
  work=$(mktemp -d)
  printf 'Evidence directory %s\n' "$work"
  gh run download "$run" --pattern "case-$run-$attempt-*" --dir "$work/cases"
  gh run download "$run" --name "package-evidence-$run-$attempt" --dir "$work/hosted"
  GITHUB_RUN_ID="$run" GITHUB_RUN_ATTEMPT="$attempt" GITHUB_SHA="$revision" \
    python3 -ESB scripts/enterprise/package_receipts.py verify "$work/cases" \
    "$work/packages.json" --revision "$revision" --tree "$(git rev-parse 'HEAD^{tree}')"
  cmp "$work/packages.json" "$work/hosted/packages.json"
)
```

A successful `cmp` exits silently. Keep the six download folders intact. The browser artifact contains both `browser.json` and `queue.json`. CI also accepts all seven files together in a single directory. Mixing layouts, attempts, revisions or registry versions fails the check.

The comparison establishes that the reports agree byte for byte. Use the original workflow to confirm their provenance. If an attempt fails, rerun all jobs together.

## Maintain the checks

Change a behavior, its tests and the map in the same revision. If a mapped pytest case changes, compare the exact bracketed IDs in the verbose runner output with `package_variants.json`. Review each new or removed input and keep each list sorted. Demonstrate that the test fails on the broken behavior. Preserve older failures under their original run IDs. Check the mapping and negative controls with a lightweight command.

```sh
python3 -ISB -m unittest discover -s scripts/enterprise -p 'test_package_receipts.py'
```

The report keeps `authority` false even after every test passes. It establishes named outcomes for controlled inputs. It grants no permission to use customer data, share a file, approve a design, spend money, change a source system or publish a release.
