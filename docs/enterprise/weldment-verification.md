# Verify a named fabrication bid

Q03 asks whether a price covers the exact assembly that the buyer approved. The [buyer worksheet](../../scripts/enterprise/fabrication-browser.mjs) and the [supplier bid](../../scripts/enterprise/weldment-browser.mjs) have different owners. A worksheet describes the buyer's assumptions. Only the named supplier can quote or correct the offered amounts. A purchasing reviewer can accept an eligible source for a permitted purpose.

## Trace one assembly

Use the [disposable test setup](commercial-verification.md#reproduce-the-checks) on a GitHub-hosted runner with a fresh checkout of the revision under review. Set `PYTHON` to the absolute path of the backend interpreter. The API runner starts a socket-only PostgreSQL instance. The browser lab starts a separate application with synthetic accounts. Both remove their services on exit.

```sh
out=$(mktemp -d)
revision=$(git rev-parse HEAD)
node --test frontend/src/components/v4/decisions/domain.test.ts
scripts/enterprise/verify.sh "$out/api" api
scripts/enterprise/prove.sh "$out/model"
"$PYTHON" scripts/enterprise/workspace_lab.py "$out/web" --only fabrication weldment
"$PYTHON" scripts/enterprise/workspace_lab.py "$out/web" --verify --expect "$revision" --only fabrication weldment
```

Inspect `web/status.json`, both journeys' `results.json` and the screenshots. Keep the evidence private. Compare the following values with the responses from the same run.

1. The buyer approves revision E of a four-body frame. The worksheet declares USD 20 per assembly. In `weldment-scope.png` the supplier sees ten A36 assemblies, four joints, the shop process and inspection. The request grants reply access. The CAD, private worksheet and internal estimate stay with the buyer.
2. Leave cutting blank, set joining to zero, then try a total of at least ten billion. The browser must block each attempt. A direct signed request with material alone must return 422. The inbox and comparison must still contain no offer.
3. In `weldment-bid.png` read the eight amounts for a completed assembly. They sum to USD 21.123456, including USD 11.123456 of material. In `weldment-compared.png` the lot total must be USD 391.234560. The example adds USD 180 in separate charges once to ten unit prices.
4. Follow **Record this bid**. Verify that the buyer cannot edit the supplier's recurring amount or operation costs. In `weldment-reviewed.png` check the independently accepted receipt against the assembly digest, grade, revision and bid.
5. The supplier changes cutting from 2 to 1 and fit-up from 1 to 2. The total stays fixed. The earlier receipt loses eligibility. Only the correction can enter the ranking. After replacement, the old link must return 404 to the supplier. The buyer keeps both versions. The old manifest must fail on the new request. A bid with the new digest starts at version one.

The browser checks both text directions at 320, 390, 640 and 1280 CSS pixels. The [PostgreSQL tests](../../backend/tests/test_weldment_bids_pg.py) also load historical offers with and without a commercial scope. The original recipient can still read an active request and replay the identical command. A missing grade blocks corrections, comparisons and imports. A replacement supplies the approved grade without changing the original digest.

## Check the state model against the service

The [Fabrication model](../../scripts/enterprise/Fabrication.tla) follows one approved use, one named contact, an initial bid, one correction and one replacement. The alternative starting state is a historical request without a grade. `ExactAssemblyOnly` fails if the model accepts a defective bid, stages another operation split, approves an obsolete draft or uses a stale reviewed source.

| Transition | Code under review |
| --- | --- |
| Init, ReadHistory | [Supplier inbox](../../backend/src/services/supplier_inbox.py) reconstructs the original projection in `_verify`. The exact retry path in `respond` returns the saved record before validating a new bid. |
| Submit | `_scope` includes the approved grade. `respond` checks the current offer and calls `fabrication_problem`. [Buyer comparisons](../../backend/src/services/supplier_bids.py) repeat the scope and amount checks. |
| Prepare | [Receipt validation](../../backend/src/services/supplier_receipts.py) reconciles eight amounts. [Evidence staging](../../backend/src/services/supplier_evidence.py) calls `_scope` and `check_receipt` to compare each operation with the current offer. |
| Review, UsePrice | `commit`, `review` and `exclusions` recheck the current scope. `current_invitation` confirms that the offer remains the latest version on a quoted invitation. |
| Replace, Discard | `issue` closes the previous request. Leaving a draft unused does not delete its staging record. |

Read `model/fabrication.log` for the intact run. Require no errors and an empty queue. In [the statechart procedure](../../.cursor/skills/verify-rfq-release/SKILL.md), inspect `Fabrication` and each broken configuration. Each broken run must violate `ExactAssemblyOnly`. Compare the shortest trace to the corresponding [service mutation](../../scripts/enterprise/weldment_controls.py) in `api/weldment-controls.json`. Each mutation changes one guard in a private copy. The restored tests must all pass.

| Disabled guard | Rejection the test must detect |
| --- | --- |
| CheckGrade | A correction on an ungraded historical request |
| CheckAssembly | A different revision, process or quantity |
| CheckManifest | A digest from another request |
| CheckBreakdown | Material as the entire price |
| CheckAmount | A discrepancy of 0.000001 per assembly |
| CheckOperations | A different split between cutting and fit-up at the same total |
| CheckFresh | An earlier price used after correction |

The model treats defects as categories. It combines import and review into one transition and omits SQL, concurrency, digest calculations, arithmetic, identity checks and access revocation. The service tests check decimal equality and changes between preview and commit. The [named release model](../../.cursor/skills/verify-rfq-release/SKILL.md#namedrelease) covers access separately. Invented prices cannot establish a shop's capability, actual costs or prediction accuracy.
