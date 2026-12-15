"""Immutable, tenant-scoped planning scenarios. A controlled reference is checked on every read."""

import json
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool
from ulid import ULID

from src.auth.rbac import OrgAuthContext
from src.db.planning import Scenario, ScenarioReview, ScenarioRevision
from src.imports.service import planning_sources
from src.services.audit_service import append_audit_entry
from src.services.quality import planning_hold
from src.services.supplier_evidence import query_planning_evidence
from src.services.usage_access import lock_key, now, permitted, principal, require_usage

from .assumptions import confirmation_gaps, require_confirmations
from .common import digest
from .contracts import Create, Preview, QuantityCheck, QuantityPlan, Review, Revision, Worksheet
from .evaluate import evaluate
from .finance import needs_origin_review
from .ledger import needs_reconciliation, posting_changes
from .portfolio import needs_recalculation
from .quantities import calculate
from .samples import TITLES, inputs_for
from .schedule import reserved_calendar
from .spares import needs_calendar_review
from .tooling import needs_tooling_review
from .worksheets import exceeds_worksheet_limit, worksheet

SEATS = {"engineering": "engineering", "quality": "quality", "sourcing": "purchasing"}


def _missing():
    return HTTPException(404, "Scenario not found")


def _changed():
    return HTTPException(409, "This scenario changed. Reload before saving.")


def _fingerprint(sector, inputs, basis):
    return digest({"sector": sector, "inputs": inputs, "basis": basis})


async def _member(session, ctx, *, write=False):
    _, _, writable = await principal(session, ctx.org_id, ctx.user_id, ctx.api_key_id, lock=write)
    if write and not writable:
        raise HTTPException(403, "Planning requires a writable membership")


async def quantity_check(session, ctx, body: QuantityCheck):
    await _member(session, ctx)
    if body.usage_id:
        usage = await require_usage(session, ctx, body.usage_id, expected_version=body.usage_version)
        if not usage["active"]:
            raise HTTPException(409, "Choose an active use to check quantities.")
    return calculate(body)


async def _basis(session, ctx, usage_id, expected_version=None, *, action="read", lock=False, quantity=False):
    if not usage_id:
        return {}
    item = await require_usage(session, ctx, usage_id, action, expected_version, lock=lock)
    if quantity and expected_version is not None and not item["active"]:
        raise HTTPException(409, "Choose an active use to check quantities.")
    return await _reference(session, ctx, item, quantity)


async def _reference(session, ctx, item, quantity):
    if quantity:
        return {"usage": {k: item[k] for k in ("id", "version", "active")}}
    usage_id = item["id"]
    usage = {
        k: item[k]
        for k in (
            "id",
            "version",
            "requirements_hash",
            "mesh_hash",
            "site",
            "program",
            "duty",
            "variant",
            "occurrence",
            "active",
        )
    }
    usage["revision"] = item["design"]["revision"]
    usage["part_number"] = item["design"]["part_number"]
    usage["requirements"] = {
        k: item["requirements"].get(k) for k in ("material", "grade", "process", "quantity")
    }
    evidence = await query_planning_evidence(session, ctx.org_id, usage_id, item["version"])
    receipts = [
        {
            k: row[k]
            for k in (
                "id",
                "source",
                "valid_until",
                "quantity",
                "unit",
                "currency",
                "process",
                "site",
                "revision",
                "scope_sha256",
            )
        }
        for row in evidence
    ]
    sources = await planning_sources(session, ctx, usage_id, item["version"])
    lot = await planning_hold(session, ctx, item)
    if lot:
        sources.append(lot)
    return {"usage": usage, "receipts": receipts, "sources": sources}


def _evidence(basis: dict) -> dict:
    return {key: basis.get(key, []) for key in ("sources", "receipts")}


def _check_preview(expected, sector, inputs, basis):
    if expected and expected != _fingerprint(sector, inputs, basis):
        raise HTTPException(
            409,
            "The schedule, inputs or linked evidence changed. Run the scenario again.",
        )


async def _calculate(sector, inputs, basis, frozen=None):
    if sector not in inputs and "quantity" not in inputs:
        raise HTTPException(422, "Inputs do not match the sector")
    if len(json.dumps(inputs, ensure_ascii=False).encode()) > 2_000_000:
        raise HTTPException(413, "Reduce the scenario to two megabytes")
    if exceeds_worksheet_limit(inputs):
        raise HTTPException(413, "Reduce the combined sheets and assumptions to one megabyte.")
    try:
        report = await run_in_threadpool(evaluate, sector, inputs, basis, frozen=frozen)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {
        "sector": sector,
        **({"quantity_kind": inputs["quantity"]["kind"]} if "quantity" in inputs else {}),
        "inputs": inputs,
        "report": report,
        "synthetic": True,
        "usage_id": basis.get("usage", {}).get("id"),
        "usage_version": basis.get("usage", {}).get("version"),
        "input_sha256": _fingerprint(sector, inputs, basis),
        "result_sha256": digest(report),
        "evidence": _evidence(basis),
    }


async def sample(sector):
    return {"title": TITLES[sector], **await _calculate(sector, inputs_for(sector), {})}


def _submitted(body: Preview | Revision) -> dict:
    inputs = body.inputs.model_dump(exclude_unset=True)
    try:
        require_confirmations(inputs)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return inputs


async def preview(session: AsyncSession, ctx: OrgAuthContext, body: Preview):
    await _member(session, ctx)
    basis = await _basis(session, ctx, body.usage_id, body.usage_version, quantity=isinstance(body.inputs, QuantityPlan))
    inputs = _submitted(body)
    frozen = await _forecast(session, ctx, inputs, basis)
    return await _calculate(body.sector, inputs, basis, frozen)


async def preview_worksheet(session: AsyncSession, ctx: OrgAuthContext, body: Worksheet):
    await _member(session, ctx)
    basis = await _basis(session, ctx, body.usage_id, body.usage_version)
    inputs = body.inputs.model_dump(exclude_unset=True)
    source = body.source.model_dump() if body.source else None
    try:
        data = await run_in_threadpool(worksheet, body.sector, inputs, body.table, source)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if not source:
        return data
    return await _calculate(body.sector, data, basis)


async def _head(session, ctx, sid, *, write=False):
    await _member(session, ctx, write=write)
    query = select(Scenario).filter_by(org_id=ctx.org_id, id=sid)
    head = await session.scalar(query.with_for_update() if write else query)
    if not head or (not head.usage_id and head.owner_id != ctx.user_id):
        raise _missing()
    return head


async def _snapshot(session, head, version):
    snapshot = await session.get(ScenarioRevision, (head.org_id, head.id, version or head.version))
    if not snapshot:
        raise _missing()
    if not _intact(head, snapshot):
        raise HTTPException(
            409,
            "Saved calculation failed its integrity check. Restore the recorded version before continuing.",
        )
    return snapshot


async def _open_revision(session, ctx, head, version, *, action="read", lock=False, usage_version=None):
    # Check the current grant before revealing a revision or an integrity failure.
    item = await require_usage(session, ctx, head.usage_id, action, lock=lock) if head.usage_id else None
    revision = await _snapshot(session, head, version)
    if item and action == "write":
        expected = usage_version or revision.basis.get("usage", {}).get("version")
        if expected != item["version"]:
            raise HTTPException(409, "Requirements changed. Reload before saving.")
    basis = await _reference(session, ctx, item, "quantity" in revision.inputs) if item else {}
    return revision, basis


async def _forecast(session, ctx, inputs, basis, head=None, *, replaying=False):
    """Bind returns to the saved assumptions and actual result, never a client-supplied prediction."""
    file = inputs.get("returns")
    if not file:
        return None
    if head is None:
        head = await _head(session, ctx, file["scenario_id"])
    if head.id != file["scenario_id"] or head.usage_id != basis.get("usage", {}).get("id"):
        raise _missing()
    anchor = await _snapshot(session, head, file["version"])
    recorded = anchor.inputs.get("tooling", {})
    forecast = anchor.report["sector"]
    if (
        not recorded.get("estimate_route")
        or not forecast.get("pairs")
        or "material_review" not in forecast
        or (not replaying and (forecast.get("fixture_gap") or needs_tooling_review(recorded, forecast)))
        or forecast.get("process_review")
        or not any(r["action"] == recorded["estimate_route"] for r in forecast.get("options", []))
        or anchor.inputs.get("returns")
        or anchor.input_sha256 != file["input_sha256"]
        or anchor.result_sha256 != file["result_sha256"]
        or anchor.basis != basis
        or forecast.get("reference_matches") is False
        or any(not s["current"] or s["held"] for s in basis.get("sources", []))
        or {k: v for k, v in inputs.items() if k != "returns"} != anchor.inputs
    ):
        raise HTTPException(
            409, "The frozen estimate, usage or sources differ. Prepare a fresh estimate first."
        )
    return forecast


def _intact(head, revision):
    return (
        _fingerprint(head.sector, revision.inputs, revision.basis) == revision.input_sha256
        and digest(revision.report) == revision.result_sha256
    )


def _item(head, revision, basis, *, intact=True):
    held_sources = sorted({s["source"] for s in basis.get("sources", []) if not s["current"] or s["held"]})
    quantity = revision.inputs.get("quantity") if intact else None
    full = intact and quantity is None
    # Legacy assumptions stay readable and replayable, but cannot support a new review.
    gaps = confirmation_gaps(revision.inputs) if full else {}
    # Older simulations used one common fee ceiling even when the options carried different charges.
    reprice = bool(
        full
        and head.sector == "tooling"
        and any(
            option.get("charges") or option.get("fee_included")
            for option in revision.inputs["tooling"]["options"]
        )
        and any("fee_ceiling_cents" not in option for option in revision.report["sector"].get("options", []))
    )
    recheck_footwear = bool(
        full
        and head.sector == "tooling"
        and (
            "tooling" in gaps
            or (
                "facility_status" in revision.report["sector"]
                and "material_review" not in revision.report["sector"]
            )
            or needs_tooling_review(revision.inputs["tooling"], revision.report["sector"])
        )
    )
    recheck_industrial = bool(
        full
        and head.sector == "spares"
        and (
            "spares" in gaps
            or "source_issues" not in revision.report["sector"]
            or needs_calendar_review(revision.inputs["spares"], revision.report["sector"])
            or needs_origin_review(revision.inputs["spares"], revision.report["sector"])
        )
    )
    recheck_portfolio = False
    if full:
        portfolio = revision.inputs["portfolio"]
        result = revision.report["portfolio"]
        recheck_portfolio = (
            "portfolio" in gaps
            or needs_reconciliation(result)
            or needs_recalculation(revision.inputs, revision.report)
        )
        if portfolio.get("commitments") and "reservation_conflicts" not in result:
            outage = (portfolio.get("trial") or {}).get("outage")
            _, issues = reserved_calendar(portfolio, outage)
            recheck_portfolio |= bool(issues)
    stale = (
        not intact
        or recheck_portfolio
        or recheck_footwear
        or recheck_industrial
        or reprice
        or revision.version != head.version
        or revision.basis != basis
        or bool(held_sources)
        or not basis.get("usage", {}).get("active", True)
    )
    previous = {s["source"]: s["snapshot_hash"] for s in revision.basis.get("sources", [])} if intact else {}
    latest = {s["source"]: s["snapshot_hash"] for s in basis.get("sources", [])} if intact else {}
    return {
        "id": head.id,
        "title": revision.title,
        "sector": head.sector,
        **({"quantity_kind": quantity["kind"]} if quantity else {}),
        "version": revision.version,
        "latest_version": head.version,
        "synthetic": True,
        "usage_id": head.usage_id,
        "usage_version": revision.basis.get("usage", {}).get("version") if intact else None,
        "integrity": intact,
        "reprice": reprice,
        "recheck_portfolio": recheck_portfolio,
        "recheck_footwear": recheck_footwear,
        "recheck_industrial": recheck_industrial,
        "held_sources": held_sources,
        "source_changes": [
            {"source": key, "previous": previous.get(key), "latest": latest.get(key)}
            for key in sorted(previous.keys() | latest.keys())
            if previous.get(key) != latest.get(key)
        ],
        "stale": stale,
        "input_sha256": revision.input_sha256,
        "result_sha256": revision.result_sha256,
        "created_at": head.created_at,
        "updated_at": revision.recorded_at,
        "summary": revision.report["summary"] if intact else "Saved calculation failed its integrity check.",
        "status": "hold" if stale else revision.report["status"],
    }


async def _receipts(session, ctx, head, revision):
    if not head.usage_id:
        return []
    rows = await session.scalars(
        select(ScenarioReview)
        .filter_by(org_id=ctx.org_id, scenario_id=head.id, version=revision.version)
        .order_by(ScenarioReview.role)
    )
    receipts = []
    for row in rows:
        reviewer = ctx.model_copy(update={"user_id": row.actor_id, "api_key_id": 0})
        try:
            grants = (await permitted(session, reviewer, usage_id=head.usage_id)).get(head.usage_id, {})
        except HTTPException as exc:
            if exc.status_code != 404:
                raise
            grants = {}
        grant = grants.get(SEATS[row.role])
        current = (
            row.expires_at > now()
            and grant is not None
            and grant.created_at <= row.recorded_at
            and grants["read"].created_at <= row.recorded_at
            and revision.version == head.version
        )
        receipts.append(
            {
                "role": row.role,
                "decision": row.decision,
                "reason": row.reason,
                "reviewer": row.actor_id,
                "recorded_at": row.recorded_at,
                "expires_at": row.expires_at,
                "current": current,
            }
        )
    return receipts


def _review_state(item, reviews, pending):
    if item["stale"]:
        return "stale"
    if not item["usage_id"] or item.get("quantity_kind"):
        return "unassigned"
    if any(r["decision"] == "rejected" for r in reviews):
        return "rejected"
    if any(not r["current"] for r in reviews):
        return "lapsed"
    return "pending" if pending else "reviewed"


def _review_digest(item, reviews):
    return digest(
        [
            item["id"],
            item["version"],
            item["input_sha256"],
            item["result_sha256"],
            [
                {k: v.isoformat() if k in ("recorded_at", "expires_at") else v for k, v in receipt.items()}
                for receipt in reviews
            ],
        ]
    )


async def _posting_trace(session, head, rev):
    if rev.version == 1 or "quantity" in rev.inputs:
        return None
    previous = await _snapshot(session, head, rev.version - 1)
    changes = posting_changes(
        previous.inputs["portfolio"].get("ledger") or {},
        rev.inputs["portfolio"].get("ledger") or {},
    )
    if not changes:
        return None
    return {
        "from_version": previous.version,
        "from_input_sha256": previous.input_sha256,
        "to_version": rev.version,
        "actor_id": rev.actor_id,
        "changes": changes,
    }


async def _detail(session, ctx, head, rev, basis):
    item = _item(head, rev, basis)
    reviews = [] if item.get("quantity_kind") else await _receipts(session, ctx, head, rev)
    if item["stale"]:
        for receipt in reviews:
            receipt["current"] = False
    pending = set(SEATS) - {r["role"] for r in reviews if r["current"] and r["decision"] == "reviewed"}
    state = _review_state(item, reviews, pending)
    can_review = False
    if (
        state == "pending"
        and not ctx.api_key_id
        and not ctx.is_superadmin
        and ctx.user_id not in (head.owner_id, rev.actor_id)
        and all(r["reviewer"] != ctx.user_id for r in reviews)
    ):
        actions = (await permitted(session, ctx, usage_id=head.usage_id)).get(head.usage_id, {})
        can_review = any(SEATS[role] in actions for role in pending)
    return {
        **item,
        "inputs": rev.inputs,
        "report": rev.report,
        "reviews": reviews,
        "posting_trace": await _posting_trace(session, head, rev),
        "review_state": state,
        "review_sha256": _review_digest(item, reviews),
        "release_authorized": False,
        "can_review": can_review,
        "pending_reviews": sorted(pending) if head.usage_id and not item.get("quantity_kind") else [],
        "reference": rev.basis.get("usage"),
        "evidence": _evidence({} if item["stale"] else rev.basis),
    }


async def detail(session, ctx, sid, version=None):
    head = await _head(session, ctx, sid)
    revision, basis = await _open_revision(session, ctx, head, version)
    return await _detail(session, ctx, head, revision, basis)


async def scenarios(session, ctx, offset, limit, *, exceptions=False):
    grants = await permitted(session, ctx)
    query = (
        select(Scenario, ScenarioRevision)
        .join(
            ScenarioRevision,
            and_(
                ScenarioRevision.org_id == Scenario.org_id,
                ScenarioRevision.scenario_id == Scenario.id,
                ScenarioRevision.version == Scenario.version,
            ),
        )
        .where(
            Scenario.org_id == ctx.org_id,
            or_(
                and_(Scenario.usage_id.is_(None), Scenario.owner_id == ctx.user_id),
                Scenario.usage_id.in_(grants.keys()),
            ),
        )
    )
    if exceptions:
        query = query.where(ScenarioRevision.inputs["portfolio"]["exception"]["id"].astext.is_not(None))
    rows = await session.execute(
        query.order_by(Scenario.updated_at.desc(), Scenario.id).offset(offset).limit(limit)
    )
    items = []
    refs = {}
    for head, rev in rows:
        intact = _intact(head, rev)
        quantity = not intact or "quantity" in rev.inputs
        key = head.usage_id, quantity
        if key not in refs:
            refs[key] = await _basis(session, ctx, head.usage_id, quantity=quantity)
        if exceptions and not intact:
            raise HTTPException(
                409, "An exception calculation failed its integrity check. Open the saved scenarios list."
            )
        item = _item(head, rev, refs[key], intact=intact)
        if exceptions:
            item["exception"] = rev.inputs["portfolio"]["exception"]
            item["overdue"] = rev.report["portfolio"]["overdue_exception"]
        items.append(item)
    if exceptions and items:
        history = ScenarioRevision
        issue = history.inputs["portfolio"]["exception"]
        states = (
            select(
                history.scenario_id.label("sid"),
                issue["id"].astext.label("issue_id"),
                history.recorded_at.label("at"),
                issue["state"].astext.label("state"),
                func.lag(issue["state"].astext)
                .over(partition_by=(history.scenario_id, issue["id"].astext), order_by=history.version)
                .label("prior"),
            )
            .where(history.org_id == ctx.org_id, history.scenario_id.in_([i["id"] for i in items]))
            .subquery()
            .c
        )
        opened = and_(states.state == "open", states.prior.is_distinct_from("open"))
        closed = and_(states.state != "open", states.prior == "open")
        timeline = await session.execute(
            select(
                states.sid,
                states.issue_id,
                func.max(states.at).filter(opened),
                func.max(states.at).filter(closed),
                func.count(),
                func.count().filter(opened, states.prior.is_not(None)),
            ).group_by(states.sid, states.issue_id)
        )
        events = {
            (sid, ident): (start, end, count, corrections)
            for sid, ident, start, end, count, corrections in timeline
        }
        for item in items:
            record = item["exception"]
            start, end, count, corrections = events[(item["id"], record["id"])]
            item["opened_at"] = start
            item["observed_revisions"] = count
            item["observed_corrections"] = corrections
            item["resolution_seconds"] = (
                None if record["state"] == "open" or not start or not end else (end - start).total_seconds()
            )
    return items


async def _audit(session, ctx, head, action, rev):
    await append_audit_entry(
        session,
        ctx.user_id,
        "planning." + action,
        "scenario",
        head.id,
        {
            "version": rev.version,
            "input_sha256": rev.input_sha256,
            "result_sha256": rev.result_sha256,
            "key_id": ctx.api_key_id,
        },
        org_id=ctx.org_id,
    )


def _check_exception(inputs, version, previous, basis):
    record = inputs["portfolio"].get("exception")
    prior = previous.inputs["portfolio"].get("exception") if previous else None
    if prior and (not record or prior["state"] == "open" and record["id"] != prior["id"]):
        raise HTTPException(409, "Resolve or withdraw the existing exception first")
    if not record:
        return
    if prior and prior["id"] == record["id"] and prior["state"] != "open" and record["state"] != "open":
        if prior["state"] != record["state"]:
            raise HTTPException(409, "Reopen the exception before changing the decision.")

        def content(snapshot):
            issue = snapshot["portfolio"]["exception"]
            return {
                **snapshot,
                "portfolio": {
                    **snapshot["portfolio"],
                    "exception": {k: v for k, v in issue.items() if k not in ("version", "apply_to")},
                },
            }

        if content(previous.inputs) != content(inputs) or previous.basis != basis:
            raise HTTPException(409, "Reopen the exception before changing the inputs or evidence.")
    if prior is not None and prior == record:
        return
    if record["version"] != version or record["apply_to"] != version:
        raise HTTPException(409, "Exception must target the new scenario version")
    if (not prior or prior["id"] != record["id"]) and record["state"] != "open":
        raise HTTPException(422, "An exception must begin open")
    if record["state"] == "resolved" and not record.get("evidence"):
        raise HTTPException(422, "Attach a resolution reference")
    if prior and prior["state"] == "resolved" and record["state"] == "open" and record.get("evidence"):
        raise HTTPException(422, "Clear stale evidence when reopening an exception.")


async def _check_resolution(session, head, inputs, previous):
    issue = inputs["portfolio"].get("exception")
    prior = previous.inputs["portfolio"].get("exception")
    if not issue or issue["state"] != "resolved" or not prior or prior["state"] != "open":
        return
    stored = ScenarioRevision.inputs["portfolio"]["exception"]
    reused = await session.scalar(
        select(ScenarioRevision.version)
        .where(
            ScenarioRevision.org_id == head.org_id,
            ScenarioRevision.scenario_id == head.id,
            stored["id"].astext == issue["id"],
            stored["state"].astext == "resolved",
            func.lower(stored["evidence"].astext) == func.lower(issue["evidence"]),
        )
        .limit(1)
    )
    if reused is not None:
        raise HTTPException(409, "This exception was reopened. Enter a fresh resolution reference.")


async def _check_baseline(session, head, inputs):
    ledger = inputs["portfolio"].get("ledger") or {}
    ref = ledger.get("baseline_ref")
    if not ref:
        return
    saved = ScenarioRevision.inputs["portfolio"]["ledger"]
    first = await session.scalar(
        select(saved)
        .where(
            ScenarioRevision.org_id == head.org_id,
            ScenarioRevision.scenario_id == head.id,
            saved["baseline_ref"].astext == ref,
        )
        .order_by(ScenarioRevision.version)
        .limit(1)
    )
    if first and any(
        first.get(k) != ledger.get(k) for k in ("baseline_each", "baseline_day", "currency", "terms")
    ):
        raise HTTPException(
            409, "This baseline is frozen. Use a separate reference to compare changed assumptions."
        )


async def _save(session, ctx, head, inputs, basis, title, previous=None):
    if "quantity" not in inputs:
        _check_exception(inputs, head.version, previous, basis)
        if previous:
            await _check_resolution(session, head, inputs, previous)
            await _check_baseline(session, head, inputs)
    frozen = await _forecast(session, ctx, inputs, basis, head)
    data = await _calculate(head.sector, inputs, basis, frozen)
    revision = ScenarioRevision(
        org_id=ctx.org_id,
        scenario_id=head.id,
        version=head.version,
        title=title,
        actor_id=ctx.user_id,
        inputs=inputs,
        basis=basis,
        report=data["report"],
        input_sha256=data["input_sha256"],
        result_sha256=data["result_sha256"],
    )
    session.add(revision)
    await session.flush()
    await _audit(session, ctx, head, "revised" if previous else "created", revision)
    return await _detail(session, ctx, head, revision, basis)


async def create(session, ctx, body: Create):
    await _member(session, ctx, write=True)
    inputs = _submitted(body)
    if inputs.get("returns"):
        raise HTTPException(409, "Add returns as a new version of the original estimate.")
    basis = await _basis(
        session, ctx, body.usage_id, body.usage_version, action="write", lock=True, quantity="quantity" in inputs
    )
    _check_preview(body.preview_sha256, body.sector, inputs, basis)
    key = digest(
        [
            ctx.user_id,
            ctx.api_key_id,
            body.command_id or body.model_dump(exclude_unset=True),
        ]
    )
    await lock_key(session, "planning", ctx.org_id, key)
    head = await session.scalar(select(Scenario).filter_by(org_id=ctx.org_id, creation_key=key))
    if head:
        first = await _snapshot(session, head, 1)
        if (
            head.sector,
            head.usage_id,
            first.title,
            first.inputs,
            first.basis.get("usage", {}).get("version"),
        ) != (body.sector, body.usage_id, body.title, inputs, body.usage_version):
            raise HTTPException(409, "Command ID already used for another scenario")
        return await _detail(session, ctx, head, first, basis)
    head = Scenario(
        id=str(ULID()),
        org_id=ctx.org_id,
        owner_id=ctx.user_id,
        sector=body.sector,
        usage_id=body.usage_id,
        version=1,
        creation_key=key,
    )
    session.add(head)
    await session.flush()
    return await _save(session, ctx, head, inputs, basis, body.title)


async def revise(session, ctx, sid, body: Revision):
    head = await _head(session, ctx, sid, write=True)
    last, basis = await _open_revision(
        session, ctx, head, None, action="write", lock=True, usage_version=body.usage_version
    )
    if not head.usage_id and body.usage_version is not None:
        raise HTTPException(422, "This scenario has no usage link")
    inputs = _submitted(body)
    if ("quantity" in inputs) != ("quantity" in last.inputs):
        raise HTTPException(409, "Start a separate scenario to change between quantity and full planning.")
    if isinstance(body.inputs, QuantityPlan) and body.inputs.sector != head.sector:
        raise HTTPException(422, "Quantity inputs do not match the saved sector.")
    _check_preview(body.preview_sha256, head.sector, inputs, basis)
    title = body.title or last.title
    if head.version != body.expected_version:
        if not (
            head.version == body.expected_version + 1
            and last.actor_id == ctx.user_id
            and (inputs, title, basis) == (last.inputs, last.title, last.basis)
        ):
            raise _changed()
        return await _detail(session, ctx, head, last, basis)
    head.version += 1
    head.updated_at = now()
    return await _save(session, ctx, head, inputs, basis, title, last)


async def replay(session, ctx, sid, version):
    head = await _head(session, ctx, sid)
    rev, current = await _open_revision(session, ctx, head, version)
    frozen = await _forecast(session, ctx, rev.inputs, rev.basis, head, replaying=True)
    data = await _calculate(head.sector, rev.inputs, rev.basis, frozen)
    matches = (
        data["input_sha256"] == rev.input_sha256
        and data["result_sha256"] == rev.result_sha256
        and digest(rev.report) == rev.result_sha256
    )
    return {
        **_item(head, rev, current),
        "matches": matches,
        "report": data["report"],
        "replayed_sha256": data["result_sha256"],
    }


async def review(session, ctx, sid, body: Review):
    head = await _head(session, ctx, sid, write=True)
    if not head.usage_id or ctx.api_key_id or ctx.is_superadmin:
        raise HTTPException(403, "Reviews require a named member with an assigned usage role")
    rev, basis = await _open_revision(session, ctx, head, None, action=SEATS[body.role], lock=True)
    if "quantity" in rev.inputs:
        raise HTTPException(409, "Quantity checks cannot be submitted for review.")
    if (
        head.version != body.expected_version
        or body.input_sha256 != rev.input_sha256
        or _item(head, rev, basis)["stale"]
    ):
        raise _changed()
    if ctx.user_id in (rev.actor_id, head.owner_id):
        raise HTTPException(403, "Preparers cannot review their own scenario")
    receipts = await _receipts(session, ctx, head, rev)
    for row in receipts:
        if (
            row["reviewer"] == ctx.user_id
            and row["expires_at"] - row["recorded_at"] == timedelta(days=body.valid_days)
            and (row["role"], row["decision"], row["reason"])
            == (
                body.role,
                body.decision,
                body.reason,
            )
        ):
            return await _detail(session, ctx, head, rev, basis)
        if row["role"] == body.role or row["reviewer"] == ctx.user_id:
            raise HTTPException(409, "Reviewer or role already recorded. Start a new revision.")
    if any(r["decision"] == "rejected" or not r["current"] for r in receipts):
        raise HTTPException(409, "A review was rejected or lapsed. Start a fresh revision.")
    instant = now()
    session.add(
        ScenarioReview(
            org_id=ctx.org_id,
            scenario_id=head.id,
            version=head.version,
            actor_id=ctx.user_id,
            role=body.role,
            decision=body.decision,
            reason=body.reason,
            recorded_at=instant,
            expires_at=instant + timedelta(days=body.valid_days),
        )
    )
    await session.flush()
    await _audit(session, ctx, head, "reviewed", rev)
    return await _detail(session, ctx, head, rev, basis)
