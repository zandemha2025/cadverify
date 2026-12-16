# Move one organization to controlled part uses

Run this exercise in a disposable copy. Open **Decisions → Demand and migration**. Readers see their own permitted uses. Source review requires a signed-in customer administrator with administration rights on every controlled use in that organization. Platform staff and API keys cannot make this switch.

## Compare demand before changing the policy

1. Choose the demand year. Compare the original build, repair and replacement quantities separately. An assembly contributes units per parent multiplied by annual root quantity. A flat count and a rollup cannot both supply the same demand. A second entry in the same year, program, site, occurrence, variant and stream puts the conflicting entries on hold.
2. Check the count of **priced units**. A missing price leaves the units in demand and the cost unknown. For each use, multiply annual units by the quoted amount, divide by the lot size and round to cents, with half cents rounding up. Add the rounded amounts. Two sites at $1.005 per lot of seven each spend $1.01 on seven units, or $2.02 together. Unknown period, unassigned basis, inactive uses and missing volume stay out of the totals. The report uses current declarations for the selected year. It cannot reconstruct historical orders or realized savings.
3. Download the JSON and verify usage ID, requirement version, requirement digest, design ID, revision and file digest. Counts above 9,007,199,254,740,991 travel as decimal strings. USD totals also travel as strings. When a row includes `price_lot`, use its `price_usd` and `per` fields to reproduce the amount. Otherwise use `usd_each` if available. Use integer and decimal arithmetic when importing them.

## Review the original IDs

The preview reads matching part contexts, analyses, cost decisions, declared shape signatures and actuals with a recorded match basis. An attachment digest alone cannot identify CAD. Derived summaries, billing records and logs do not establish another usage. Compare the source counts, volume, priced rows, dollars and fingerprints. The legacy comparison uses declared flat volumes. Its unresolved amounts stay outside controlled demand.

1. Select **Capture source records** and record the reason. This stores one unresolved entry per organization and file hash. Original sources and IDs remain in place. A later capture retains changed prior entries in the migration journal. A missing original requires reconciliation before another capture.
2. Find a file by original ID, filename or digest. Review each candidate against the authorized design, site, occurrence and drawing. Select the corresponding use explicitly. A name match never chooses a candidate. Explain a difference in volume or spend, even if only the cents changed. If no controlled use exists, record an unresolved review or register the use with source evidence. No review assigns a release, inherited signoff or supplier permission.
3. Confirm the journal and original fingerprints agree. Clear all pending reviews and blocked matches. Compare priced units and inspect any additions separately. **Enable controlled requirements** stops file-only requirement changes across this organization. Other organizations keep their own policy. Files already under usage control stay protected throughout.

## Recover safely

Select **Pause changes** before recovery. This stops scoped edits, calculations and releases and holds legacy context writes. Permission revocations and approval withdrawals remain possible. Files and decisions stay readable under their existing access rules.

**Restore individual controls** requires the source fingerprint and command ledger to match the checkpoint. It reopens only unresolved legacy contexts. If new work prevents restoration, select **Replay journal** to verify command references, requirement digests and decision snapshots and resume comparison. A damaged journal needs investigation. No recovery action deletes a usage, rewrites a prior decision or restores an anonymous link. Migration 0075 rejects schema downgrade once its journal contains an event.

## API and local checks

Use `/api/v1/usages`. `GET /transition` returns the current version, preview digest, source references and available candidates. `POST /transition` requires that version and digest, a command ID, action and reason. A source review also names a mesh hash and, when available, an explicit usage ID. Use `GET /portfolio?year=2031&download=true` with a year from the exercise.

Every new calculation requires the usage version. Supply `expected_decision_id` when replacing a calculation, or null for the first calculation at a new requirements version. `POST /decision-batch` accepts a command ID and 1–20 distinct lines with those preconditions and a usage ID. One stale line blocks the entire operation. Retrying the same command returns the original decision IDs with current status. Geometry reuse stays within the account and organization. The engine prices each use separately.

Follow the [disposable stack setup](../../.cursor/skills/verify-scalecad/SKILL.md) with migrations at head, a private storage directory and synthetic accounts.

```sh
(cd backend && PYTHONPATH=. "$PYTHON" -m pytest -q tests/test_usages_pg.py \
  tests/test_usage_transition_pg.py tests/test_supplier_access_lifecycle_pg.py \
  tests/test_part_geometry_cache.py tests/test_tenant_controls_pg.py)
E2E_ARTIFACT_DIR="$(mktemp -d)" node scripts/enterprise/transition-browser.mjs
E2E_ARTIFACT_DIR="$(mktemp -d)" node scripts/enterprise/scoped-browser.mjs
```

The [two-site packet test](../../backend/tests/test_supplier_access_lifecycle_pg.py) inspects ZIP contents and access after one site's requirements change. Its prices and identities are synthetic. The [migration tests](../../backend/tests/test_usage_transition_pg.py) exercise stale clients, replay, exact quantities, unresolved sources and rollback. No customer migration, scale benchmark, production recovery or external mapping approval follows from these checks.
