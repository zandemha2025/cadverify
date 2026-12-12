"""Lineage and private recalculation. Never feed a supplier price into the live cost engine."""
from __future__ import annotations

import asyncio
from collections import Counter, defaultdict
from decimal import Decimal
from statistics import median
from typing import Literal

from fastapi import HTTPException
from pydantic import Field
from sqlalchemy import or_, select

from src.costing import calibration_store
from src.db.models import CostDecision, GroundTruthRecordRow
from src.db.supplier_evidence import CostEvidence, EvidenceFit
from src.services import usage_access as access
from src.services.audit_service import append_audit_entry
from src.services.cost_decision_service import CALIBRATION_HOLD, is_quarantined
from src.services.share_links import close_link
from src.services.groundtruth_service import PUBLIC_QUOTE_SOURCE
from src.services.supplier_evidence import actor, exclusions
from src.services.supplier_inbox import Digest, Label, StrictBody, digest
from src.services.supplier_receipts import Receipt


class FitRequest(StrictBody):
    evidence_ids: list[Label] = Field(min_length=1, max_length=250)
    reason: Label


class Confirm(StrictBody):
    fingerprint: Digest
    reason: Label


class FitReview(Confirm):
    decision: Literal["approve", "rollback"]


def _legacy_bundle(org_id):
    try:
        bundle = calibration_store.load_bundle(org_id)
        if not bundle:
            return {"status": "absent"}
        if not bundle.traceable(org_id):
            return {"status": "untraceable"}
        return {"status": "traceable", "artifact_sha256": bundle.artifact_sha256,
                "input_digests": bundle.input_digests, "process_factors": bundle.calibration.process_factors,
                "fitted_on": bundle.fitted_on}
    except (OSError, ValueError, KeyError, TypeError, AttributeError, ArithmeticError):
        return {"status": "unreadable"}


def _pdf_counts(decisions):
    from src.services.cost_pdf_service import _pdf_store
    from src.storage.local import LocalObjectStore

    store = _pdf_store()
    if not isinstance(store, LocalObjectStore):
        return {}
    return {key: sum(1 for item in store.root.glob(f"cost-{key}-*.pdf") if item.is_file())
            for key in decisions if key.isalnum()}


async def _legacy(session, ctx, *, lock=False):
    receipts = Counter()
    raw = await session.execute(select(GroundTruthRecordRow.source_type, GroundTruthRecordRow.source,
                                       GroundTruthRecordRow.stand_in).where(GroundTruthRecordRow.org_id == ctx.org_id))
    for kind, source, test in raw:
        receipts["anonymous_reply" if source == PUBLIC_QUOTE_SOURCE else "stand_in" if test else kind] += 1
    bundle = await asyncio.to_thread(_legacy_bundle, ctx.org_id)
    records = select(CostDecision).where(CostDecision.org_id == ctx.org_id).order_by(CostDecision.id)
    rows = list(await session.scalars(records.with_for_update() if lock else records))
    pdfs = await asyncio.to_thread(_pdf_counts, [r.ulid for r in rows])
    decisions = []
    for row in rows:
        routes = []
        for estimate in (row.result_json or {}).get("estimates", []) or []:
            cal = estimate.get("calibration") or {}
            confidence = estimate.get("confidence") or {}
            if cal or confidence.get("validated"):
                routes.append({"process": estimate.get("process"), "quantity": estimate.get("quantity"),
                               "factor": cal.get("factor") if isinstance(cal, dict) else None,
                               "basis": confidence.get("method")})
        decisions.append({"id": row.ulid, "model_version": row.engine_version,
                          "result_sha256": digest(row.result_json), "calibrated_routes": routes,
                          "impact": "unknown" if routes else "no_calibration_recorded",
                          "quarantined": is_quarantined(row),
                          "stale": bool(row.stale_at and row.stale_at <= access.now()), "pdf_count": pdfs.get(row.ulid)})
    data = {"sources": dict(receipts), "bundle": bundle, "decisions": decisions,
            "pdf_scope": "current_local_cache_only", "downloaded_copies": "unknown"}
    return {**data, "fingerprint": digest(data)}, rows


async def _inputs(session, ctx, ids, *, action="read", lock=False):
    if len(set(ids)) != len(ids):
        raise HTTPException(422, "Duplicate training input.")
    query = select(CostEvidence).where(CostEvidence.org_id == ctx.org_id,
        CostEvidence.id.in_(ids)).order_by(CostEvidence.usage_id, CostEvidence.id)
    rows = list(await session.scalars(query.with_for_update() if lock else query))
    if len(rows) != len(ids):
        raise access.missing()
    grants = []
    for key in sorted({r.usage_id for r in rows}):
        await access.require_usage(session, ctx, key, action, lock=lock)
        grants.append((await access.permitted(session, ctx, usage_id=key))[key][action].id)
    return rows, grants


async def _recompute(session, rows):
    groups = defaultdict(list)
    basis = set()
    inputs = []
    identities = set()
    for row in rows:
        receipt = Receipt.model_validate(row.payload["receipt"])
        if (receipt.kind != "actual" or receipt.split != "development"
                or await exclusions(session, row, purpose="training")):
            raise HTTPException(409, "Every training input requires current independent approval and permission.")
        bound = row.payload["binding"]
        if bound["route"].get("basis") == "buyer_declared_usd_per_assembly":
            raise HTTPException(409, "Use an engine estimate for training. A buyer worksheet supports comparisons only.")
        baseline = Decimal(str(bound["route"]["unit_cost_usd"]))
        identities.update((receipt.cad_sha256, receipt.drawing_sha256, receipt.source_doc_sha256))
        basis.add((receipt.process, receipt.material_class, receipt.site, bound["engine"]))
        groups[receipt.cad_sha256].append(receipt.price() / baseline)
        inputs.append({"id": row.id, "fingerprint": row.fingerprint, "decision": receipt.decision_id,
                       "usage": row.usage_id, "actual": str(receipt.price()), "baseline": str(baseline)})
    # Retain the split even after withdrawal. Loss of permission cannot undo
    # a prior disclosure to the author of a candidate model.
    source = CostEvidence.payload["receipt"]
    overlap = await session.scalar(select(CostEvidence.id).where(
        CostEvidence.org_id == rows[0].org_id,
        source["split"].astext == "evaluation", source["kind"].astext != "test",
        or_(*(source[k].astext.in_(identities) for k in ("cad_sha256", "drawing_sha256", "source_doc_sha256"))),
    ).limit(1))
    if overlap:
        raise HTTPException(409, "The selected inputs overlap a reserved evaluation set.")
    if len(basis) != 1:
        raise HTTPException(422, "Choose one site, process, material class and model version.")
    process, material, site, version = basis.pop()
    return {"inputs": inputs, "process": process, "material": material, "site": site, "model_version": version,
            "independent_cad_count": len(groups), "factor": str(median(median(g) for g in groups.values()))}


async def _fit_view(session, ctx, row):
    ids = row.body["evidence_ids"]
    await _inputs(session, ctx, ids)
    calculation = row.body["calculation"]
    status = row.status
    if status != "rolled_back":
        try:
            owner = await actor(session, row.org_id, row.actor_id)
            inputs, grants = await _inputs(session, owner, ids, action="write")
            if (grants != row.body["grants"] or digest(row.body) != row.fingerprint
                    or calculation != await _recompute(session, inputs)):
                status = "quarantined"
            if row.reviewed_by:
                reviewer = await actor(session, row.org_id, row.reviewed_by)
                await _inputs(session, reviewer, ids, action="purchasing")
        except HTTPException:
            status = "quarantined"
    return {"id": row.id, "fingerprint": row.fingerprint, "status": status, "process": calculation["process"],
            "validated": False, "production_active": False, "reason": row.body["reason"],
            "factor": calculation["factor"] if status in ("pending", "approved") else None,
            "inputs": calculation["inputs"] if status in ("pending", "approved") else [],
            "model_version": calculation["model_version"],
            "independent_cad_count": calculation["independent_cad_count"], "reviewed_at": row.reviewed_at,
            "reviewed_by": row.reviewed_by}


async def scoped_fits(session, ctx):
    grants = await access.permitted(session, ctx)
    fits = []
    for row in await session.scalars(select(EvidenceFit).filter_by(
            org_id=ctx.org_id).order_by(EvidenceFit.created_at.desc())):
        usages = {i["usage"] for i in row.body["calculation"]["inputs"]}
        if not usages or not usages.issubset(grants):
            continue
        independent = row.actor_id != ctx.user_id and all("purchasing" in grants[uid] for uid in usages)
        if independent:
            owns_input = await session.scalar(select(CostEvidence.id).where(
                CostEvidence.org_id == ctx.org_id, CostEvidence.actor_id == ctx.user_id,
                CostEvidence.id.in_(row.body["evidence_ids"])).limit(1))
            independent = owns_input is None
        fits.append({**await _fit_view(session, ctx, row), "may_review": independent})
    return fits


async def impact(session, ctx):
    legacy, _ = await _legacy(session, ctx)
    fits = await scoped_fits(session, ctx)
    blockers = []
    if legacy["bundle"]["status"] in ("untraceable", "unreadable"):
        blockers.append("unverified_calibration")
    if any(d["impact"] == "unknown" and not d["quarantined"] for d in legacy["decisions"]):
        blockers.append("unverified_decision_lineage")
    if any(f["status"] == "quarantined" for f in fits):
        blockers.append("withdrawn_training_data")
    return {"legacy": legacy, "fits": fits, "promotion_blockers": blockers, "validated": False}


async def quarantine(session, ctx, confirm):
    report, rows = await _legacy(session, ctx, lock=True)
    if report["fingerprint"] != confirm.fingerprint:
        raise HTTPException(409, "The impact report changed. Review it again.")
    affected = []
    for item, row in zip(report["decisions"], rows):
        if item["impact"] == "unknown" and not item["quarantined"]:
            row.stale_at = access.now()
            row.stale_reason = CALIBRATION_HOLD
            if row.is_public:
                close_link(row)
            affected.append(row.ulid)
    await append_audit_entry(session, ctx.user_id, "evidence.quarantine", "organization", ctx.org_id,
                             {"reason": confirm.reason, "report": confirm.fingerprint, "decisions": affected},
                             org_id=ctx.org_id)
    return {"stale": affected, "fingerprint": confirm.fingerprint}


async def create_fit(session, ctx, body: FitRequest):
    keys = sorted(body.evidence_ids)
    rows, grants = await _inputs(session, ctx, keys, action="write", lock=True)
    record = {"evidence_ids": keys, "calculation": await _recompute(session, rows), "reason": body.reason,
              "grants": grants, "actor": ctx.user_id}
    sha = digest(record)
    row = await session.scalar(select(EvidenceFit).filter_by(org_id=ctx.org_id, fingerprint=sha))
    if not row:
        row = EvidenceFit(org_id=ctx.org_id, actor_id=ctx.user_id, fingerprint=sha, body=record, status="pending")
        session.add(row)
        await session.flush()
    return await _fit_view(session, ctx, row)


async def fit(session, ctx, fit_id, body: FitReview | None = None):
    query = select(EvidenceFit).filter_by(org_id=ctx.org_id, id=fit_id)
    row = await session.scalar(query.with_for_update() if body else query)
    if not row:
        raise access.missing()
    if not body:
        return await _fit_view(session, ctx, row)
    if row.actor_id == ctx.user_id:
        raise HTTPException(403, "Choose an independent reviewer.")
    inputs, _ = await _inputs(session, ctx, row.body["evidence_ids"], action="purchasing", lock=True)
    if row.fingerprint != body.fingerprint or row.fingerprint != digest(row.body):
        raise HTTPException(409, "The submitted fit differs.")
    if body.decision == "approve":
        if (row.status != "pending" or any(source.actor_id == ctx.user_id for source in inputs)
                or await _recompute(session, inputs) != row.body["calculation"]
                or (await _fit_view(session, ctx, row))["status"] != "pending"):
            raise HTTPException(409, "Recheck the reviewed inputs and independent calculation.")
        row.status = "approved"
        row.reviewed_by = ctx.user_id
        row.reviewed_at = access.now()
    else:
        row.status = "rolled_back"
    await append_audit_entry(session, ctx.user_id, "evidence." + body.decision, "fit", row.id,
                             {"fingerprint": row.fingerprint, "reason": body.reason}, org_id=ctx.org_id)
    await session.flush()
    return await _fit_view(session, ctx, row)
