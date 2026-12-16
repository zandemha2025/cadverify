# I09 · Verify a local Fusion handoff

**Local experiment only.** A CAD administrator can rehearse a saved sample through the extracted add-in, the palette, the loopback API and PostgreSQL. The test substitutes a host for Autodesk Fusion and intercepts the browser launch. It needs no supplier prices, customer files, Autodesk account or installed CAD application.

## Repeat the exercise

Use the backend Python environment with the repository's test dependencies, Node, the frontend dependencies and Playwright Chromium already installed. The server run needs a fresh disposable PostgreSQL database at schema head and private local storage. Keep it separate from personal and production data. Run from the repository root.

```sh
set -eu
umask 077
proof=$(mktemp -d)
./integrations/fusion360/package.sh "$proof/test.zip"
./integrations/fusion360/package.sh "$proof/repeat.zip"
cmp "$proof/test.zip" "$proof/repeat.zip"
python -m pytest -q integrations/fusion360/tests
E2E_ARTIFACT_DIR="$proof/retry" node scripts/enterprise/fusion-retry-browser.mjs

# Set DATABASE_URL only for the disposable database prepared above.
(
  cd backend
  export PYTHONPATH=. DB_POOL=null RATE_LIMIT_DISABLED=1
  export SOURCE_ARTIFACT_BLOB_DIR="$proof/blobs"
  export FUSION_PALETTE_PROOF_DIR="$proof/browser"
  python -m pytest -q tests/test_fusion_exports_pg.py
)
test -s "$proof/browser/results.json"
printf '%s\n' "$proof"
```

The browser directory must start empty. Without `FUSION_PALETTE_PROOF_DIR` the server test still exercises the extracted Python add-in over real HTTP. Without PostgreSQL the server cases skip, so a green add-in suite alone cannot establish persistence. Check both the pytest result and the browser report. Compare `archive_sha256` to the digest printed by the package builder. The archive contains the same [unit check](../../backend/src/services/fusion_step.py) the service imports. Load the complete extracted `ScaleCADCheck` folder, including that module.

## What the operator should see

| Action | Required observation | Evidence |
| --- | --- | --- |
| Start the extracted add-in and preview a sample | One command and a local preview. The label, document ID, saved version, revision, build, STEP units, digest and both local destinations are visible before upload. Cancel discards the pending copy. | [Installed host fixture](../../integrations/fusion360/tests/installed_host.py) and [lifecycle cases](../../integrations/fusion360/tests/test_installed.py) |
| Choose aluminum, enter 50 and 500, then confirm | The test loses the reply after the server commits the export. **Retry same export** restores the original receipt and saved decision using the same bytes and settings. Repeating at another width leaves one receipt and creates no demand. | [HTTP and database assertions](../../backend/tests/test_fusion_exports_pg.py) and [browser driver](../../integrations/fusion360/tests/palette_handoff.mjs) |
| Inspect the estimate table | The synthetic cube has blocking findings for 6 of 21 processes. The palette withholds 8 of 16 estimates, including die casting. At a lot of 500 the first CNC 3-axis estimate is USD 18.64 each with a USD 15.38–21.90 range. These numbers describe the pinned test case and carry no supplier validation. | [Palette model](../../integrations/fusion360/view_model.py) and the two result frames in `browser/` |
| Switch documents or advance the active revision, then open | **Saved record on hold** identifies the saved source. Neither change opens a URL. Returning to the unchanged revision rechecks the site receipt and sends the exact decision URL to the browser without another export. A newer server revision invalidates an older receipt. | [Event handlers](../../integrations/fusion360/ScaleCADCheck.py) and [browser bridge](../../integrations/fusion360/tests/palette_handoff.py) |
| Close, reopen and stop | The local copy and in-memory result clear. Server records remain. Repeated launches release callbacks and a second installation leaves the first installation's controls intact. | [Installed tests](../../integrations/fusion360/tests/test_installed.py) |

The browser exercise runs at 320 and 960 pixels, including a 112-character multilingual label and empty, repeated, oversized and excessive lot lists. The test account uses a generated short-lived key. The palette receives no key. The server test independently reads the saved cost decision using the synthetic user's signed session and checks its filename, quantities and file hash. See the [commercial browser exercise](commercial-verification.md) for the full web record page.

## Rejection and scope

The baseline at `1ba9c6db` opened the wrong active design and accepted a millimetre token inside a comment on a metre export. Both [capture](../../integrations/fusion360/step_export.py) and [server ingestion](../../backend/src/services/fusion_exports.py) now require an explicit millimetre length assignment per reported unit context and a closed exchange file. Capture computes the digest and the server verifies it. The narrow STEP profile ignores quoted text and comments. Other legal STEP encodings can be refused. The unit check cannot establish dimensional accuracy or validate a geometric model.

The observed local run passed 76 add-in cases and six PostgreSQL cases. The integrated browser report contains 36 checks and 12 frames. The separate retry script adds 14 checks and six frames using a simulated bridge, including disconnect and discard. Neither browser run exercises a native Fusion process.

Before claiming support, follow the [authorized host checklist](../../integrations/fusion360/README.md). A licensed test host must independently verify installation and removal, native event delivery, real saved document and version identities, the actual STEP writer, and OS browser handoff for each target build. Distribution requires site approval and verified signing. The generated ZIP is unsigned, manually started and restricted to loopback. A receipt grants no qualification, purchasing or release authority.
