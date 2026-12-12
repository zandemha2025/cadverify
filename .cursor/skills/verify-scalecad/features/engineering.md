# Evaluate engineering estimates

## Sub-features
Stored pressure screening, missing inputs, weldment unit cost and order total, partial coverage.

## How to get to it (user POV)
Check a synthetic hollow cylinder and open the part's use conditions. Open a steel frame in the bodies sheet. Change the frame order quantity.

## Driving it with pytest
From backend with local dependencies run `python -m pytest -q tests/test_pressure_screen.py tests/test_stored_pressure_screen.py tests/test_weldment_costing.py tests/test_part_bodies_api.py`. Run `npm test --prefix frontend` and check the pressure-screen and bodies model tests. Separately mount the components with local fixtures or drive the complete signed-in flow. Confirm missing inputs never yield approval and ten frames show both the unit and order amounts.

## Gotchas
The separate tests cannot establish that a production deployment loaded those screens. Keep unreviewed pressure assumptions and missing costs visible.
