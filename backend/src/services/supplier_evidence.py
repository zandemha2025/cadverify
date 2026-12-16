"""Tenant-owned receipt staging, current authorization, and review history."""
from __future__ import annotations

from collections import Counter
from decimal import Decimal

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select

from src.auth.rbac import OrgAuthContext
from src.costing.route_scope import complete
from src.db.supplier_evidence import CostEvidence, EvidenceImport, EvidenceReview, SupplierReply
from src.services import usage_access as access
from src.services.supplier_bids import check_receipt
from src.services.supplier_inbox import current_invitation, digest
from src.services.supplier_receipts import Breakdown, Receipt, Review
from src.services.usage_access import now
from src.services.usage_reviews import decision_detail


def number(value):
    return format(value, "f")


async def actor(session, org, uid):
    member, role, writable = await access.principal(session, org, uid)
    if not writable or role == "superadmin":
        raise access.missing()
    return OrgAuthContext(user_id=uid, role=role, org_id=org, org_role=member.org_role,
                          key_prefix="session", api_key_id=0, is_superadmin=False)


async def _scope(session, ctx, r: Receipt, *, lock=False):
    r.check_observation()
    if not r.quoted_at <= now().date() <= r.valid_until:
        raise ValueError("The source date or permission is outside its effective period.")
    item = await access.require_usage(session, ctx, r.usage_id, "write", r.usage_version, lock=lock)
    decision = await decision_detail(session, item, r.decision_id, lock=lock)
    if not decision["release_ready"] or decision["snapshot_hash"] != r.snapshot_hash:
        raise ValueError("The approved decision is unavailable or superseded.")
    req = item["requirements"]
    inputs = decision["snapshot"]["inputs"]
    if (r.cad_sha256 != item["mesh_hash"] or r.site != item["site"] or r.revision != item["design"]["revision"]
            or r.material_class != inputs.get("material") or r.quantity != inputs.get("quantity")
            or r.process != inputs.get("process") or (req.get("grade") and r.material != req["grade"])):
        raise ValueError("The revision, material, site, process or lot does not match.")
    specs = req.get("part_specs") or {}
    for key, value in (("finishes", r.finish), ("inspection", r.inspection)):
        if specs.get(key) and ", ".join(specs[key]) != value:
            raise ValueError("The approved finish or inspection differs from this receipt.")
    if r.weldment:
        approved = req.get("fabrication")
        if not approved or any(getattr(r.weldment, k, None) != v for k, v in approved.items() if k != "breakdown"):
            raise ValueError("A matching approved fabrication breakdown is required.")
    if r.offer_id:
        offer = await session.scalar(select(SupplierReply).filter_by(id=r.offer_id, org_id=ctx.org_id))
        if not offer or offer.version is None:
            raise ValueError("No current matching offer.")
        invitation = await current_invitation(session, offer)
        if (invitation.usage_id != r.usage_id or invitation.manifest.get("decision_id") != r.decision_id
                or invitation.manifest.get("supplier_group") != r.supplier_group
                or invitation.manifest.get("snapshot_hash") != r.snapshot_hash
                or Decimal(offer.body["amount"]) != Decimal(r.amount) or offer.body["currency"] != r.currency
                or offer.body["lead_days"] != r.lead_days or r.quoted_at != offer.created_at.date()
                or offer.body.get("terms") != r.terms or offer.body.get("lead_basis") != r.lead_basis):
            raise ValueError("The amount, terms or latest offer no longer matches.")
        check_receipt(invitation.manifest, offer.body, r)
    if r.corrects:
        original = await session.scalar(select(CostEvidence).filter_by(
            org_id=ctx.org_id, usage_id=r.usage_id, id=r.corrects))
        if not original or original.status not in ("withdrawn", "disputed", "rejected", "needs_evidence"):
            raise ValueError("Quarantine the previous receipt before linking its correction.")
    review_ids = [event["id"] for event in decision["reviews"]]
    routes = decision["snapshot"]["result"]["estimates"]
    route, = [e for e in routes if e["process"] == r.process and e["quantity"] == r.quantity]
    if (not complete(route) or route.get("environment_excluded") or route.get("spec_excluded")
            or not route.get("unit_cost_usd")):
        raise ValueError("The estimate is incomplete.")
    write = (await access.permitted(session, ctx, usage_id=r.usage_id))[r.usage_id]["write"]
    return {"review_ids": review_ids, "author_grant": write.id, "engine": decision["snapshot"]["engine_version"],
            "requirements_hash": item["requirements_hash"], "route": route}


async def _review_stamp(session, ctx, row, decision):
    grants = (await access.permitted(session, ctx, usage_id=row.usage_id)).get(row.usage_id, {})
    if "purchasing" not in grants:
        raise HTTPException(403, "An active purchasing reviewer is required.")
    return digest([row.fingerprint, ctx.user_id, grants["purchasing"].id, decision])


async def exclusions(session, row, *, purpose=None):
    r = Receipt.model_validate(row.payload["receipt"])
    reasons = []
    if row.status != "accepted":
        reasons.append(row.status)
    if r.kind == "test":
        reasons.append("test_only")
    if purpose and purpose not in r.purposes:
        reasons.append("permission_missing")
    if now().date() > r.valid_until:
        reasons.append("expired")
    if row.fingerprint != digest(row.payload):
        reasons.append("fingerprint_changed")
    try:
        owner = await actor(session, row.org_id, row.actor_id)
        if await _scope(session, owner, r) != row.payload["binding"]:
            reasons.append("scope_changed")
        if row.status == "accepted":
            last = await session.scalar(select(EvidenceReview).where(EvidenceReview.evidence_id == row.id)
                                        .order_by(EvidenceReview.created_at.desc(), EvidenceReview.id.desc()).limit(1))
            if not last or last.decision != "accepted" or last.actor_id == row.actor_id:
                reasons.append("independent_review_missing")
            else:
                reviewer = await actor(session, row.org_id, last.actor_id)
                if await _review_stamp(session, reviewer, row, last.decision) != last.fingerprint:
                    reasons.append("reviewer_changed")
    except (HTTPException, ValueError):
        reasons.append("authorization_or_scope_changed")
    return reasons


def price_snapshot(row):
    r = Receipt.model_validate(row.payload["receipt"])
    return {"id": row.id, "usage_id": row.usage_id, "usage_version": row.usage_version,
            "source": r.kind, "valid_until": r.valid_until.isoformat(), "quantity": r.quantity,
            "quantity_accepted": r.quantity_accepted, "unit": "each", "price": number(r.price()),
            "currency": "USD", "process": r.process, "site": r.site, "revision": r.revision,
            "scope_sha256": row.fingerprint}


async def query_planning_evidence(session, org_id, usage_id, usage_version):
    """Caller authorizes the requested usage. Apply receipt, permission and governance checks again."""
    rows = await session.scalars(select(CostEvidence).filter_by(
        org_id=org_id, usage_id=usage_id, usage_version=usage_version, status="accepted").order_by(CostEvidence.id))
    return [price_snapshot(row) for row in rows if not await exclusions(session, row, purpose="planning")]


async def record_view(session, row):
    reasons = await exclusions(session, row)
    r = row.payload["receipt"]
    receipt = Receipt.model_validate(r)
    total = receipt.all_in()
    return {**r, "id": row.id, "status": row.status, "eligible": not reasons, "exclusions": reasons,
            "fingerprint": row.fingerprint, "price": number(receipt.price()),
            "all_in_usd": number(total) if total is not None else None,
            "review_history": [{"decision": e.decision, "actor": e.actor_id, "reason": e.reason, "at": e.created_at}
                               for e in await session.scalars(select(EvidenceReview).filter_by(evidence_id=row.id)
                                                              .order_by(EvidenceReview.created_at, EvidenceReview.id))]}


async def scoped_rows(session, ctx, *, grants=None):
    if grants is None:
        grants = await access.permitted(session, ctx)
    return list(await session.scalars(select(CostEvidence).where(
        CostEvidence.org_id == ctx.org_id, CostEvidence.usage_id.in_(grants.keys())).order_by(CostEvidence.id.desc())))


async def register(session, ctx):
    grants = await access.permitted(session, ctx)
    records = []
    for row in await scoped_rows(session, ctx, grants=grants):
        own = row.actor_id == ctx.user_id
        rights = grants[row.usage_id]
        records.append({**await record_view(session, row), "own_receipt": own,
                        "may_review": not own and "purchasing" in rights, "may_write": "write" in rights})
    return {"records": records, "counts": Counter(r["status"] for r in records)}


async def review(session, ctx, evidence_id, body: Review):
    row = await session.scalar(select(CostEvidence).filter_by(org_id=ctx.org_id, id=evidence_id).with_for_update())
    if not row:
        raise access.missing()
    await access.require_usage(session, ctx, row.usage_id, "read", lock=True)
    if body.decision in ("withdrawn", "disputed") and ctx.user_id == row.actor_id:
        stamp = digest([row.fingerprint, ctx.user_id, body.decision])
    else:
        stamp = await _review_stamp(session, ctx, row, body.decision)
    if row.status in ("withdrawn", "rejected") and row.status != body.decision:
        raise HTTPException(409, "A closed receipt requires a new corrected line.")
    if body.decision == "accepted":
        if row.actor_id == ctx.user_id:
            raise HTTPException(403, "Choose a reviewer independent of the uploader.")
        reasons = [r for r in await exclusions(session, row) if r != row.status]
        if reasons or row.status == "disputed":
            raise HTTPException(409, "Resolve the exclusion with a new controlled receipt.")
    if row.status != body.decision:
        row.status = body.decision
        session.add(EvidenceReview(org_id=ctx.org_id, actor_id=ctx.user_id, evidence_id=evidence_id,
                                   decision=body.decision, reason=body.reason, fingerprint=stamp))
        await session.flush()
    return await record_view(session, row)


def _summary(batch, rows):
    counts = Counter(row["status"] for row in rows)
    counts.setdefault("imported", 0)
    return {"id": batch.id, "rows": [{k: v for k, v in r.items() if k != "payload"} for r in rows],
            "counts": dict(counts), "submitted": len(rows), "file_sha256": batch.file_sha256,
            "mapping_sha256": batch.mapping_sha256}


async def _existing(session, ctx, payload):
    r = payload["receipt"]
    existing = await session.scalar(select(CostEvidence).filter_by(org_id=ctx.org_id, reference=r["reference"]))
    if existing:
        return "duplicate" if existing.payload["receipt"] == r else "conflict"
    if r.get("offer_id") and await session.scalar(select(CostEvidence.id).where(
        CostEvidence.org_id == ctx.org_id, CostEvidence.payload["receipt"]["offer_id"].astext == r["offer_id"],
        CostEvidence.status.not_in(("withdrawn", "rejected", "disputed", "needs_evidence")),
    ).limit(1)):
        return "conflict"
    return "ready"


async def _recheck(session, ctx, batch):
    for usage in sorted({r["payload"]["receipt"]["usage_id"] for r in batch.rows if "payload" in r}):
        await access.require_usage(session, ctx, usage, "write")


async def preview(session, ctx, rows, *, raw=None):
    try:
        content = digest(raw if raw is not None else rows)
    except (ValueError, OverflowError, RecursionError):
        raise HTTPException(422, "Check amounts and file structure.") from None
    mapping = digest(["receipt-v1", "csv" if raw else "json", list(Receipt.model_fields)])
    await access.lock_key(session, "supplier-import", ctx.org_id, str(ctx.user_id), content)
    existing = await session.scalar(select(EvidenceImport).filter_by(
        actor_id=ctx.user_id, org_id=ctx.org_id, file_sha256=content, mapping_sha256=mapping))
    if existing:
        await _recheck(session, ctx, existing)
        return _summary(existing, existing.rows)
    staged = []
    seen = {}
    for line, data in enumerate(rows, 1):
        item = {"line": line, "status": "rejected", "errors": [], "reference": None}
        try:
            r = Receipt.model_validate(data)
            item["reference"] = r.reference
            binding = await _scope(session, ctx, r)
            payload = {"receipt": r.model_dump(mode="json"), "binding": binding}
            status = await _existing(session, ctx, payload)
            if r.reference in seen:
                status = "duplicate" if seen[r.reference] == payload else "conflict"
            if status == "ready":
                seen[r.reference] = payload
                item["payload"] = payload
            if status == "conflict":
                item["errors"] = ["The reference was already used. Create a corrected line."]
            item["status"] = status
        except ValidationError as exc:
            item["errors"] = ["Unexpected column." if e["type"] == "extra_forbidden"
                              else f"{'.'.join(map(str, e['loc'])) or 'row'}: {e['msg']}"
                              for e in exc.errors(include_input=False, include_context=False)[:10]]
        except HTTPException:
            item["errors"] = ["Check the usage version, authority and approved decision."]
        except ValueError as exc:
            item["errors"] = [str(exc)]
        staged.append(item)
    batch = EvidenceImport(actor_id=ctx.user_id, org_id=ctx.org_id, file_sha256=content,
                           mapping_sha256=mapping, rows=staged)
    session.add(batch)
    await session.flush()
    return _summary(batch, staged)


async def commit(session, ctx, batch_id):
    batch = await session.scalar(select(EvidenceImport).filter_by(
        actor_id=ctx.user_id, org_id=ctx.org_id, id=batch_id).with_for_update())
    if not batch:
        raise access.missing()
    await _recheck(session, ctx, batch)
    if batch.receipt is not None:
        return batch.receipt
    await access.lock_key(session, "supplier-commit", ctx.org_id)
    results = []
    for item in batch.rows:
        result = item.copy()
        results.append(result)
        if item["status"] != "ready":
            continue
        payload = item["payload"]
        r = Receipt.model_validate(payload["receipt"])
        try:
            if payload["binding"] != await _scope(session, ctx, r, lock=True):
                raise ValueError("Approved scope has changed")
        except (HTTPException, ValueError):
            result.update(status="rejected", errors=["Approval, permission or source scope changed since preview."])
            continue
        status = await _existing(session, ctx, payload)
        if status != "ready":
            result.update(status=status, errors=["Check the changed reference."] if status == "conflict" else [])
            continue
        row = CostEvidence(org_id=ctx.org_id, actor_id=ctx.user_id, usage_id=r.usage_id,
                           usage_version=r.usage_version, reference=r.reference, payload=payload,
                           import_id=batch.id, fingerprint=digest(payload))
        session.add(row)
        await session.flush()
        result.update(status="imported", evidence_id=row.id)
    batch.receipt = _summary(batch, results)
    await session.flush()
    return batch.receipt


async def fabrication_estimate(session, ctx, item, inputs, data, suffix):
    """Check the assembly geometry and reconcile the buyer's declared USD per frame."""
    import asyncio

    from src.analysis import part_types
    from src.api.routes import _parse_mesh_async
    from src.services.body_check_service import resolve_bodies

    requirements = item["requirements"]
    scope = requirements.get("fabrication") or {}
    if (not scope.get("shop_process") or not scope.get("inspection") or not requirements.get("grade")
            or not scope.get("breakdown") or scope.get("assembly_sha256") != digest(data)
            or scope.get("lot") != inputs["quantity"] or inputs["material"] != "steel"
            or inputs["units"] != "mm" or scope.get("breakdown_sha256") != digest(scope["breakdown"])):
        raise HTTPException(422, "Confirm the metric steel assembly, grade, lot and complete fabrication worksheet.")
    try:
        worksheet = Breakdown.model_validate(scope["breakdown"])
        total = worksheet.total()
    except ValueError:
        raise HTTPException(422, "Complete the declared fabrication costs and inspection.") from None
    mesh, _ = await _parse_mesh_async(data, "source" + suffix)

    def classify():
        space, bodies, _ = resolve_bodies(mesh)
        return part_types.describe(space, bodies=bodies, time_budget_sec=10.0)

    geometry = await asyncio.to_thread(classify)
    joints = (geometry.get("joints") or {}).get("count")
    if geometry.get("kind") != "weldment" or not joints or geometry.get("body_count", 0) < 2:
        raise HTTPException(409, "The source does not identify a complete multi-member weldment.")
    await access.require_usage(session, ctx, item["id"], "write", item["version"])
    estimate = {"process": "weldment_fab", "quantity": inputs["quantity"], "material": inputs["material"],
                "unit_cost_usd": float(total), "route_complete": True, "missing_operations": [],
                "basis": "buyer_declared_usd_per_assembly", "breakdown": worksheet.model_dump(),
                "confidence": {"method": "declared_worksheet", "validated": False}}
    return {"estimates": [estimate], "fabrication": {"members": geometry["body_count"], "joints": joints,
             "shop_process": scope["shop_process"], "inspection": scope["inspection"],
             "breakdown_sha256": scope["breakdown_sha256"]}}
