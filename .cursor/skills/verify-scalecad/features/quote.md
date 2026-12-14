# Reply to a request

## Sub-features
Open process, buyer-selected process, exact quantity, optional lead time, duplicate receipt, unverified evidence.

## How to get to it (user POV)
Open the buyer's part link, read the requirements, select a process if needed and submit a price. A buyer opens an unread quote from Notifications or follows **Supplier replies** in Your shop → Actual costs → Logged actuals. Search by shop, part or quantity. Expand **Review reply** and compare the price, date and terms. Replies stay unverified and outside calibration.

## Buyer check

In the hosted `release-policy` journey, use the new disposable link after the owner removes the restriction. Keep the earlier link closed. Record a $0.004 response for 1,000,000 parts and a seven-day lead time. Close the new link. Select the notification in **Unread**. The individual link and **Review replies** must both open the replies view without putting quote data in the address. Check the price, quantity and note at 1340 and 320 pixels, search for a missing name and then for the Arabic shop name, and return through Actual costs. Verify the original price still shows and remains unverified. Retain the buyer alert and reply frames without the temporary address.

## Driving it with Playwright
Use the two generated part links. Enter $12.75 for Price each. Start Shop (optional) with `StudyShop` so the verifier can find both receipts. Enter 7 days for 420 units and 3650 days for 1,000,000 units. Check Send quote stays disabled without a process, select 5-axis milling, submit and wait for Quote sent. Confirm both quantities, prices, processes and unverified flags in `stored.json`. Open the legacy link and require a request for a fresh link.

## Gotchas
The generated data includes no real suppliers. The buyer-selected process, deduplication and changed inputs need test_quote_back.py as well. The browser run does not certify the buyer's Actual costs view.
