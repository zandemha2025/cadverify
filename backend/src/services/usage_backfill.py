"""Preview an org's legacy demand once per file and journal its unresolved sources."""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.models import Organization
from src.db.usages import PartUsage
from src.services.audit_service import append_audit_entry
from src.services.usage_access import lock_key
from src.services.usage_service import digest

# Read the legacy tables directly, including historical files that already have
# controlled usages. Neither a filename nor a newer revision can assign an old row.
_SOURCES = text("""
WITH history AS (
    SELECT mesh_hash, 'context' AS kind, ulid, to_jsonb(c) AS source
      FROM part_contexts c WHERE org_id = :org
    UNION ALL
    SELECT mesh_hash, 'analysis', ulid, jsonb_build_object(
        'id', id, 'ulid', ulid, 'version', analysis_version, 'filename', filename)
      FROM analyses WHERE org_id = :org
    UNION ALL
    SELECT mesh_hash, 'decision', ulid, jsonb_build_object(
        'id', id, 'ulid', ulid, 'engine_version', engine_version, 'params_hash', params_hash,
        'filename', filename, 'quantities', quantities, 'estimates', result_json->'estimates')
      FROM cost_decisions WHERE org_id = :org
)
SELECT mesh_hash, kind, source FROM history ORDER BY mesh_hash, kind, ulid
""")


async def backfill(session: AsyncSession, org_id: str, *, apply_digest: str | None = None) -> dict:
    if not await session.get(Organization, org_id):
        raise ValueError("Unknown organization")
    if apply_digest:
        await lock_key(session, "backfill", org_id)
    records: dict[str, dict] = {}
    counts = {"context": 0, "analysis": 0, "decision": 0}
    volume = 0
    priced = 0
    total = Decimal("0")
    for mesh, kind, source in await session.execute(_SOURCES, {"org": org_id}):
        counts[kind] += 1
        source_rows = records.setdefault(mesh, {"analysis": [], "decision": [], "context": []})
        source_rows[kind].append(source)
        if kind == "context" and source.get("annual_volume") is not None:
            quantity = source["annual_volume"]
            volume += quantity
            price = (source.get("buy_price") or {}).get("usd_each")
            if price is not None:
                total += Decimal(str(price)) * quantity
                priced += 1
    prior = {u.mesh_hash: u.legacy for u in await session.scalars(select(PartUsage).where(
        PartUsage.org_id == org_id, PartUsage.design_id.is_(None)))}
    fingerprint = digest({"org_id": org_id, "sources": records})
    conflicts = sum(records.get(k) != v for k, v in prior.items())
    new_keys = records.keys() - prior.keys()
    report = {"digest": fingerprint, "source_counts": counts, "hashes": len(records),
              "already_journaled": len(prior), "unresolved_to_add": len(new_keys), "conflicts": conflicts,
              "declared_flat_units": volume, "priced_contexts": priced, "declared_flat_usd": str(total),
              "created": 0}
    if apply_digest is None:
        return report
    if not apply_digest or apply_digest != fingerprint or conflicts:
        raise ValueError("Source changed or differs from the journal. Review the preview again.")
    if new_keys:
        for mesh in sorted(new_keys):
            session.add(PartUsage(org_id=org_id, mesh_hash=mesh, version=0, active=False, legacy=records[mesh]))
        report["created"] = len(new_keys)
        await append_audit_entry(session, None, "usage.legacy_backfill", "organization", org_id,
                                 report, org_id=org_id, user_email="system")
        await session.flush()
    return report
