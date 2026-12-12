# Reopen a dimensional exception

**U03 · Local verification.** In **Decisions → Work queue**, choose a mapped use and open **Engineering**. A reviewer needs read access to that use. A writer can enter a drawing axis, limit, absolute uncertainty and the reference for both numbers. Leave the fields blank when the source does not supply them.

A check compares the span of each connected closed shell with one declared limit in file orientation. A body number identifies a position in that file. To compare revisions, match the geometry before comparing dimensions. Only accessible records with the same part number, source, configuration, site, program, variant and occurrence appear in the selector. Each revision keeps its own rule.

Select **Isolate body** to inspect one shell. **Show finding** turns the highlighted face toward the camera. The viewer samples up to 256 faces at each measured end. A face can touch the end at one vertex. **Show all bodies** restores the assembly.

Under **Reviewer and duty conditions**, an administrator can assign an independent person with active read and engineering grants. This updates the queue and records a requirements version. Assignment grants no extra access. A writer can change the service medium for this use. Both actions supersede the current measurement and require a fresh decision and review. A different duty identity needs its own mapped use. Select **Recheck dimensions** and open **Measurement history** to compare the new result with the original inputs.

## Read the limits

- The parser supplies millimetres for STEP. STL and OBJ use the mapped unit. One inch equals 25.4 mm. The saved bounds use nine decimal places in mm to make the arithmetic reproducible. Those digits do not describe physical accuracy.
- Subtract the minimum coordinate from the maximum on the chosen axis. A body exceeds the limit when its span minus declared uncertainty is greater than the limit. A span plus uncertainty strictly below the limit is marked below and unreviewed. Overlap or equality means uncertain.
- One exceeding body determines the exception. Otherwise any uncertain body keeps the whole result uncertain. An open shell, unreliable split or unsupported representation has a reason and no dimensional verdict. The check accepts up to 48 closed bodies and the smaller of 250,000 faces and the configured analysis face limit. It never reduces face count to make a larger model appear inspectable.
- Connected shells can differ from design components. Tessellation error, material behavior, process capability, clearances and assembly fit require separate evidence. These observations cannot authorize release or change a supplier's permissions.

## Repeat the calculation

Choose **Save calculation JSON**. Copy the calculation SHA-256 from the original record separately. With Python 3, run the command from the repository root.

```sh
python3 backend/src/services/engineering_geometry.py calculation.json --sha256 "$RECORDED_SHA256"
```

The command verifies the digest and repeats the bounds arithmetic offline. It returns a nonzero status for mismatched, unsupported or malformed calculations. It cannot certify the original geometry or the reference. To reproduce the geometry, reopen the current source with active access. The server recomputes the shells and checks coordinates and face identities before returning an isolated mesh. Historical measurements keep the frozen numbers when a new check or requirement supersedes them.

## Rehearse on synthetic files

Use a migrated disposable PostgreSQL database and private object storage. Run `python -m pytest tests/test_engineering_checks_pg.py tests/test_usage_preview_pg.py tests/test_usages_pg.py` from `backend`. The tests cover concurrent writes, mid-render revocation, a mid-check duty change, anonymous requests, tenant isolation and both sides of the uncertainty boundary.

For the signed browser journey use an isolated V4 build, API, worker and database. Set loopback `APP_URL`, `API_URL` and `DATABASE_URL`, point `PYTHON` at the backend interpreter and set `E2E_ARTIFACT_DIR` to an empty private directory. Run `node scripts/enterprise/engineering-browser.mjs` from the repository root. The run creates disposable accounts, a metric revision, a two-body inch revision and an open shell. It checks the GLB, marker, arithmetic, downloaded file, assignment, invalidation and historical view. Review the saved frames and remove the lab after use.
