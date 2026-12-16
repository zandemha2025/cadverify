# Evaluate engineering estimates

## Sub-features
Stored pressure screening, missing inputs, weldment unit cost and order total, partial coverage.

## How to get to it (user POV)
Check a synthetic hollow cylinder. Open Specs → Pressure wall screen → Enter a rated pressure and grade. Saving conditions alone does not run the screen. Open a steel frame in the bodies sheet. Change the frame order quantity.

## Driving it with pytest
From backend with local dependencies run `python -m pytest -q tests/test_pressure_screen.py tests/test_stored_pressure_screen.py tests/test_weldment_costing.py tests/test_part_bodies_api.py`. Run `npm test --prefix frontend` and check the pressure-screen and bodies model tests. Separately mount the components with local fixtures or drive the complete signed-in flow. Confirm missing inputs never yield approval and ten frames show both the unit and order amounts.

## Signed-in browser
Run `scripts/enterprise/progress-browser.mjs` as described in the skill. A touching frame fails the single-solid price attempt with GEOMETRY_INVALID. Wait for the separate four-body response. Check the steel assumption appears in the breakdown and the progress panel makes no plastic price claim. Choose 100 frames and compare $27.75 each and $2,774.64 total with the response. Confirm the estimate lists exclusions and says it is uncalibrated. For ten frames, use the model fixture or request `?qty=1,10` from the bodies endpoint.

For a single tube, omit grade, omit STL units and enter zero pressure in separate trials. Each must block submission. Run the screen at 300 bar with 316L and millimeters. The unreviewed result must be readable above the navigation at 320 and 390 pixels with shop setup available.

### Return to a note by keyboard

In the same hosted check, switch from Specs to Decision. On narrow screens let **The answer** receive focus before entering a draft. Press Shift+Tab, then Tab. Check that the same field has focus, its text is intact and its top, middle and bottom remain visible. Compare `focus-320-Decision.png` and `focus-390-Decision.png` under `decision-proof/progress/` with the checks in `progress.json`. Repeat the keyboard check at 768, 1280 and 1440 pixels.

## Gotchas
The separate tests cannot establish that a production deployment loaded those screens. Keep unreviewed pressure assumptions and missing costs visible.

## Finished prices

Use the [hosted coverage journey](../../../../scripts/enterprise/coverage-browser.mjs). Compare the aluminum and original records at 10,000 pieces. A casting that omits finishing must show no finished price and no percentage change. Confirm that the eligible mill, its cost breakdown and the comparison agree. Inspect `compare-finished.png`, `compare-320.png` and `breakdown-finished.png`. A historical summary with no supporting estimates cannot establish operation coverage.
