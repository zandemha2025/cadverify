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

## Gotchas
The separate tests cannot establish that a production deployment loaded those screens. Keep unreviewed pressure assumptions and missing costs visible.
