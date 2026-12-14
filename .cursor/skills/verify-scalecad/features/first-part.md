# From the public site to a private result

Use the **Website to first part (v4)** job on the pull request. It starts a disposable app, database, cache and CAD services on a GitHub runner. The web build header must match the checked-out commit. Never use production credentials or files.

## Inspect the product before creating an account

1. At 320, 390 and 1440 pixels, check that **Create account** is visible without scrolling. One tap must reach the email and password fields. Sign in, sign up and switch forms without selecting a file. A managed deployment offers the company sign-in instead.
2. Turn the bearing housing by dragging, tapping the controls and using the arrow keys. Change to X-ray. Open the video, close it with Escape and check focus. Block the video and follow **Explore the steps**.
3. Reveal the highlighted walls, inspect the machine hours and compare 100, 1,000 and 10,000 parts. The lowest molding price requires a design change. The make-or-buy comparison returns to 100 parts. Check all five questions, the workflow pages, file policy and pilot path. Decline tracking. Require no file controls or file submissions.
4. Use the form after a failed request. With file storage unavailable, a new account must still reach the workspace without a setup tour. Delay the account lookup, fail it and retry. Confirm a viewer cannot choose a file. Simulate a phone check, reload and verify that it precedes file selection. Do not send a text.

## Check email sign-in

The hosted conversion job uses [account-landing.mjs](../../../../frontend/scripts/account-landing.mjs) with a fresh signing secret and a [disposable recipient](../../../../scripts/e2e/account-landing.py). It signs and rotates a link locally on the runner. It skips the email provider and does not establish delivery.

1. At the confirmation screen, check that the token has gone from the URL. Confirm that no account exists until Continue.
2. Check the session and the first workspace. The account must have one login and no API key. Reusing the link in a new browser must fail without a session. A second link must open the same account with a second login and no new keys.
3. Inspect the five frames and the receipt in `account-landing/`. The checks exclude token values, session cookies and email addresses. Keep a separate test for an explicit request to create a key in Account.

## Check a part in the workspace

1. Choose an empty file and a file with the wrong extension. Exercise the 2 GB limit with a simulated file size. None should start a check. Pick a generated solid, read back the saved record and match its filename, private status and SHA-256 digest. Verify the volume independently. Check that the summary reports the save and explains that material and quantity affect prices.
2. At 390 and 1440 pixels, check that the material buttons are fully visible. At 320 pixels, tab from Close to Plastic. Confirm focus is visible and Open result remains reachable. Open result without dismissing an introductory overlay. Check that the answer gets focus and the heading appears without scrolling. Scroll to the 3D part, verify that the details, model and actions have their own space, then tap Process to return to the answer. Open the Cost tab. Require the order sizes to appear without scrolling on a phone. Compare each visible unit price with the cost response at the displayed quantity. Check the process names and tab through the list above the phone navigation. Change the quantity and check its new prices. At 901, 1024, 1280 and 1440 pixels, select the lowest and highest quantities and compare the unit prices to the stored estimates. Press Home and End in the chart. Read the selected price and tooling crossover at both limits.
3. Return to the homepage. **Open ScaleCAD** must open the workspace in one tap. Inspect a long multilingual name before submitting. Select a second part from the workspace and verify the separate record. No former walkthrough or search command should run a part. The **Show part tips** command must open a dismissible guide.

## Finished prices on a saved part

The job writes the two-file receipt first. Then [first-cost.mjs](../../../../frontend/scripts/first-cost.mjs) opens **Check a part** in the signed-in workspace. It uses the [synthetic T-slot block](../../../../backend/tests/test_mechanical_disconnects.py) and the runner’s Python environment.

1. Check the 90,800 mm³ block. When the plastic price arrives, choose **Aluminum** in the Checked panel. Expect two records without public links with distinct IDs and the same file digest. This stage sends one validation and two price requests.
2. Open **Cost** and select **10,000**. Read the saved and returned amounts for 3-axis milling and investment casting. The casting must be cheaper and explicitly exclude finish machining. Require milling to win among the complete, workable routes. Check its price and the explanation for omitted prices.
3. In **Compare**, put aluminum in A and plastic in B. Switch from 100 to 10,000 by click at 1440 pixels and tap at 320. Check the milling amount against the API. The casting cell must read **No finished price** with a dash for the difference. Open the milling cell in the cost breakdown and check its unit cost again.

Review `conversion/finished-price.json` and the `finished-*.png` images. Require both JSON receipts to pass. This checks how the app displays a modeled price. A shop still needs to confirm the process and the cost of finishing the part.

## Verify isolation

Run `frontend/scripts/workspace-privacy.mjs` on the same isolated service. Try switching organizations during an upload and after it completes. Verify the source file and 3D preview under each account, including with an old preview database and work label. Delete only the fixture, then check the receipt and reload the saved URL. Retain no session, address or entered credentials in screenshots.

Download the conversion job artifact and inspect the frames and `evidence.json` in `conversion` and `workspace-privacy`. Record missed checks. Use `site-journey.mjs` and `site-redesign-states.mjs` for legacy, managed and email-link flows. At 320, 390 and 1000 pixels, tab through the four menu links and check focus after Escape, an outside click and a resize. The email, CAPTCHA and phone fixtures cannot demonstrate message delivery. The browser checks do not measure visitor conversion rates.

## Refresh the public walkthrough

On a reviewed revision, use the CI workflow’s `record_product` option. `frontend/scripts/record-product.mjs` uses an original bearing housing made by `tour-part.py`, a disposable account and a declared 256 mm printer. Review the six order sizes, the report, the first highlighted wall and the machine view. Confirm the comparison is still for the same printer at 100 parts, and check every frame for private data. Keep raw recordings outside the web root.

Use Node, the frontend dependencies and FFmpeg with H.264 support. Set `recording` to the downloaded `website-redesign/tour` directory and run these commands from the repository root.

```sh
node frontend/scripts/prepare-tour.mjs "$recording"
node frontend/scripts/encode-tour.mjs "$recording"
```

The scripts check the capture manifest, frame hashes and displayed rates. Review the WebP crops, decoded movie, English captions, visible assumptions and `frontend/src/lib/site/product-demo.ts` against the recording before publishing.

## Distinguish outcomes from clicks

Use the existing analytics project only when the person opts in. In that population count unique visitors who reach the homepage, choose **Create account**, complete signup and open a saved result for their own part. Filter out visitors who signed in to an existing account. Use a fixed time window and report the window and counts alongside any percentage. Check phones separately from desktops. Never treat a missing event as proof someone abandoned the product.

* `site_create_account_clicked`, `signup_completed` and `saved_part_result_opened` mark the main sequence. For the last event the v4 check must finish successfully, have a validation and save receipt, and focus the answer after **Open result**. This covers the immediate single-part check. It excludes other viewers of a record, stored worker jobs, historical visits and ineligible or failed results.
* `site_demo_started` and `site_order_size_changed` describe optional exploration. Neither is required for signup. Compare visitors with and without those steps without assuming the demo caused the difference.
* Count `pilot_request_received` separately. It records a request with a receipt, not a booked meeting. No form fields or receipt values go in this event.
* Refuse analytics on Do Not Track and before consent. The visitor tool and session replay stay off the homepage, signup, workspace and supplier links. Never append file or part metadata, prices, email, receipt IDs or other user fields to the new event calls.
