# From homepage to saved check

Use the **Website to first part (v4)** job on the pull request. It starts the app on a disposable GitHub runner with its own database, cache and CAD services. The web build header must match the checked-out commit. The job runs `node frontend/scripts/site-conversion.mjs` against that runner only.

1. At 320, 390 and 1440 pixels wide, confirm that the centre of **Check my part** opens the system file picker without scrolling. **Get started** must take one tap to the account form. Check the privacy dialog from the footer and decline tracking.
2. Try two files, a wrong extension and a long multilingual name. Switch to sign-in and back. Reload before entering an email. Confirm the page offers to choose a file again without displaying the old name. Try an empty file, recover with a valid one, then remove it. Reload again and check the reminder is gone. The browser must send no POST until the account form is submitted.
3. Deny storage access. Confirm the form shows a recovery message and sends no account request. Restore storage and retry with the same selection.
4. Wait for the real validation and cost responses. Read the saved record back and match its name, private status and SHA-256 digest against the bytes chosen on the homepage. Check the measured volume independently. Read the “Checked” panel. Once the record is saved it must drop the device-only badge and explain that material and quantity can change prices.
5. At 390 and 1440 pixels, check that the material buttons are fully visible. At 320 pixels, tab from Close to Plastic. Confirm focus is visible and Open result remains reachable. Open result without dismissing an introductory overlay. Open the Cost tab and compare each visible unit price with the cost response at the displayed quantity.
6. Return to the homepage. **Open ScaleCAD** must open the workspace in one tap. Choose a second part from the homepage. Verify its separate record. Visit the former walkthrough URL and search commands. Use the search command **Show part tips** and check that you can dismiss the guide. Only the two user-selected parts should run.

Download the conversion job artifact and review `conversion/evidence.json` and the images beside it. Inspect the first screen, the empty sign-up form with its selected file and the result at phone size. Never upload production files, session data or filled authentication forms.

Use Tab from the open menu button at 320, 390 and 1000 pixels. Traverse all four links. Check focus after Escape, an outside click and a resize to desktop width. In the email-link fixture, switch forms with a selected part. Confirm the server-provided address, check the warning before company sign-in and remove the file.

The **Browser E2E (human + enterprise)** job exercises public links, redirects, email-link behavior and service failures through `frontend/scripts/site-journey.mjs` and `site-redesign-states.mjs`. These use fixtures for email, CAPTCHA and refusal paths. They do not demonstrate email or SMS delivery. Neither job measures a visitor conversion rate.
