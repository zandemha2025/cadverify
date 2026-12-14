# Check positioned parts and assembly pricing

## Run both signed journeys

Use the [hosted verification setup](../SKILL.md#hosted-verification) on a disposable runner. The [signed job](../../../../.github/workflows/ci.yml) runs both journeys with the full suite. The zoom tests need full Chromium. The [AS1 fixture loader](../../../../backend/tests/cad_fixtures.py) requires the original Gmsh example and checks its digest.

For a focused run, use the signed job’s environment at the repository root. Keep the same journey list when you verify the saved results.

```sh
proof=$(mktemp -d "$RUNNER_TEMP/assembly.XXXXXX")
backend/.venv/bin/python scripts/enterprise/workspace_lab.py "$proof" --only assembly basis
backend/.venv/bin/python scripts/enterprise/workspace_lab.py "$proof" --only assembly basis --verify --expect "$GITHUB_SHA"
```

Check the source and tree in `status.json`. Compare each journey’s `results.json` with the [required labels and frames](../../../../scripts/enterprise/browser_contracts.json). Retain failed checks and their frames.

## Inspect the assembly

1. At `/app/check`, choose `as1-tu-203.stp` and select **Check it**. Compare the displayed result with `assembly/measurements.json` and the [AS1 counts](../../../../docs/enterprise/assembly-verification.md#as1-measurements).
2. In **Positioned part**, select the plate. Check all 14 neighbors in **Measured pairs**. Follow a neighbor below the eighth row. Check that focus moves to the new heading.
3. Return to the plate and press **N** in the selector. Select another nut. Check that the highlight moves in the rendered model and the tree path changes. In `assembly/selection.json`, check that selection triggered WebGL draws. With automatic rotation off, the next five idle frames should need no draws.
4. Compare `assembly/pairs.png` with `assembly/incomplete.png`. The [assembly script](../../../../scripts/enterprise/assembly-browser.mjs) simulates a partial scan after the real upload. The partial result must say **Clearance is unconfirmed**. An unpriced occurrence keeps the total **Pending**.
5. At `/verify`, upload the same file. Select the rod and open **What this estimate includes**. Compare the grade, verdict, and rate digest in `assembly/earlier-process.png` with the priced route in the analysis response.

## Check the pricing inputs

1. In the [pricing journey](../../../../scripts/enterprise/basis-browser.mjs), select **Steel** while the STEP probe runs. Check `basis/basis.json` for a declared material and a default region.
2. Select the rod. Compare **Process review** with `basis/route.json`. The wire EDM estimate must say **Review required** even when the general design check passes.
3. Open **Pricing inputs**. Choose **Stainless** and **Saudi Arabia**. Enter `9` in **Assemblies per year** and select **Recalculate assembly**.
4. The script supplies a stale response once. Check that `basis/mismatch.png` hides the old price. Select **Retry analysis** to get a new result.
5. Compare `basis/recalculated.png` and `basis/costs.json`. Eight nuts per assembly give a lot of 72 per year. The total still covers one assembly.
6. Clear the annual count and recalculate. Confirm that the region stays selected and the lot returns to eight nuts. Inspect `basis/reset.png` for the restored price.

The [NIST reference tests](../../../../docs/enterprise/evidence.md#e01-and-e02) run separately. A complete pair scan cannot establish the intended fit, dimensional conformance, or supplier cost.
