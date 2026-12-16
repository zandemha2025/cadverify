"""Tenant opt-in to named-only supplier release by declared program."""
from __future__ import annotations

import unicodedata

from fastapi import HTTPException
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.models import Analysis, CostDecision, PartContext, PartSignature, RfqPackage
from src.services.usage_access import now, principal


def canonical(value: str | None) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def programs(labels: list[str]) -> set[str]:
    rules = {canonical(label) for label in labels}
    if len(rules) != len(labels) or "" in rules or any(
            unicodedata.category(c).startswith("C") for word in rules for c in word):
        raise HTTPException(422, "Use one distinct, visible program name per line.")
    return rules


async def rules_for(session: AsyncSession, org: str, *, changing: bool = False) -> set[str]:
    from src.services.tenant_controls import policy_for

    # Join the writer's 'controls' lock even before the first policy row exists.
    # A caller may hold a share row. Do not wait here while the writer retires links.
    if not org:
        raise HTTPException(409, "Sharing needs a verified organization.")
    query = ("SELECT pg_try_advisory_xact_lock(hashtextextended(:key,0))" if changing else
             "SELECT pg_try_advisory_xact_lock_shared(hashtextextended(:key,0))")
    if await session.scalar(text(query), {"key": "controls\x1f" + org}) is False:
        raise HTTPException(409, "Release policy is changing. Try again.")
    policy = await policy_for(session, org)
    return programs(policy.profile.get("named_only_programs", [])) if policy else set()


async def public_programs(session: AsyncSession, org: str, hashes: set[str], rules: set[str]) -> dict[str, str]:
    """Only the declared part context can establish program identity. A contradiction holds it."""
    if not hashes:
        return {}
    context, signature = PartContext.__table__.c, PartSignature.__table__.c
    query = (select(context.mesh_hash, context.program, signature.program)
             .select_from(PartContext.__table__)
             .outerjoin(PartSignature.__table__, (signature.org_id == org) & (signature.mesh_hash == context.mesh_hash))
             .where(context.org_id == org, context.mesh_hash.in_(hashes)))
    return {mesh: label for mesh, program, other in await session.execute(query)
            if (label := canonical(program)) and label not in rules and (not other or label == canonical(other))}


def matches_frozen_programs(items: list[dict], labels: dict[str, str]) -> bool:
    """A historical package cannot inherit a different classification from a later edit."""
    if not items:
        return False
    for item in items:
        if not isinstance(item, dict):
            return False
        decision, context = item.get("decision"), item.get("part_context")
        if not isinstance(decision, dict) or not isinstance(context, dict):
            return False
        label = canonical(context.get("program"))
        key = decision.get("id")
        if not label or not isinstance(key, str) or labels.get(key) != label:
            return False
        declared = item.get("declared_part")
        if declared:
            part = declared.get("part") if isinstance(declared, dict) else None
            if not isinstance(part, dict) or (part.get("program") and canonical(part["program"]) != label):
                return False
    return True


async def retire_links(session: AsyncSession, org: str, rules: set[str]) -> dict[str, int]:
    """Retire affected short IDs in the same transaction. Relaxing a rule cannot reopen a link."""
    counts: dict[str, int] = {}
    for model in (Analysis, CostDecision, RfqPackage):
        table = model.__table__
        c = table.c
        counts[model.__tablename__] = 0
        last = 0
        while True:
            payload = c.items_json if model is RfqPackage else c.mesh_hash
            rows = (await session.execute(select(c.id, payload).where(
                c.org_id == org, c.id > last, c.is_public.is_(True)).order_by(c.id).limit(100))).all()
            if not rows:
                break
            last = rows[-1][0]
            if model is RfqPackage:
                keys = {meta["id"] for _, items in rows for item in items if isinstance(item, dict)
                        and isinstance(meta := item.get("decision"), dict) and isinstance(meta.get("id"), str)}
                d = CostDecision.__table__.c
                refs = dict((await session.execute(select(d.ulid, d.mesh_hash).where(
                    d.org_id == org, d.ulid.in_(keys)))).tuples().all())
                allowed = await public_programs(session, org, set(refs.values()), rules)
                labels = {key: allowed[mesh] for key, mesh in refs.items() if mesh in allowed}
                ids = [key for key, items in rows if not matches_frozen_programs(items, labels)]
            else:
                allowed = await public_programs(session, org, {mesh for _, mesh in rows}, rules)
                ids = [key for key, mesh in rows if mesh not in allowed]
            if ids:
                await session.execute(update(table).where(c.org_id == org, c.id.in_(ids), c.is_public.is_(True))
                                      .values(is_public=False, share_revoked_at=now()))
                counts[model.__tablename__] += len(ids)
            if len(rows) < 100:
                break
    return counts


async def authorize_reclassification(session: AsyncSession, org: str, user: int | None) -> set[str]:
    from src.services.tenant_controls import policy_for

    rules = await rules_for(session, org, changing=True)
    if rules:
        policy = await policy_for(session, org)
        if not user or not policy or policy.profile.get("legal_owner_id") != user:
            raise HTTPException(403, "Only the policy owner may reclassify a part while program rules apply.")
        member, role, writable = await principal(session, org, user, lock=True)
        if member.org_role != "admin" or not writable or role == "superadmin":
            raise HTTPException(403, "An active customer policy owner is required.")
    return rules
