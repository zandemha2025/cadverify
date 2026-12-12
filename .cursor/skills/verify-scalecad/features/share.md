# Share a part

## Sub-features
Audience, expiry, quantity prefill, CAD and price opt-in, replacement and revocation.

## How to get to it (user POV)
On a saved part, use Share in the toolbar or Decision → Share a link. Also check the workbench and the record under Parts → Cost records. Review what the recipient sees, including the retained file. A writer can create a link. Only the maker or an organization admin can replace it or switch it off. Check New link and Switch off, then reopen the old address in a separate session.

## Driving it with Playwright
The local component journey opens /proof-fixture with demo and worst data. Wait for quantity and confirm both CAD and cost start off. Check Include the CAD file only at 390 pixels. Submit Create and copy. Verify the callback allows CAD only at 390 and always omits cost. Compare the payload against the public API tests.

## Invalid quantity
For each worst-case width, the browser enters nonnumeric text, attempts to send and checks the alert and empty callback output. The preview must omit invalid numbers. Restoring the quantity clears the error and the submitted request must preserve the corrected value.

## Signed-in browser
Run `scripts/enterprise/progress-browser.mjs` with a disposable database. On the saved tube, Chromium denies clipboard access. The toolbar must offer a selectable link and explain how to copy it. Closing the dialog must leave no copy confirmation. Decision → Share a link must warn before replacing the active link. Cancel, switch it off and check the saved status.

## Gotchas
The temporary route does not exist in production. It cannot prove real session access, clipboard behavior or replacement. Check who may replace a link in `test_share_replace_pg.py`. The warning shows the state when the dialog opened. Another tab can change it later.
