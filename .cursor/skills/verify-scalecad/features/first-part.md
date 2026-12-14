# From the public site to a private result

Use the **Website to first part (v4)** job on the pull request. It starts a disposable app, database, cache and CAD services on a GitHub runner. The web build header must match the checked-out commit. Never use production credentials or files.

## Inspect the product before creating an account

1. At 320, 390 and 1440 pixels, check that **Create account** is visible without scrolling. One tap must reach the email and password fields. Sign in, sign up and switch forms without selecting a file. Check that the Notion notice distinguishes the sign-in method from the password. When registration is closed, check the configured sign-in method without an offer to create an account. Test a managed company with a contradictory password signup flag. On a blocked security check, retry and match the new script’s nonce to that page’s response policy without logging it.
2. Turn the bearing housing by dragging, tapping the controls and using the arrow keys. Change to X-ray. Open the video, close it with Escape and check focus. Block the video and follow **Explore the steps**.
3. Reveal the highlighted walls, inspect the machine hours and compare 100, 1,000 and 10,000 parts. The lowest molding price requires a design change. At each size, confirm that the make-or-buy comparison uses the same quantity and printing estimate as the chart. Switch back to 100 parts from the comparison using the keyboard and check that the chart follows. Check all five questions, the workflow pages, file policy and pilot path. Decline tracking. Require no file controls or file submissions.
4. Use the form after a failed request. With file storage unavailable, a new account must still reach the workspace without a setup tour. Delay the account lookup, fail it and retry. Confirm a viewer cannot choose a file. Simulate a phone check, reload and verify that it precedes file selection. Do not send a text. With the disposable session, load `/login/complete` with a different destination in the query. Expect a 303 to `/app`, the same session and no new cookie. The provider itself needs a separate test.

On phones, seek to each of the seven caption cues. Confirm the order size, cost and redesign condition stay readable below the playback controls. Follow **How your files are handled** and confirm the first screen explains shared access. The signup privacy link must precede the submit button. A viewer should see saved parts without an invitation to spend checks.

## Check a part in the workspace

1. Choose an empty file and a file with the wrong extension. Exercise the 2 GB limit with a simulated file size. None should start a check. Pick a generated solid, read back the saved record and match its filename, private status and SHA-256 digest. Verify the volume independently. Check that the summary reports the save and explains that material and quantity affect prices.
2. At 390 and 1440 pixels, check that the material buttons are fully visible. At 320 pixels, tab from Close to Plastic. Confirm focus is visible and Open result remains reachable. Open result without dismissing an introductory overlay. Check that the answer gets focus and the heading appears without scrolling. Scroll to the 3D part, verify that the details, model and actions have their own space, then tap Process to return to the answer. Open the Cost tab. Require the order sizes to appear without scrolling on a phone. Compare each visible unit price with the cost response at the displayed quantity. Check the process names and tab through the list above the phone navigation. Change the quantity and check its new prices. At 901, 1024, 1280 and 1440 pixels, select the lowest and highest quantities and compare the unit prices to the stored estimates. Press Home and End in the chart. Read the selected price and tooling crossover at both limits.
3. Return to the homepage. **Open ScaleCAD** must open the workspace in one tap. Inspect a long multilingual name before submitting. Select a second part from the workspace and verify the separate record. No former walkthrough or search command should run a part. The **Show part tips** command must open a dismissible guide.

## Verify isolation

Run `frontend/scripts/workspace-privacy.mjs` on the same isolated service. Try switching organizations during an upload and after it completes. Verify the source file and 3D preview under each account, including with an old preview database and work label. Delete only the fixture, then check the receipt and reload the saved URL. Retain no session, address or entered credentials in screenshots.

Download the conversion job artifact and inspect the frames and `evidence.json` in `conversion` and `workspace-privacy`. Record missed checks. Use `site-journey.mjs` and `site-redesign-states.mjs` for legacy, managed and email-link flows. At 320, 390 and 1000 pixels, tab through the four menu links and check focus after Escape, an outside click and a resize. The email, CAPTCHA and phone fixtures cannot demonstrate message delivery. The browser checks do not measure visitor conversion rates.

## Refresh the public walkthrough

Each hosted website check generates the housing again, confirms the returned comparison against the saved decision and compares the displayed printer, job shop and redesign prices with those results. For a new set of frames, select the CI workflow’s `record_product` option. `frontend/scripts/record-product.mjs` uses an original bearing housing made by `tour-part.py`, a disposable account and a declared 256 mm printer. Review the six order sizes, the report, the first highlighted wall and the machine view. Confirm the recording identifies the return to 100 parts for the same printer, and check every frame for private data. Keep raw recordings outside the web root.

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

## Revoke consent with limited browser storage

Run `frontend/scripts/site-redesign-states.mjs` against the disposable build. The fixture maps the site hostname to the loopback server and intercepts the business visitor script. Never run this test against a live visitor session.

1. On Security, start with the former and current preferences both on. Confirm one stub visitor script loads. Block writes, choose **Decline all** and check both keys are gone. After two loads all three options must stay off. No second visitor script may load.
2. Block deletion as well. Check the notice that the opt-out applies only to this tab. Reload and confirm the script stays off.
3. Block tab storage too. Check the warning that the current script may still run. The page must not reload and restore stale consent.
4. In a released configuration without an authentication method or password override, an open registration flag must not expose password signup or sign-in. Test explicitly configured password, hybrid, company sign-in and closed registration separately.
