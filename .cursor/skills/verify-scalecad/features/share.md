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

## Changing a shared decision

Use a disposable hosted database. Keep link addresses out of screenshots. Compare the same record ID before and after each change.

1. Run `backend/tests/test_supplier_links_pg.py`. In `test_review_replies_match_the_record_and_the_suppliers_access`, a rejected edit and an identical retry leave the original link open. A note edit, withdrawal, approval or reopening closes its stamped link. Require the page, CAD and quote submission to return the same end time. Signing again must leave that link closed and the second record available.
2. In `scripts/enterprise/commercial-browser.mjs`, share the 50-part decision with CAD and prices off. Edit the note, reopen the decision and withdraw the outcome, each with a fresh link. Before reload, require the count to drop and the URL and copy controls to disappear. Compare the response with both the saved record and the list.
3. Before undoing the shop adjustment, approve the current Fusion revision and share it at 50 parts. In Workbench, save a scenario, find the same record through search and reopen approval. Go Back. Share must offer creation. History must show Private and Unreviewed alongside the saved scenario. Undo the adjustment. A new approval of that revision must return HTTP 409 with `decision_stale`. Check that the record stays private and unreviewed.
4. In `scripts/e2e/p7-role-failure-journey-runner.mjs`, reopen the shared Classic record. Require the dialog, Shared marker and copy action to disappear. Compare the response and the saved record before refreshing.

## A saved check becomes a draft package
In the hosted website journey, `frontend/scripts/first-worker.mjs` opens Decision on the worker's saved price. Build a draft at 320 pixels with the default choices. At 1440 pixels request CAD for that record and build another draft. Check the request and receipt against the package, including the record ID. The CAD box resets after creation. The estimate stays private. Neither action starts a download or contacts a supplier. A direct attempt to fetch the draft ZIP must return 409.

The saved CAD indicator describes the build. At download the server checks the source again. Run `tests/test_rfq_cad_limits.py` for missing, unreadable, oversized and changed sources. Open the ZIP and compare its contents, omissions and warnings with the brief and manifest. Check an organization boundary and a legacy batch source. An individual link cannot borrow a file that is available only through a package.

## Gotchas
The temporary route does not exist in production. It cannot prove real session access, clipboard behavior or replacement. Check who may replace a link in `test_share_replace_pg.py`. The warning shows the state when the dialog opened. Another tab can change it later.
