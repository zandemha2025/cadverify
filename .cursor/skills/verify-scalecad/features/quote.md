# Reply to a request

## Sub-features
Open process, buyer-selected process, exact quantity, optional lead time, duplicate receipt, unverified evidence.

## How to get to it (user POV)
Open the buyer's part link, read the requirements, select a process if needed and submit a price. A buyer opens an unread quote from Notifications or follows **Supplier replies** in Your shop → Actual costs → Logged actuals. Search by shop, part or quantity. Expand **Review reply** and compare the price, date and terms. Replies stay unverified and outside calibration.

## Buyer check

In the hosted `release-policy` journey, use the new disposable link after the owner removes the restriction. Keep the earlier link closed. Record a $0.004 response for 1,000,000 parts and a seven-day lead time. Close the new link. Select the notification in **Unread**. The individual link and **Review replies** must both open the replies view without putting quote data in the address. Check the price, quantity and note at 1340 and 320 pixels, search for a missing name and then for the Arabic shop name, and return through Actual costs. Verify the original price still shows and remains unverified. Retain the buyer alert and reply frames without the temporary address.

In the hosted website job, [the supplier and buyer check](../../../../frontend/scripts/buyer-replies.mjs) uses the disposable 17-part request created by [the pricing check](../../../../frontend/scripts/first-cost.mjs). Submit $0.004 each and a seven-day lead time in a second browser context. Confirm the buyer can open the quote from **Unread** after the link closes. Follow the group and item destinations. They must omit quote details and identifiers.

Check the sender’s confirmation and the buyer’s price, quantity, lead time and unverified label. At 320 × 568 pixels, the first screen must show the price and quantity together. Search for an absent shop, recover the row by its Arabic name and clear the search. In the longer list, search for `2 parts` and check that neither 12 nor 22 parts appears. Bare digits can also match a shop or a part ID. Check keyboard focus, then follow **All actual costs** back to the labelled price. Keep the `reply-*` frames and `finished-price.json` from the conversion artifact. With a separate 26-row browser fixture, press Enter on **Show 1 more**. The next summary must get focus and be visible. Paste the displayed number, the quantity with its unit and the abbreviated part ID into search in turn. Each must find that reply alone. Use the isolated tests in `actuals-derive.test.ts` to find an older reply after 26 newer jobs.

## Driving it with Playwright
Use the two generated part links. Enter $12.75 for Price each. Start Shop (optional) with `StudyShop` so the verifier can find both receipts. Enter 7 days for 420 units and 3650 days for 1,000,000 units. Check Send quote stays disabled without a process, select 5-axis milling, submit and wait for Quote sent. Confirm both quantities, prices, processes and unverified flags in `stored.json`. Open the legacy link and require a request for a fresh link.

## Gotchas
The generated data includes no real suppliers. The buyer-selected process, deduplication and changed inputs need test_quote_back.py as well. The browser run does not certify the buyer's Actual costs view.
