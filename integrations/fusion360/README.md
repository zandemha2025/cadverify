# ScaleCAD Check for Fusion

**Local experiment only.** This revision workflow has no public installer or signed distribution. The v2026.11.18 ZIP predates this experiment. Use a disposable organization, a temporary read-write key and a synthetic sample. Native installation and behavior in specific versions of Fusion remain unverified.

## What the experiment does

The host bridge reads the saved [DataFile identity and version](https://help.autodesk.com/cloudhelp/ENU/Fusion-360-API/files/core_DataFile.htm) and refuses unsaved changes or an older version. It exports a temporary STEP file, checks for explicit millimetre length units and computes the file digest. The palette displays the document ID, label, version, units, digest and local destinations before sending CAD. Cancel discards the pending export. The test site retains the uploaded bytes, analysis and saved cost decision after confirmation.

Each receipt binds one organization, site, account, document and version to the bytes and declared inputs. Exact replay reuses that receipt. Different bytes or declarations under the same revision conflict, including differences introduced by the exporter itself. A newer version closes the earlier handoff. A completed analysis can remain after pricing fails. No receipt is issued without both saved records. A receipt creates no demand, purchase, release or qualification.

## Rehearse without Fusion

1. Activate the backend's Python environment. Use a disposable local PostgreSQL database at schema head with a private temporary object store. Never put a customer key or CAD file in this repository.
2. From the repository root run the commands below. The script builds an unsigned ZIP and prints its digest. The local HTTP test generates its own short-lived test credentials and opens a loopback API on a temporary port.

```sh
./integrations/fusion360/package.sh
python -m pytest -q integrations/fusion360/tests
(cd backend && PYTHONPATH=. python -m pytest -q tests/test_fusion_exports_pg.py)
```

The [archive layout](https://help.autodesk.com/view/fusion360/ENU/?guid=GUID-9701BBA7-EC0E-4016-A9C8-964AA4838954) pairs `ScaleCADCheck/ScaleCADCheck.py` with `ScaleCADCheck/ScaleCADCheck.manifest`. The default output is `dist/scalecad-fusion-test-only.zip` under this directory. An optional first argument selects another output file. The tests exercise the client, local policy, source guard, API, revision history, receipt replay and browser address. They cannot certify host support.

## Prepare an authorized host test

The API refuses Fusion requests by default. A lab administrator can set the server process variable `FUSION_TEST_SITES` to a JSON object keyed by disposable organization ID. Replace the example organization, exact version, origins and short expiry before use. Both destinations must be literal local HTTP addresses on 127.0.0.1 with explicit ports. Remote, proxied or redirected destinations are unsupported.

```json
{
  "DISPOSABLE_ORG_ID": {
    "site_id": "test-bench",
    "host_versions": ["EXACT_TEST_VERSION"],
    "api_origin": "http://127.0.0.1:8000",
    "web_origin": "http://127.0.0.1:3000",
    "expires_at": "2000-01-01T00:00:00Z"
  }
}
```

1. Bind both services to loopback. Keep cost persistence enabled. The site policy is separate from the user key. The sample expiry is deliberately in the past.
2. Supply `FUSION_TEST_API`, `FUSION_TEST_WEB` and `FUSION_TEST_KEY` to the test host process through the lab's temporary credential mechanism. Do not save keys in settings, startup files, terminal history or screenshots. Older builds wrote a settings file. This experiment does not read or migrate that file. Revoke any key used with the earlier prototype.
3. In the isolated host, load the extracted `ScaleCADCheck` folder and start the add-in manually. Open an unchanged, saved synthetic design. Select **Preview ScaleCAD test export**. Verify the site and source identity. Choose a material class and ascending lot sizes. Use **Send STEP and check** only for the expected local destination. The local sample limit is 5 MiB.
4. The client reads `GET /api/v1/fusion/policy` again before posting the file and manifest to `POST /api/v1/fusion/exports`. **Open saved record** checks `GET /api/v1/fusion/exports/{id}` before opening the browser's `/app/parts/records/{decision_id}` page. Sign in as the same test user. Confirm the record matches the saved file and selected quantities.
5. If a receipt is unconfirmed, check the digest, destination and lot sizes. **Retry same export** resends the identical file and settings from memory after checking the active revision, key and local site again. **Discard local copy** or closing the panel removes the pending export. Either leaves any record already saved on the local server.
6. Repeat the revision. Confirm one receipt and no demand. Try a changed document, older version, missing units, expired site permission and revoked key. Verify each refusal. Remove the test add-in, revoke the test key and retire the sandbox.

Record the exact OS and host build, expected and observed behavior, digest and reviewer. Before any distribution, require independent installation tests on the intended host builds, review of the [HTML event bridge](https://help.autodesk.com/cloudhelp/ENU/Fusion-360-API/files/core_Palette_incomingFromHTML.htm), approval of deployment destinations and data handling, and verified package signing. No such approval is bundled here.
