# From homepage to saved check

Use the **Website to first part (v4)** job on the pull request. It starts the app on a disposable GitHub runner with its own database, cache and CAD services. The web build header must match the checked-out commit. The job runs `node frontend/scripts/site-conversion.mjs` against that runner only.

1. At 320, 390 and 1440 pixels wide, confirm that the centre of **Check my part** opens the system file picker without scrolling. **Get started** must take one tap to the account form. Check the privacy dialog from the footer and decline tracking.
2. Try two files, a wrong extension and a long multilingual name. Switch to sign-in and back, remove the held file, then pick a generated solid. The browser must send no POST until the account form is submitted.
3. Deny storage access. Confirm the form shows a recovery message and sends no account request. Restore storage and retry with the same selection.
4. Wait for the real validation and cost responses. Read the saved record back and match its name, private status and SHA-256 digest against the bytes chosen on the homepage. Check the measured volume independently.
5. Return to the homepage. **Open ScaleCAD** must open the workspace in one tap. Choose a second part from the homepage. Verify its separate record. Visit the former walkthrough URL and search commands. Only the two user-selected parts should run.

Download the conversion job artifact and review `conversion/evidence.json` and the images beside it. Inspect the first screen, the empty sign-up form with its selected file and the result at phone size. Never upload production files, session data or filled authentication forms.

The **Browser E2E (human + enterprise)** job exercises public links, redirects, email-link behavior and service failures through `frontend/scripts/site-journey.mjs` and `site-redesign-states.mjs`. These use fixtures for email, CAPTCHA and refusal paths. They do not demonstrate email or SMS delivery. Neither job measures a visitor conversion rate.
