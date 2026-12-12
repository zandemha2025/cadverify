# Share a part

## Sub-features
Audience, expiry, quantity prefill, CAD and price opt-in, replacement and revocation.

## How to get to it (user POV)
Open Parts, Cost records, a record, then Share. Check the retained file and review what the recipient sees. Manage an existing link under Share links.

## Driving it with Playwright
The local component journey opens /proof-fixture with demo and worst data. Wait for quantity, check Include the CAD file, submit Create and copy. Verify false by default and true only on deliberate selection. Confirm the cost stays off. Compare the callback payload against the public API tests.

## Invalid quantity
For each worst-case width, the browser enters nonnumeric text, attempts to send and checks the alert and empty callback output. The preview must omit invalid numbers. Restoring the quantity clears the error and the submitted request must preserve the corrected value.

## Gotchas
The temporary route does not exist in production. It cannot prove real session access, clipboard behavior or replacement. Check replacement separately through test_share_replace_pg.py.
