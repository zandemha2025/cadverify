# Reply to a request

## Sub-features
Open process, buyer-selected process, exact quantity, optional lead time, duplicate receipt, unverified evidence.

## How to get to it (user POV)
Open the buyer's part link, read the requirements, select a process if needed and submit a price. Buyers find receipts in Shop under Actual costs.

## Driving it with Playwright
Use the two generated part links. Fill Price each, check Send quote stays disabled without a process, select 5-axis milling, submit and wait for Quote sent. Confirm the two quantities and selected process in stored.json. Open the legacy link and require a request for a fresh link.

## Gotchas
The generated data includes no real suppliers. The buyer-selected process, deduplication and changed inputs need test_quote_back.py as well. The browser run does not certify the buyer's Actual costs view.
