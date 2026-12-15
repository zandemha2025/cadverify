"""Preview an org's legacy demand once per file and journal its unresolved sources."""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.models import Organization
from src.db.usages import PartUsage
from src.services.audit_service import append_audit_entry
from src.services.measurements import annual_spend
from src.services.usage_access import lock_key
from src.services.usage_portfolio import exact_units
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
    UNION ALL
    SELECT mesh_hash, 'signature', id::text, jsonb_build_object(
        'id', id, 'part_number', declared_part_id, 'declared_name', declared_name, 'program', program, 'source', source)
      FROM part_signatures WHERE org_id = :org
    UNION ALL
    SELECT evidence_sha256, 'actual', ulid, jsonb_build_object(
        'id', id, 'ulid', ulid, 'part_id', part_id, 'part_number', part_number,
        'match_basis', match_basis, 'source_type', source_type, 'currency', currency)
      FROM ground_truth_records
     WHERE org_id = :org AND match_basis IS NOT NULL AND evidence_sha256 IS NOT NULL
)
SELECT mesh_hash, kind, source FROM history ORDER BY mesh_hash, kind, ulid
""")


async def sources(session: AsyncSession, org_id: str) -> tuple[dict, dict]:
    records: dict[str, dict] = {}
    for mesh, kind, source in await session.execute(_SOURCES, {"org": org_id}):
        rows = records.setdefault(mesh, {"analysis": [], "decision": [], "context": []})
        rows.setdefault(kind, []).append(source)
    prior = {u.mesh_hash: u.legacy for u in await session.scalars(select(PartUsage).where(
        PartUsage.org_id == org_id, PartUsage.design_id.is_(None)))}
    return records, prior


def reconcile(org_id: str, records: dict) -> dict:
    counts = {key: sum(len(row.get(key, [])) for row in records.values())
              for key in ("context", "analysis", "decision", "signature", "actual")}
    counts = {key: count for key, count in counts.items() if count or key in ("context", "analysis", "decision")}
    volume = priced = 0
    total = Decimal("0")
    for row in records.values():
        for source in row["context"]:
            quantity = source.get("annual_volume")
            if quantity is None:
                continue
            volume += quantity
            cost = annual_spend(source.get("buy_price"), quantity)
            if cost is not None:
                total += cost
                priced += 1
    return {"digest": digest({"org_id": org_id, "sources": records}), "source_counts": counts,
            "hashes": len(records), "declared_flat_units": exact_units(volume), "priced_contexts": priced,
            "declared_flat_usd": format(total, ".2f")}


async def backfill(session: AsyncSession, org_id: str, *, apply_digest: str | None = None) -> dict:
    if not await session.get(Organization, org_id):
        raise ValueError("Unknown organization")
    if apply_digest:
        await lock_key(session, "backfill", org_id)
    records, prior = await sources(session, org_id)
    totals = reconcile(org_id, records)
    fingerprint = totals["digest"]
    conflicts = sum(records.get(k) != v for k, v in prior.items())
    new_keys = records.keys() - prior.keys()
    report = {**totals, "already_journaled": len(prior), "unresolved_to_add": len(new_keys),
              "conflicts": conflicts, "created": 0}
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
