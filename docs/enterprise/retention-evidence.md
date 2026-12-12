# What a deletion receipt proves

A receipt records which access or catalog records changed and what the file worker has done. Keep the deletion ID. A closed account cannot sign back in to read it. A signed-in administrator who closes an organization can check the receipt again. Other members lose their sessions.

## Read the file status

Use `files.state` from the [receipt endpoint](../../backend/src/api/data_control.py). The older top-level `status` can say `done` while a final check is still due. The interface leaves final cleanup unconfirmed when an older response omits the file state.

| File state | What to do |
| --- | --- |
| `removing` | Check the same receipt. Each step can cover many files. |
| `paused_hold` | The legal owner must review the hold. Protected files remain in storage. A hold does not restore records or files already removed. |
| `paused_policy` | Ask the administrator to review the incident, deployment policy or controlled records that prevent cleanup. |
| `retrying` | Keep the ID. An operation failed. The worker will retry. |
| `failed` | Contact support with the ID. The initial cleanup exhausted its attempt budget. |
| `pending_sweep` | The first pass finished. A final check for late writes remains due. |
| `complete` | Scheduled work finished in the configured active stores. Backups, earlier versions, third-party copies and files still owned by someone else can remain. |

The [worker](../../backend/src/services/data_deletion_service.py) saves progress after each step. It checks each affected organization and the original, deleted copies and retained lineage before changing them. A new hold stops future steps and preserves the retry budget. A paused receipt also protects cached reports and shared meshes during another organization's cleanup. A second immediate worker cannot claim the same active lease.

Organization deletion schedules a second pass over source and design prefixes after 15 minutes. Account closure does this for organizations it closes. A provider error leaves that pass due. `completed_at` stays empty until the pass succeeds. A failed status refresh keeps the last known answer visible. Choose **Check status** to read the existing receipt again.

Preview and execution check known blockers before requesting a subscription cancellation. The final database transaction checks again. If a hold arrives during cancellation, deletion stops and the response reports that the subscription was already cancelled. The service cannot reverse a completed billing action.

## Repeat the local check

Run from the repository root with the [verification prerequisites](../../.cursor/skills/verify-scalecad/SKILL.md). The harness creates private loopback services, test accounts and synthetic files. It builds the checked-in revision.

```sh
proof=$(mktemp -d /tmp/retention-proof.XXXXXXXX)
python=${PYTHON:-"$PWD/backend/.venv/bin/python"}
PYTHON="$python" scripts/enterprise/verify.sh "$proof/api" api
"$python" scripts/enterprise/workspace_lab.py "$proof/browser" --only retention
"$python" scripts/enterprise/workspace_lab.py "$proof/browser" --only retention --verify --expect HEAD
```

- The [PostgreSQL checks](../../backend/tests/test_retention_deletion_pg.py) compare actual source, report, mesh and lineage bytes before and after holds. They cover two organizations, a restored account receipt, simulated billing callbacks, provider interruption, retry exhaustion and delayed writes.
- The [signed browser journey](../../scripts/enterprise/retention-browser.mjs) uses the actual upload and deletion endpoints. A [local fixture](../../scripts/enterprise/retention_fixture.py) interrupts a synthetic mesh operation so an older tab can reopen the same receipt. It verifies the exact SHA-256 across a hold and removal after release. A deliberately dropped response tests recovery. A separate compatibility check removes the new fields from a real response to test the older display.
- The [vault tests](../../backend/tests/test_tenant_controls_pg.py) check creation-based expiry and owner-authorized holds for encrypted records. Those controls do not automatically expire ordinary CAD uploads.

## What's still outside this proof

The [offline recovery drill](trust-verification.md) checks replay before reconnection. A customer exit still needs an authorized export, matching counts and hashes after buyer import, termination of external credentials, confirmed provider and backup aging, and review of any retained exceptions. An application receipt alone cannot certify those outcomes.
