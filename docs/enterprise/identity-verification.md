# Verify directory access changes

## Set up a key before enforcing the new rules

The [directory endpoint](../../backend/src/api/scim.py) accepts an expiring, explicitly scoped API key owned by a current administrator of the shared organization selected by `SSO_ORG_ID`. A read-only key can inspect directory records. Provisioning needs **Read and write**. These keys also carry ordinary API permissions for their owner. There is no SCIM-only scope.

1. Inventory directory clients, key owners, scopes and renewal dates. Identify keys with no expiry or no recorded scope before rollout. These will receive 403 on directory requests, as will a dashboard session alone. An expired or revoked key receives 401.
2. In the correct organization, open **Single sign-on → SCIM base URL → API and keys**. Name the client, select **Read and write** and choose an expiry. If the organization limits keys to seven days, the only choice is seven days. Save the one-time value in the approved credential store. Keep it out of logs and screenshots.
3. For a migration, create the replacement first. Have the directory owner switch the client, verify the intended operations in the approved test directory and retire the old key. An unbounded key rotated without a tenant limit stays unbounded. Create an expiring key instead.
4. For routine renewal, **Rotate** immediately retires the original. Coordinate the change with the client owner. The replacement has the previous duration or the current organizational limit, whichever is shorter. If the limit changes while the form is open, check the refreshed choice before retrying.

## Handle departures and emergency access

Suspend the directory identity first. A delayed group update, a sign-in group mapping or a pending invitation cannot restore its membership. Explicitly reactivate it before assigning fresh access. Old keys stay revoked. For a person in multiple organizations, check access to each organization separately.

Before requiring OIDC MFA, select a separate local recovery administrator with a password and an enrolled authenticator. The owner must enable the policy from a session with the expected signed MFA claim. Test the provider's actual policy separately. In a recovery exercise, the designated administrator signs in locally with a fresh authenticator code and confirms **Restore standard sign-in** for that organization within 15 minutes. The recovery form accepts neither a backup code session nor the previous confirmation after restoration. Review the emergency change before restoring the strict policy.

Changing a user’s global platform role ends their existing dashboard sessions in every organization. The administrator sees this consequence before confirming. The next request with an old session requires sign-in. Repeating the same role leaves the session version unchanged. The [two-organization check](../../backend/tests/test_admin_org_rbac.py) compares both users’ versions after the change and a retry. Organization membership changes and API keys follow separate rules.

**Sign out other browsers** invalidates the old sessions and replaces the current one. A verified OIDC sign-in keeps its original timestamp and proof. A local session loses its recovery proof, so the administrator must verify again for recovery. If another action has already revoked this session, sign in again.

## Run a disposable local check

From the repository root, use a non-root account with the backend test environment, PostgreSQL 16 tools on PATH, Node, locked frontend dependencies and Playwright Chromium installed. The [runner](../../scripts/e2e/scim-local.py) starts PostgreSQL on a private Unix socket and serves the local fixture on loopback. It creates fresh identities and short-lived test keys. No customer configuration or credentials are needed.

```sh
proof=$(mktemp -d /tmp/sc-identity.XXXXXXXX)
backend/.venv/bin/python scripts/e2e/scim-local.py "$proof" --service-tests
```

Check the exit status and `result.json`. The [directory simulator](../../scripts/e2e/scim-idp-lifecycle.mjs) records five operations each for two simulated clients in `scim-idp-lifecycle-local.json`. The [two Chromium sessions](../../scripts/e2e/scim-local-browser.mjs) record request results and elapsed time in `sessions.json`. The [service cases](../../backend/tests/test_identity_lifecycle_pg.py) write `services.log`. Omit `--service-tests` when those same tests already ran on a private PostgreSQL database.

With Redis and the full workspace prerequisites installed, run the separate [account journey](../../scripts/enterprise/key-browser.mjs) against the tracked commit.

```sh
ui=$(mktemp -d /tmp/sc-identity-ui.XXXXXXXX)
revision=$(git rev-parse HEAD)
backend/.venv/bin/python scripts/enterprise/workspace_lab.py "$ui" --only key
backend/.venv/bin/python scripts/enterprise/workspace_lab.py "$ui" --only key --verify --expect "$revision"
```

Inspect `key/stale-320.png` and `key/renewed-320.png`. The driver hides the one-time value and key prefixes. An older seven-day choice failed after the limit changed to one day. Retrying used the new limit. Renewing the original left the other key active. Restoring the old fixed choices in a test copy failed the seven-day check.

## Interpret the results

The local run at `b877758a` passed 22 service tests on PostgreSQL 16.13. The simulator left both fictional employees inactive. A separate employee had these results in Chromium 149 and the API.

| Request | Existing desktop | Existing narrow browser | Original key |
| --- | --- | --- | --- |
| Before suspension | 200 | 200 | 200 |
| First after confirmation | 401 | 401 | 401 |
| After repeated suspension | 401 | 401 | 401 |
| After reactivation | 401 | 401 | 401 |

A fresh session after reactivation returned 200. The three initial refusals completed 57.2 ms after the suspension request and 14.5 ms after confirmation.

In the separate two-organization service case the signed sessions stayed valid in the other organization. The removed organization's file returned 404 to both sessions and 401 to the key and a waiting export task. No file bytes were returned. The four refusals completed 64.4 ms after the request and 30.1 ms after confirmation. The original sessions and the other organization's key still read the permitted file.

These are individual local observations. The waiting task requested an export after confirmation. This does not test a production scheduler or a transfer already in progress. The [S03 customer gate](trust.md#s03-enforce-identity-changes-across-sessions-and-keys) still requires approved directory tests, a named recovery owner, real group mappings, upstream sync delay and provider MFA evidence. Check other integration credentials independently.
