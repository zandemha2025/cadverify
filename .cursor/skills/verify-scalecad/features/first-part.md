# From the public site to a private result

Use the **Website to first part (v4)** job on the pull request. It starts a disposable app, database, cache and CAD services on a GitHub runner. The web build header must match the checked-out commit. Never use production credentials or files.

## Inspect the product before creating an account

1. At 320, 390 and 1440 pixels, check that **Create account** is visible without scrolling. One tap must reach the email and password fields. Sign in, sign up and switch forms without selecting a file. Try personal and work addresses. The limits must say that previous checks count. Return 503 for the allowance lookup. The email form must offer a sign-in link and avoid promising free checks. Then restore the plan response and check both limits. Run `plans.test.ts` and `email-tier.test.ts` for partial data, zero, one and larger allowances. Check that the password form sends no phone field or text message. When needed, the signed-in workspace asks for a phone number before a free check. Check that the notice about support and follow-up names Notion, distinguishes the sign-in method from the password and separates analytics. Read it and the Terms link before the submit button. Confirm the notice and a 44-pixel button both fit the first screen in password signup. When registration is closed, check the configured sign-in method without an offer to create an account. Test a managed company with a contradictory password signup flag. On a blocked security check, retry and match the new script’s nonce to that page’s response policy without logging it.
2. Turn the bearing housing by dragging, tapping the controls and using the arrow keys. Turn on **X-ray**. Tap the model, then drag down with a little sideways movement. Check that the inside stays visible in `inside-*.png`. Drag sideways to rotate and return to the outside view. Open the video, close it with Escape and check focus. Block the video and follow **Explore the steps**.
3. Reveal the highlighted walls, inspect the machine hours and compare 100, 1,000 and 10,000 parts. The molding estimate requires a design change and a switch to polypropylene. At each size, confirm that the make-or-buy comparison uses the same quantity and printing estimate as the chart. Switch back to 100 parts from the comparison using the keyboard and check that the chart follows. Check all seven questions including the file limit and free checks, the workflow pages, file policy and pilot path. Decline tracking. Require no file controls or file submissions.
4. Use the form after a failed request. With file storage unavailable, a new account must still reach the workspace without a setup tour. Delay the account lookup, fail it and retry. Confirm a viewer cannot choose a file. Simulate a phone check, reload and verify that it precedes file selection. Do not send a text. With the disposable session, load `/login/complete` with a different destination in the query. Expect a 303 to `/app`, the same session and no new cookie. The provider itself needs a separate test.

At 320 and 1440 pixels, select each order size. Match the **Printing costs** label to the selected price. At 10,000 parts the breakdown should show $12.42 each for printing. The $3.66 molding estimate requires a redesign. Press Enter to open the breakdown. Match the four lines and estimated printing range to the saved PLA housing in `tour/capture.json`. Only the labor line should drop as quantity rises. The orange segment represents labor on the same dollar scale in every row. Check `unit-cost-*` and `redesign-*` for clipped or overlapping values.

Change the design view, available hours, print quantity and sourcing quantity before following each guide. The guide must open on the same selection. Keep the `guide-*` frames. Reload to check a fresh visit with default values. Leave preset choices out of links, account fields and browser storage. On each of the four guides, tap **Create account** and inspect the two empty fields. Keep `guide-account-*` and `guide-signup-*`. In **Make it or buy it?**, compare a quote with the estimates. Only a purchase can tell you what you pay today.

At 320 and 1440 pixels, change **Time available** from 80 to 120 hours, then use Enter to switch back. The same 100 housings need about 113 machine hours. Both headlines should say the part fits. Check for **33 hours short** in `fit-*.png` and **7 hours left** in `capacity-*.png`. Only the second should show a green check. The dark box represents the part’s outer dimensions. The enlarged view shows its shape. Open all four guides and try **Get started** from the sourcing comparison. It should still take one tap to reach the form.

On phones, seek to each of the seven caption cues. Confirm the order size, cost and redesign condition stay readable below the playback controls. Follow **How your files are handled** and confirm the first screen explains shared access. Look for separate locations for saved files and temporary uploads. Settings cannot verify physical residency. The signup privacy link must precede the submit button. A viewer should see saved parts without an invitation to spend checks.

At 320 and 1440 pixels, follow **Account privacy** from signup. Compare the homepage, Privacy and Security. All three should explain that a work email alone gives coworkers no access and that everyone in the workspace can see saved parts and costs. Inspect `privacy-audience-320.png`. After signup, check that the same audience appears above **Choose file** in `workspace-320.png` and `workspace-390.png`. Open **Your files and data**. Verify that **In short** also explains how share links and quote packages give others access. Inspect `workspace-audience-390.png`.

## Confirm entry conditions and alternate paths

* At 320, 390 and 1440 pixels, open **What counts?** on signup. Try touch and keyboard. Rechecking the same file uses the same check. A free allowance doesn’t reset. Close the answer, try a work address and a personal address and verify that the form stays on signup. Inspect `allowance-320.png` and `free-checks-320.png`. The security page must distinguish workspace membership from a matching email domain.
* Read the phone requirement on signup with the API rule enabled and the web setting absent. Check the fallback when the public allowance is unavailable. No number is collected at signup.
* In the pilot form, simulate autofill in the hidden website field. Check the warning, retained details and zero requests. Retry with the unchanged details. The browser simulation must record only one request even after the first response is lost. The service tests check how receipts are persisted.
* At 320 pixels on a personal account choose a ZIP containing two generated parts. Count the files inside, offer a single part and confirm no file was sent. At desktop width give the work account seven free catalog parts. Choose the same ZIP, review the batch and match its name and allowance before a run starts. Use `home/part-choice.test.ts` for the exhausted, unknown, loading and pilot states.

## Check email sign-in

The hosted conversion job uses [account-landing.mjs](../../../../frontend/scripts/account-landing.mjs) with a fresh signing secret and a [disposable recipient](../../../../scripts/e2e/account-landing.py). It signs and rotates a link locally on the runner. It skips the email provider and does not establish delivery.

In the email-only form, try an empty address, an address with no full domain and the long and multilingual cases in `site-redesign-states.mjs`. Require an inline message associated with the field, focus on the field and no request. Correct the address, then check that the first attempt sends exactly one request. The test simulates the delivery result.

1. At the confirmation screen, check that the token has gone from the URL. Confirm that no account exists until Continue.
2. Check the session and the first workspace. The account must have one login and no API key. Reusing the link in a new browser must fail without a session. A second link must open the same account with a second login and no new keys.
3. Inspect the five frames and the receipt in `account-landing/`. The checks exclude token values, session cookies and email addresses. Keep a separate test for an explicit request to create a key in Account.

## Start typing before the page finishes loading

In the classic browser job, `scripts/e2e/training-guide-e2e.mjs` holds the signup scripts. Fill both visible fields while **Create account** is disabled. Let the scripts run. Check that both values survive, submit once and reach Verify with no required tutorial. The receipt should report `typedBeforeScripts` and `fieldsPreserved`. A screenshot must mask both fields. Repeat with autofill on classic password login and the email link form, using a disposable account and intercepted responses.

In `site-conversion.mjs`, delay the invitation lookup. The invited person can submit only after the address appears and locks. On ordinary signup, overwrite both fields without sending an input event. Check the request and the visible fields after a simulated service failure, then retry with the same details. In `site-redesign-states.mjs`, repeat the silent replacement for email signup. Check the recipient on both attempts and the server’s confirmed address on success. Keep field values out of the receipts.

Continue the classic journey with the pinned STEP cube. At 1,000 parts the saved nylon estimate and recommendation must both say $3.1284 each. Match each PDF recommendation to its own quantity, process, material and price. Add the CSV lines for each estimate and compare the sum with the stored unit cost. In the supplier copy check for accidental disclosure of both the exact and rounded prices. Run `node --test scripts/e2e/training-guide-e2e.test.mjs` to check that swapped prices, missing lines and early rounding fail.

### Compare a supplier invoice

1. Run the invoice cases in `backend/tests/test_actuals_validation.py`. A $4.00 total for 100,000 parts must survive preview, payload conversion and comparison as $0.00004 each. Reject a total that would disappear during division. In `validation/words.test.ts` keep $1,299.9945 intact and mark the unit price for $1 split three ways as approximate. When the comparison rounds its inputs, show the figures used in the formula.
2. Run `frontend/scripts/invoice-preview.mjs` through the hosted first-part job at 320 and 1280 pixels. Use the checked file in three synthetic invoices. Compare the preview response and visible prices with $0.00004, $1,299.9945 and about $0.333333. Check that the supplier suggestion names the actual **Invoice** column and uses the whole quantity. Each row number must fit on one line and clear the part name. The pull request leaves empty lines before row 5001. The main push uses rows 2 to 4. Inspect the `invoice-source` and `invoice-row` frames, then cancel each preview. Require zero import requests. This exercise stops before saving.
3. In `test_actuals_bought.py` compare a $0.014 outside estimate with an invoice of $0.006 each. Expect +133.3%. A shop adjustment must leave an independent supplier offer alone. If the original outside price is missing, withhold the comparison.
4. In `test_outbound_copies.py` check the public and RFQ copies. A $10 original unit with a declared 35% range must show $6.50 to $13.50 on both. The private $15 adjustment and measured $9.90 to $10.10 range must stay private. Without the declared percentage, omit the range.
5. In `test_weldment_costing.py` compare a welded frame’s unit price with the center of its range. Check the ten-frame order independently of the rounded unit price.

## Check who can start an upload

In the enterprise build, keep the signed-in account and active organization separate. Test both sides of each boundary.

1. In `site-conversion.mjs`, simulate a read-only account with an admin membership. **Check a part** stays disabled. Require a 200 from the page and the access policy. Before the first upload, **Open your parts** must show the **Parts** heading and **No parts**. Background traffic can continue during the check. Change only the account permission after picking a file in `workspace-binding.test.ts`. The browser must keep the file local.
2. Delay the phone check until after Home appears, then turn off text delivery. Look for **Phone codes unavailable**, a support link and a retry. Require zero phone requests and no number field. Restore delivery and retry. The form should return without sending a message.
3. With a Pro plan and a separate free batch allowance, require phone verification only for batches. At 320 and 1440 pixels, check **Recent batches** and the single-part picker. The batch picker stays closed until delivery returns. Use `catalog-model.test.ts` to check incomplete replies.
4. Inspect the controlled-upload notice on Home, Check and Batches. In `session-browser.mjs`, pause a disposable workspace through its real policy API. Check the owner and viewer separately. Only the owner may open **Organization controls**. Check the 320-pixel frame, lift the pause and recheck the picker.

Keep the simulated service responses separate from the policy change in the disposable database. Neither test contacts an SMS provider or submits a customer file.

## Check a part in the workspace

1. Choose an empty file and a file with the wrong extension. Exercise the 2 GB limit with a simulated file size. None should start a check. Set the size of a synthetic STEP file to 1 GiB, below the transfer ceiling. Inspect the authenticated capability response from the test worker. When that limit is lower, the browser must offer a different file without transmitting CAD, a filename or a hash. Check `step-size-refusal-320.png`. Pick a generated solid, read back the saved record and match its filename, private status and SHA-256 digest. Verify the volume independently. Check that the summary reports the save and explains that material and quantity affect prices.
2. At 390 and 1440 pixels, check that the material buttons are fully visible. At 320 pixels, tab from Close to Plastic. Confirm focus is visible and Open result remains reachable. Open result without dismissing an introductory overlay. Check that the answer gets focus and the heading appears without scrolling. Scroll to the 3D part, verify that the details, model and actions have their own space, then tap Process to return to the answer. Open the Cost tab. Require the order sizes to appear without scrolling on a phone. Compare each visible unit price with the cost response at the displayed quantity. Check the process names and tab through the list above the phone navigation. Change the quantity and check its new prices. At 901, 1024, 1280 and 1440 pixels, select the lowest and highest quantities and compare the unit prices to the stored estimates. Press Home and End in the chart. Read the selected price and tooling crossover at both limits.
3. Return to the homepage. **Open ScaleCAD** must open the workspace in one tap. Inspect a long multilingual name before submitting. Select a second part from the workspace and verify the separate record. No former walkthrough or search command should run a part. The **Show part tips** command must open a dismissible guide.

## Reopen the result you just checked

1. Use the **Home** tab immediately after opening the first result. Confirm that the original document is still open. At 320, 390 and 1280 pixels compare the estimate for 100 parts with the process for one part under **Recent records**. Both must show their quantity. A saved choice must show its own order and method. The first saved filename must appear in **Recent records**, with its record ID in the link. Reopen it there. Check the elapsed time in `conversion/evidence.json` against the 30 second cache lifetime. If longer, use the short cache test to verify immediate invalidation separately.
2. In the same isolated conversion job run `frontend/scripts/first-worker.mjs` through `site-conversion.mjs`. Upload a generated gzipped STL. Follow the real job through the local relay, worker and private saved price. Check the uncompressed hash, job ID and price record at 390 pixels. Without scrolling, confirm that the saved answer has focus and the heading **Ways to make it** is visible above the tabs. Only a new upload or link started in this tab should move focus. Try revisiting a record, changing the price ID and clearing the workspace in `stored-check.test.ts`. The relay does not exercise a hosted object store. Open History and check both links to the displayed record. Compare Standing and the decision row with the saved estimate for 100 parts. The same record must contain a different one-piece price. First intercept a recheck without a saved ID. It must stay on History. Then recheck the retained file through the actual endpoint. Compare the ID and hash against the saved private record, verify the count of checks used is zero and inspect the two `history-*.png` frames.
3. Open a missing record on that same part. It must report the unavailable record and make no request for an alternative price. At 320 pixels simulate just the worker's pricing failure. Confirm that **Open measurements** reaches that analysis and the page never requests another estimate. Inspect the three `worker-*.png` frames and `conversion/finished-price.json`.
   - At 390 pixels, submit another generated compressed part. Hold its start request until you switch to **Home**. Let the worker finish. Open the exact price from **Work in progress**. Simulate a missing record on that first read only. Retry against the service. Compare the job, upload, file hash and private price ID. The answer should receive focus once and appear without scrolling. Reload and confirm focus stays off the answer. Inspect `worker-bar-390`, `worker-retry-390` and `worker-recovered-390`.
   - At 390 pixels, start a direct STL check, hide progress and return Home before the validation response. Compare the link in **Work in progress** with the saved price ID. Open it and check the file hash, material, privacy and focus on **Ways to make it**. Inspect `direct-bar-390` and `direct-opened-390`. Use `part/work-price.test.ts` to repeat with the same bytes and different materials. Use `work/work-resume.test.ts` to check that another price and the history for this part keep the new link visible.
4. Run `checked-record.test.ts`, `stored-check-model.test.ts`, `kept-job-model.test.ts`, `home-derive.test.ts` and `home/data.test.ts`. Compare two materials on the same geometry. A missing, malformed or mismatched record must keep the price unavailable. A fresh visit without a requested price may still open the current record.
5. Run `test_stored_check_receipt.py`, `test_data_deletion_checks.py` and the PostgreSQL cases in `test_data_deletion_pg.py`. For a completed worker result, delete the part as its owner. Confirm the check list, check detail and old upload status no longer expose the deleted name or hash. A sibling part, a different organization and a catalog ZIP must remain intact. Verify that a running job can finish and a stalled one does not block deletion.

## Check a pending deletion receipt

Use [the retention journey](../../../../scripts/enterprise/retention-browser.mjs) in **Signed enterprise decisions** with a disposable organization. Close it and select **Check status**. The same administrator must see the same receipt in the workspace named on the original receipt. The refresh must keep the cleanup pending until the final check. Inspect `retention/organization-refreshed.png` at 320 pixels in right-to-left layout. Verify the other member is signed out. Close a separate disposable account and confirm it offers no further status check. This exercise cannot confirm disposal at a hosting provider.

## Finished prices on a saved part

The job writes the two-file receipt first. Then [first-cost.mjs](../../../../frontend/scripts/first-cost.mjs) opens **Check a part** in the signed-in workspace. It uses the [synthetic T-slot block](../../../../backend/tests/test_mechanical_disconnects.py) and the runner’s Python environment.

1. Check the 90,800 mm³ block. When the plastic price arrives, choose **Aluminum** in the Checked panel. Expect two records without public links with distinct IDs and the same file digest. This stage sends one validation and two price requests.
2. Open **Cost** and select **10,000**. Read the saved and returned amounts for 3-axis milling and investment casting. The casting must be cheaper and explicitly exclude finish machining. Require milling to win among the complete, workable routes. Check its price and the explanation for omitted prices.
3. In **Compare**, put aluminum in A and plastic in B. Switch from 100 to 10,000 by click at 1440 pixels and tap at 320. Check the milling amount against the API. The casting cell must read **No finished price** with a dash for the difference. Open the milling cell in the cost breakdown and check its unit cost again.
4. Download the private JSON and cost inputs CSV. Match the JSON estimates to the original pricing response. Reopen the saved record and check that the casting now lists finish machining as missing. The price and original evidence must stay unchanged. The CSV must include the milling lines and omit the unfinished casting price.
5. Use only this generated part and the disposable runner. Create a one-day link with costs enabled and CAD disabled. At 10,000 units a second, signed-out browser must see the milling amount. At 17 units it must show no finished price. In each case check the file returns 404 and the revoked link returns 410. Never store the actual links or account details.
6. In **Decision** at 320 pixels, enter `12,40`, try a fractional count, then try $0.0001 for 10 million parts. Each must display a warning without sending a price. Save $12.40 for two. Expect one scoped write, $6.20 each and the source you entered. Reopen at 1440 pixels. Compare the original record with its saved estimates before the edit. No second calculation or change to the estimates is allowed.

Use `backend/tests/test_finished_prices.py` and `frontend/src/components/v4/part/finished-price.test.ts` to reopen a decision that carries an exclusion only on the selected price or one sourcing option. Check the other quantity, material and shop. Each should retain its own eligible price. In `test_pilot_report.py`, reverse two saved calculations for the same file. Require the same savings per record, with no savings for a tie or missing calculation. In `test_cad_fixes.py`, compare the costs before and after a repair. Neither side may count a blank as a complete part.

Older supplier packages can lack the field that marked an unfinished casting or forging. Run `backend/tests/test_frozen_rfq_prices.py`. The saved request must keep its original process and quantity. A blank price must stay out of the supplier copy unless the record shows finishing was included. Check a mixed order and repeat the export. The original stays unchanged.

Review `conversion/finished-price.json` and the `finished-*.png` images. Require both JSON receipts to pass. This checks how the app displays a modeled price. A shop still needs to confirm the process and the cost of finishing the part.

### Return to a repriced order

1. In **Cost**, enter **25** under **Other quantity** and choose **Price 25**. Match the process, grade and unit price to the saved response.
2. Open **History**. When **Decision history** appears, use the browser’s Back button. Check the record, order size, price and breakdown link again. Reload and repeat the checks.
3. At 320 pixels, open a link naming both saved records. Expect **Saved price unavailable** and no price sheet. Go Back and verify the original 25-unit order again.
4. Review `finished-ambiguous-320.png`, the `finished-repriced*.png` frames and the quantity entry in `conversion/finished-price.json`. Reopen the earlier 10,000-unit record.

### Find a price on an older record

1. Open the earlier aluminum record at **100** and select **5-axis milling**. At 1440 pixels use the keyboard to open search and choose **Cheapest at 10,000**. At 320 pixels type `cheapest at 10000` and tap the result. Match the price to the saved 3-axis milling estimate. Inspect `finished-search-*` and `finished-search-price-*`.
2. Open **Specs** from search. Check that aluminum is selected at the same price. Return to **Cost** and search for **Cost breakdown**. Expect one matching command. In the breakdown check the line total per part, grade and quantity. Compare the record ID on all three pages. Inspect `finished-search-specs-*` and `finished-search-lines-*`.

### Correct a price without losing its lot size

1. Reopen the saved $12.40 for two. Choose **Change**, enter `18,50` for ten and cancel after the warning. Reopen the fields and check the original price and count. Saving them unchanged should make no request.
2. Enter $1.005 for seven parts at 1440 pixels. The display rounds the per-part amount to $0.143571. Reload and check that **Change** still shows $1.005 and seven. Repeat at 320 pixels with $0.004 for one part. Match both writes to their responses and to `finished-corrected-price-*`. Confirm the original estimate and decision still match the saved record.

### Follow a selected price

The same browser job compares a saved row against what a person reads. Keep the test account, file and rates on the disposable runner. Use the fresh aluminum response for the amounts.

1. In **Cost**, choose 3-axis milling, then 5-axis milling at 10,000. For each, match the material, price, cost lines and range to the saved estimate. **How sure is this?** should distinguish measured geometry from typical rates. Check both bounds in the expanded panel. Inspect `finished-cost-evidence-1440.png`.
2. Open the 5-axis breakdown. Switch to 100 and refresh. Save the text from **History**. In **Compare**, the selected 100-part price belongs between the smallest and largest orders. Choose 3-axis at 10,000. Go back, click **Copy decision summary** and read back the clipboard on the disposable runner. Require the original 5-axis price for 100. Go forward and require the 3-axis price for 10,000. Inspect the middle, Back and History frames.
3. Return to 5-axis at 10,000. In **Summary**, turn the saved part with the arrow keys. Home resets the angle to zero. Check `finished-selected-summary-1440.png` for the rendered part. Move the order slider by keyboard and mouse, reload and verify the selected order. Return to 10,000 and follow the process, material, order and record through each tab.
4. Open the older method link without a grade at 99. Require an unavailable message with no amount. Choose the offered 100-part price and verify the same saved record. Inspect `finished-unpriced-order-1440.png`.
5. In **Decision**, repeat the two milling choices at 100 parts and 320 pixels. The headline and open evidence must use the same method, material and price. Inspect `finished-decision-evidence-320.png`. Choose **Keep buying from our supplier**. The headline must show the $6.20 entered earlier, with its source and no modeled range. Inspect `finished-supplier-price-320.png`. Changing selections must leave the write count at one.

### Add a machine to the same part

In the hosted [machine comparison](../../../../frontend/scripts/machine-compare.mjs), start with the saved aluminum part and no machines. On pull requests the catalog fixture adds Chinese and Arabic text and a long asset number to one mill’s name. On main use its ordinary catalog name. Its capabilities and rates stay unchanged. Save the mill once. If the first response has no saved result, keep the old record and offer a retry. The retry uses the stored file and no additional check.

Open `finished-price.json`. Under `machineComparisons`, check the button positions before selecting a quantity and again in **Before** and **Now**. All six order sizes must fit inside the panel. Each button must be at least 44 pixels high and receive a click at its center. A page that fits the window can still hide the last quantity inside a panel.

* At 320 pixels, select 10,000. In `machine-now-320.png`, read the entire quantity and the machine name. In `machine-lines-320.png`, compare $37.4319 outside with $28.716 in-house. The navigation must leave the figures clear.
* At 390 and 1280 pixels, select 100. The same rates give $46.7115 outside and $37.9956 in-house. Compare `machine-before-1280.png` with `machine-now-1280.png`. Both button labels must stay on one line. Check that the price sits clear of all three machine dimensions, including the 508 mm height. Compare the same price in `machine-card-1181.png` and `machine-card-1440.png`. The word **each** can wrap. All digits of $37.9956 must stay together.
* At 1181, 1280 and 1440 pixels, read **Desk organizer — T-slot.stl** in full. Check `heading` in the saved comparison. Leave at least 8 pixels between the name and the tools (`toolGap`). Check the center of all six actions from **X-ray** through **Delete** without activating them. Each must receive the pointer. The tools must clear the enlarged model (`modelGap` greater than zero).
* Open **Next steps**, go back and choose **Decide**. Refresh. Verify that the decision belongs to the same part and the new saved record. The [control tests](../../../../frontend/scripts/machine-compare.test.mjs) reject clipped or blocked controls and a different machine name.

### Compare your machine with a job shop

Use the browser’s disposable response for the same 3-axis operation, material and 100 parts. The job shop should show $19.73 each and 7 to 10 days. Switch to the existing supplier and back. The job shop must keep its own amount and dates. Its card must leave out machine time, confidence and cost lines from the in-house estimate for that record. Check `finished-job-shop-320.png` and `finished-job-shop-1440.png`. Reopen Make with the practice response set to an outside decision at $19.7301. The summary and 3-axis row must agree. Expand the row and check for the job shop’s 7 to 10 days. Remove just the outside offer from the response and reload. Both amounts should say “Not priced” and the choice should still say “outside”. Inspect `finished-job-saved-*.png` and `finished-job-withdrawn-*.png`, including the row captures at 320 and 1440. Confirm zero writes to the decision, then compare the saved recommendation and estimates with the originals.

In a separate response keep the price of 10,000 pieces and reduce its input total to $0.0040. Compare the warning and unchanged price on the part and its saved record. Neither view should add a rounding line for the missing cost. Check `finished-gap-part-*.png` and `finished-gap-record-*.png` at both widths.

Repeat the comparison in the Node tests with equal prices, a missing operation and a duplicate row. Opening History, copying the decision or inspecting saved costs must preserve which side supplied the figure.

In the adjusted case, the saved manufacturing recommendation costs more than the shop offer. Check **Review the saved pick** in `finished-job-review-320.png` and `finished-job-review-1440.png`. The test verifies the wording without writing a new decision.

### Match saved prices and annual spend

Use the same revision in both hosted jobs. The classic runner serves the earlier Programs page. The signed [coverage journey](../../../../scripts/enterprise/coverage-browser.mjs) serves the current one.

* In the classic runner, open the saved steel and polymer estimates at 100 pieces. Check $7.2657 against $5.193 and a difference of −$2.0727. At 5,000 and 12,000, only one side has a price. Look for the missing comparisons in `saved-prices-320.png` and `saved-prices-1440.png`. Check $85,963.20 a year for 12,000 steel parts at $7.1636.
* In the signed journey, open the program after rechecking the desk organizer. Compare the program card, total and member row in `programs-v4-320.png` and `programs-v4-1440.png`. At 25 parts and $51.4365 each, all three should say $1,285.91 a year.

### Approve the order you compared

Follow **Decide** and reload the saved result. At 320 and 390 pixels the five controls must sit above the decision with room for each label. Inspect both `machine-decision-*` frames.

In the isolated decision, change only the context returned by one read. The price is $200 per two parts with annual demand of 1,000. At 100, check the per-part saving and the absence of an annual claim. Choose **Show 1,000**. Compare the saving to the stored 1,000-part estimate at both widths. Inspect `annual-before-320` and `annual-matched-*`. Remove the override and reload the original $12.40 per two.

Review that supplier price at 320 pixels and save the order for 100 parts. At 320 and 1280 pixels change quantities before signing. Expect approval and note saving to stay disabled. Restore the order and compare the note, quantity, source, $6.20 unit price, lot and $620.00 total with the saved record. Approve at 1280 pixels. Reopen the signed result at both widths. Check `approval-guard-*`, `approval-restored-*`, `approval-order-*`, `approval-route-*` and `approval-signed-*`. The route must show the entire selected name and respond to keyboard focus. Keep the long multilingual fields for pull requests and ordinary catalog names and notes for the main push.

Inspect the Records list in `record-quantities-320.png` and `record-quantities-1280.png`. The suggested process must include its one-part quantity. The price range, crossover when present and short ID must fit below it. Check that the selected supplier row still says 100 parts. Fail the browser run if either line clips on any record.

In the same disposable shop, send the approval, reopen and withdrawal requests that an older workspace tab would send. Omit the review timestamps. Check for three 409 replies with a refresh instruction. Verify the first refusal leaves the order unsigned. Sign from the current page, then verify both later refusals leave the time and order intact. Check that the 409 response includes the same instruction in `message` and `detail`. Older Part tabs read only `detail`. Check `oldTabRefusals`, `oldPartRefresh` and `signedOrderPreserved` in `finished-price.json`. In `test_supplier_decision_basis.py`, change a 100-part order to 200 before signing. Only the refreshed tab should be able to approve 200.

In `catalog-pricing.mjs` the board uses synthetic rows linked to the disposable decision. Compare the line amounts, totals and approval warnings at both widths. Open the saved decision on mobile and the print summary on desktop. Inspect the `catalog-*` frames. Check the database-backed catalog tests separately for imported prices and parent lots.

### Check an uneven range

Inspect `finished-preview-320.png`, `finished-preview-390.png` and `finished-preview-1024.png`. Check that the saved part fits inside its column and you can reach the order controls below it. At 320 pixels the column has 16 pixels of space on each side, leaving 288 for the viewer.

The browser test also changes one read response for the generated part. It marks the range as synthetic and puts the lower end one dollar below the estimate and the upper end four dollars above. The summary and comparison must show both endpoints with the correct source. Check the marker one fifth of the way across the bar in `finished-asymmetric-320.png` and compare the selected row with its details in `finished-asymmetric-1440.png`. Read back the saved record from the service without the fixture and check that every estimate is unchanged.

The same temporary response marks molding as needing a design change. Open **Why, on the part** and check that the record in the part address matches the saved aluminum calculation. Inspect `finished-redesign-source-1440.png` and `finished-redesign-result-1440.png`. The polymer result for the same file must stay separate.

In the Node tests, repeat with a $10 price and a $9 to $14 interval. A symmetric percentage would give the wrong lower bound. Verify the real, synthetic and assumed labels, an older record with missing evidence, an overlapping pair and two disjoint intervals. The residual count can include quotes. It cannot establish how many jobs were paid.

The aluminum check has one grade per method. Use the Node tests in `frontend/src/components/v4/part` and `frontend/src/components/v4/workbench` for other cases. Switch two grades with different prices, change which method is cheapest, remove a price and duplicate a different one. A missing selection must stay unavailable. A price for a redesign can explain that option without becoming a ready choice. Check the record beyond the first 50, a failed refresh, a second check of the same file and the link to an unsaved estimate after its original tab closes. An expired local estimate must never fetch a substitute. These checks cover display and record selection. They cannot establish the actual cost of a job.

## Verify isolation

Run `frontend/scripts/workspace-privacy.mjs` on the same isolated service. Try switching organizations during an upload and after it completes. Verify the source file and 3D preview under each account, including with an old preview database and work label. Delete only the fixture, then check the receipt and reload the saved URL. Retain no session, address or entered credentials in screenshots.

Download the conversion job artifact and inspect the frames and `evidence.json` in `conversion` and `workspace-privacy`. Record missed checks. Use `site-journey.mjs` and `site-redesign-states.mjs` for legacy, managed and email-link flows. At 320, 390 and 1000 pixels, tab through the four menu links and check focus after Escape, an outside click and a resize. The email, CAPTCHA and phone fixtures cannot demonstrate message delivery. The browser checks do not measure visitor conversion rates.

## Classic Verify

Run the human and enterprise browser jobs with disposable accounts. After signup, wait for the enabled **Check your first CAD part** control and the empty account’s upload prompt. A change to the Verify URL can precede the records response.

The STEP checks wait for both the stage preview and the cost result. A failed response, aborted body, missing GLB header or truncated payload must fail the journey. In the repeated verification case, navigate to Records while the cost response is pending. Let the preview finish before loading another document. Run `scripts/e2e/verify-ready.test.mjs` for the ordering and failure controls.

## Refresh the public walkthrough

Each hosted website check generates the housing again, confirms the returned comparison against the saved decision and compares the displayed printer, job shop and redesign prices with those results. Use `tour/capture.json` to compare the saved printer, dimensions, material, order size and cycle time with the displayed hours. Run `check-workshop.test.mjs` to catch altered quantities, units or times. For a new set of frames, select the CI workflow’s `record_product` option. `frontend/scripts/record-product.mjs` uses an original bearing housing made by `tour-part.py`, a disposable account and a declared 256 mm printer. Review the six order sizes, the report, the first highlighted wall and the machine view. Confirm the recording identifies the return to 100 parts for the same printer, and check every frame for private data. Keep raw recordings outside the web root. The [updated machine view and movie](https://github.com/zandemha2025/cadverify/actions/runs/49232210937) use the capture from `db947d58`. Check all three 256 mm dimensions and the closed outline of the part envelope.

Use Node, the frontend dependencies and FFmpeg with H.264 support. Set `recording` to the downloaded `website-redesign/tour` directory and run these commands from the repository root.

```sh
node frontend/scripts/prepare-tour.mjs "$recording"
node frontend/scripts/encode-tour.mjs "$recording"
```

The scripts check the capture manifest, frame hashes and displayed rates. Review the WebP crops, decoded movie, English captions, visible assumptions and `frontend/src/lib/site/product-demo.ts` against the recording before publishing.

## Distinguish outcomes from clicks

For a seven-day cohort, start with each consenting visitor’s first homepage `$pageview` with `status` equal to `signed_out`. Include only visitors who had the full seven days to convert. Count distinct people at each step in order and divide those who reached the answer by the starting group. Report counts and the date range. Split by phone and desktop. Missing events can also mean a consent change, blocking or a different device.

* `site_create_account_clicked` measures the signup action. `signup_completed` covers password registration. The sequence excludes email links, single sign-on and returning accounts.
* `saved_part_result_ready` means this tab received a completed check with a saved estimate. A failed price after validation and a confirmed worker result without both a price and an analysis produce a `check_failed` diagnostic. Reopening history or losing contact with the worker cannot confirm a new outcome. Compare people with an answer ready against people who opened one. A successful retry can follow an error.
* `saved_part_result_opened` requires focus on a saved answer. For an immediate check, select **Open result** after validation and pricing. Also hide progress before it finishes and select **Process**. Try again after a failed price recovers. On desktop, use Enter to return from the cost chart. Looking only at the chart leaves the answer sheet unfocused and does not count. Do not count an unfocused answer, an old page or repeated opens of the same price in memory. For a compressed file, the worker must return a price and an analysis. The viewer must load that exact price for the same part after a check started here. A History visit, a job resumed after a reload or another viewer opening the same record does not qualify.
* Run `analytics.test.ts` and `signup-click.test.ts` with synthetic account changes. Test a fresh tab with a prior identity, delayed analytics startup and a late profile response. Confirm each anonymous visit keeps its own identity. Verify that the homepage label survives event filtering. These checks cannot confirm vendor delivery.
* `site_demo_started` and `site_order_size_changed` describe optional exploration. Neither is required for signup. Compare visitors with and without those steps without assuming the demo caused the difference.
* Count `pilot_request_received` separately. It records a request with a receipt, not a booked meeting. No form fields or receipt values go in this event.
* Open a decision with analytics previously enabled. In the decision browser test, require no automatic write to the account profile. Then withdraw consent. Only one denial without attribution can reach the profile endpoint. Check a second tab with `analytics.test.ts`.
* Refuse analytics on Do Not Track and before consent. The visitor tool and session replay stay off the homepage, signup, workspace and supplier links. Never append file or part metadata, prices, email, receipt IDs or other user fields to the new event calls.

Run `lib/site/activation.test.ts` and `components/v4/part/stored-check.test.ts` for result outcomes. Run `components/site/signup-click.test.ts` with the consent and analytics tests. It uses the real signup link and click handlers with inert substitutes for the analytics services. With analytics consent, count one click even if visitor identification also forces a full page change. Require zero after consent withdrawal. These checks do not verify vendor delivery.

### Verify one consented conversion

Read `measurement/receipt.json` from the hosted conversion job. `frontend/scripts/activation-path.mjs` starts the same production web build in an isolated process. It uses a new disposable account and a random analytics project key. The browser intercepts requests before they can reach an external service. Leave recording and visitor identification off. Only the loopback process with the disposable test key accepts automated analytics events. The live project keeps its user agent filter.

Check that zero requests precede consent, including while the dialog is open. Verify that both the signup and the authenticated profile request retain the choice. The homepage view and signup click must have the same visitor. The SDK’s identity event must connect that visitor to the account that opens the result. Look for exactly one identity link and one password signup. Wait for `saved_part_result_ready` while the answer is still closed. Then choose **Open result**. The same account must report one ready event and one opening, both from the same site. Record the file selection and the tap on **Open result** in the browser before the page handles each action. Check that signup precedes file selection, then the result becomes ready, the visitor taps, the answer receives focus and the app counts the opening. Earlier focus fails the check even if the SDK delivers that event later. Profile synchronization and delivery can finish later. A saved price alone must count zero. A recording or any tested private value in the captured event bodies fails the run. The receipt contains counts and statuses only.

`activation-events.test.mjs` exercises missing, duplicate, cross-account and private events plus the request encodings. These checks prove what the browser attempted to send in the isolated configuration. The vendor’s ingestion, identity resolution and production conversion rate remain unverified.

## Revoke consent with limited browser storage

Run `frontend/scripts/site-redesign-states.mjs` against the disposable build. The fixture maps the site hostname to the loopback server and intercepts the business visitor script. Never run this test against a live visitor session.

1. On Security, start with the former and current preferences both on. Confirm one stub visitor script loads. Block writes, choose **Decline all** and check both keys are gone. After two loads all three options must stay off. No second visitor script may load.
2. Block deletion as well. Check the notice that the opt-out applies only to this tab. Reload and confirm the script stays off.
3. Block tab storage too. Check the warning that the current script may still run. The page must not reload and restore stale consent.
4. In a released configuration without an authentication method or password override, an open registration flag must not expose password signup or sign-in. Test explicitly configured password, hybrid, company sign-in and closed registration separately.

## Keep the first check in the right account

Run `check-workspace.test.ts` in both `app/api/proxy` and `components/ui`. Try an older tab with neither workspace header, then one missing header at a time. For dashboard checks with a check ID, fit and repair, part uploads, link import, catalog runs, the parts library, bill of materials import and package creation, the proxy must return 409 before reading the body or calling the API. The browser checks include an account action after a workspace change. Inspect the no-file controls in `workspace-privacy/evidence.json`. The direct API and classic batch client have separate contracts.

Run `lib/verify/inventory-workspace.test.ts` with two generated parts, a mapping and a bill of materials. Before the workspace is known or after a failed check, no file may leave the tab. A retry must send each file once with the expected account and workspace. Switch organizations, then confirm the tab stops uploads and reads before showing the other library.

Run `backend/tests/test_auth_client_ip.py` to verify that a signed dashboard signup cannot copy a verification number into a customer contact. Keep the explicit direct-contact test. These cases use invented numbers and no external delivery.

Use the signed-in website job on disposable accounts. Read the route replies alongside the visible result.

* Run `workspace-privacy.mjs`. Pick a file in a second tab, then switch organizations in the first. Repeat after signing in to a different account. In the old tab, press **Check it**. The request for size limits must return 409. Also pause delivery of a successful limit response and switch before the final membership lookup. That lookup must return 409. In both cases check for zero proxy writes, transfer attempts, filenames or mesh hashes from the old tab, no file control, and **Open Home** returning to a fresh workspace. A normal check must send its existing account and organization to both validation and cost. The server authenticates both independently. These headers can only stop a request.
* Run `site-conversion.mjs`. Reload phone verification with an old number in storage, a matching marker and a different person's marker. Only the authenticated lookup may fill a number. Block every SMS request. A changed account on the lookup, send or code submission must remove the controls. Only the mismatched lookup uses the real backend. The phone sent and challenge replies use fixtures.
* Run `site-redesign-states.mjs` over loopback TLS. Conflicting session cookies must stop the provider return and workspace. Closing a session needs a positive version from the API. Losing server confirmation must show the warning. Check that the browser discarded campaign data on either outcome and after withdrawing consent.
* In `backend/tests/test_workspace_binding.py`, try valid credentials with a different account, organization, duplicate header and two session cookies. Confirm no write and no identity in the refusal. The test also covers older clients with no expected account. In `test_customer_sync.py`, run the PostgreSQL cases to check removal of consent-bound fields. No external CRM is contacted.

This evidence covers the immediate check, selected account actions and the listed scenarios. It does not prove every integration, a running third-party identity service, SMS delivery, or erasure of data already sent externally.

### Review a file before sending it

Run `pending-file.test.ts` and the top bar sequence in `site-conversion.mjs`. On a 320-pixel screen, pick a ZIP containing two generated STL files. Check the count and the absence of **Check it**. Pick a different ZIP containing one part and a text file. Require the warning that the entire ZIP would be sent. Choose another file. At 1440 pixels pick the second test part and compare the destination with the active organization. Require zero fingerprint lookups or file transfers before **Check it**. Then match the private saved record to the selected file. Inspect `top-zip-320.png`, `whole-zip-320.png` and `top-review-1440.png`. Inspecting a ZIP directory locally cannot validate its contents.

### End a session with an open part

In `workspace-privacy.mjs`, keep a generated result open at 320 pixels. Match its 3D preview to the stored file. Sign out through the account menu in a second tab. The test simulates a return to the first tab because headless tabs can all remain visible. A real membership or usage read must return 401 for the old identity. Check `session-ended-320.png`. The filename, canvas, file input and account menu must disappear. Choose **Sign in again** and verify that the stale tab sends no writes.

Run `workspace-binding.test.ts` and `upload-access.test.ts`. A revoked session during a worker check closes the workspace. A permission error on a single record preserves the session. While two delayed successful reads are pending, hide the tab and signal a usage change. Return with a revoked session, a changed workspace or continued access. Ignore both old answers. A valid return must keep the file picker mounted. The check covers a confirmed refusal on refresh or an authenticated request. It cannot detect a remote sign-out while a tab is idle and offline.

### Recover after leaving the last organization

After a missing membership or phone check, wait for the new account’s membership and allowance replies, then verify the action the visitor can use. Inspect the safe response statuses in the first-part evidence if this step fails.

An account can have no memberships. In `site-conversion.mjs`, simulate an empty membership list with no active organization. Confirm that the workspace offers invitation instructions, support and sign-out. No file picker or saved model may be present. Restore the membership response, choose **Check access again** and wait for the signed-in picker. This proves recovery after access returns. It does not test an email delivery.

## Return from billing with a part waiting

Use the isolated `workspace-privacy.mjs` job with two disposable users, two organizations and no payment credentials. Keep both the first failure and a fresh run. The billing and usage responses below include fixtures. They cannot establish that a payment succeeded.

1. Run `verify-billing-switch.mjs` through the privacy job. Check real billing reads for the current account and a different expected account. A mismatch must return 409. The checkout and portal controls must stop on a marked refusal, even after a valid plan appeared.
2. In `verify-held-return.mjs`, open the return URL without confirmation. Expect no receipt or prompt to resume. Seed held files under a different account and a different workspace. Neither filename may appear.
3. Return with a confirmed plan fixture and a matching held file. Open review in two tabs. Exactly one may show that file and **Check it**. Reading the review must send zero checks. The other tab can choose a file. Check the usage text before acting. The URL alone cannot establish a charge, a plan, or a check.
4. Run `pending-part.test.ts`, `part-upload.test.ts`, `stored-check.test.ts` and `workspace-binding.test.ts`. Cover expiry, a changed command, a missing receipt and simultaneous work. Only a matching request can reuse an upload. An old tab must stop when access changes. A quota refusal must leave other uploads alone.
5. Include `mesh-cache.test.ts`, `buy-price.test.ts`, `api-retry.test.ts`, `verify/preview-mesh.test.ts` and `workspace-file.test.ts`. Check the expected account and organization for a saved model and a price edit. In the bound workspace, refuse the membership lookup before a new preview or photo submission. Only the membership read may reach the network. Check that a refused repaired file never starts a download.
