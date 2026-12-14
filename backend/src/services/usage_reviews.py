"""Freeze the priced revision and evaluate current authority at every release."""
from __future__ import annotations

import io
import math
import os
from datetime import datetime, timedelta
from typing import NamedTuple

from fastapi import HTTPException, UploadFile
from sqlalchemy import and_, func, select, true
from sqlalchemy.ext.asyncio import AsyncSession
from ulid import ULID

from src import __version__
from src.auth.rbac import OrgAuthContext
from src.auth.require_api_key import AuthedUser
from src.costing.price_scope import excluded_from_price, scoped_estimates
from src.db.models import CostDecision, Membership, User
from src.db.usages import DecisionUsage, PartUsage, UsageGrant, UsageRequirements, UsageReview
from src.services.quality import release_assessment, release_assessments
from src.services.usage_access import (
    POLICY_VERSION, SEATS, current_requirements, effective_usage, live_grants, missing, now, permitted, queue_permissions,
    read_usage_artifact, require_usage, usage_data, usage_rows,
)
from src.services.usage_service import alert_owner, command, digest, grant_data, record
from src.services.tenant_controls import authorized_event, governance
from src.services.tenant_workload import tenant_scope


async def _price(session: AsyncSession, ctx: OrgAuthContext, item: dict, inputs: dict) -> dict:
    from src.api.routes import _run_cost_decision

    if not all(inputs.values()):
        raise HTTPException(422, "Declare a process, material, quantity and tolerance class before costing")
    data, suffix = await read_usage_artifact(session, ctx, item["id"], item["version"])
    if inputs["process"] == "weldment_fab":
        from src.services.supplier_evidence import fabrication_estimate

        return await fabrication_estimate(session, ctx, item, inputs, data, suffix)
    return await _run_cost_decision(
        file=UploadFile(file=io.BytesIO(data), filename="source" + suffix, size=len(data)),
        qty=str(inputs["quantity"]), material_class=inputs["material"], tolerance_class=inputs["tolerance_class"],
        region=None, cavities=1, complexity="moderate", units=inputs["units"], session=session,
        user=AuthedUser(user_id=ctx.user_id, api_key_id=ctx.api_key_id, role=ctx.role, key_prefix=ctx.key_prefix),
        org_id=item["org_id"], usage_requirements=item["requirements"])


def _identity(item: dict) -> dict:
    return {key: item[key] for key in (
        "org_id", "mesh_hash", "design_id", "design", "program", "site", "duty",
        "variant", "occurrence", "version", "requirements_hash", "requirements")}


async def _snapshot(session: AsyncSession, ctx: OrgAuthContext, item: dict, body: dict) -> dict:
    source = body.get("cost_decision_id")
    legacy = None
    if source:
        from src.services.usage_transition import require_source_mapping

        await require_source_mapping(session, ctx, item, source)
        # Provenance only. Never copy a legacy sign-off or reassociate its price with new requirements.
        t = CostDecision.__table__.c
        legacy = (await session.execute(select(t.result_json, t.params_hash, t.engine_version).where(
            t.org_id == item["org_id"], t.mesh_hash == item["mesh_hash"], t.ulid == source))).one_or_none()
        if not legacy:
            raise missing()
    req = item["requirements"]
    inputs = {key: req.get(key) for key in ("quantity", "process", "material", "tolerance_class")}
    inputs["units"] = item["design"]["units"]
    if body.get("rerun"):
        with tenant_scope(item["org_id"]):
            result = await _price(session, ctx, item, inputs)
        engine = __version__
    elif legacy:
        inputs = {"legacy_params_hash": legacy.params_hash}
        result = legacy.result_json
        engine = legacy.engine_version
    else:
        raise HTTPException(422, "Choose a saved decision or run a new calculation")
    identity = _identity(item)
    policy = await governance(session, item["org_id"])
    if policy.pop("incident_hold"):
        raise HTTPException(409, "New decisions are paused during an incident")
    return {**identity, "usage_id": item["id"], "cost_decision_id": source, "engine_version": engine,
            "review_policy": policy, "quality": await release_assessment(session, item, lock=True),
            "policy_version": POLICY_VERSION, "required_seats": list(SEATS), "reference_only": not body.get("rerun"),
            "inputs": inputs, "result": result, "result_hash": digest(result)}


async def _opened(session: AsyncSession, item: dict, expected: str | None) -> DecisionUsage | None:
    current = list(await session.scalars(select(DecisionUsage).filter_by(
        org_id=item["org_id"], usage_id=item["id"], superseded_at=None)))
    visible = [row.id for row in current if row.version == item["version"]]
    if len(current) > 1 or visible != ([expected] if expected else []):
        raise HTTPException(409, "The active calculation changed. Check the new decision before replacing it.")
    return current[0] if current else None


async def make_decision(session: AsyncSession, ctx: OrgAuthContext, usage_id: str, body: dict) -> dict:
    # Preserve the request hashes of initial calculations recorded before this field existed.
    if body.get("expected_decision_id") is None:
        body = {key: value for key, value in body.items() if key != "expected_decision_id"}
    cmd, replay = await command(session, ctx, "decision", body, usage_id)
    item = await require_usage(session, ctx, usage_id, "write",
                               None if replay else body["expected_version"], lock=True)
    if not replay:
        previous = await _opened(session, item, body.get("expected_decision_id"))
        snapshot = await _snapshot(session, ctx, item, body)
        await require_usage(session, ctx, usage_id, "write", body["expected_version"])
        if previous:
            previous.superseded_at = now()
        decision = DecisionUsage(id=str(ULID()), org_id=cmd.org_id, usage_id=usage_id, author=ctx.user_id,
                                 version=item["version"], snapshot=snapshot, snapshot_hash=digest(snapshot))
        session.add(decision)
        await record(session, cmd, usage_id, item["version"], decision.id)
        if previous:
            await alert_owner(session, cmd.org_id, usage_id, cmd.actor, item["version"],
                              reason="A replacement calculation closed the previous approvals.")
    return await decision_detail(session, item, cmd.result_id)


async def make_batch(session: AsyncSession, ctx: OrgAuthContext, body: dict) -> dict:
    lines = {line["usage_id"]: line["expected_version"] for line in body["lines"]}
    opened = {line["usage_id"]: line.get("expected_decision_id") for line in body["lines"]}
    if len(lines) != len(body["lines"]):
        raise HTTPException(422, "Choose each usage once")
    cmd, replay = await command(session, ctx, "decision_batch", body)
    items = {}
    for uid in sorted(lines):
        items[uid] = await require_usage(session, ctx, uid, "write", None if replay else lines[uid], lock=True)
        if not replay:
            await _opened(session, items[uid], opened[uid])
    priced = {}
    for uid in sorted(lines, key=lambda key: items[key]["mesh_hash"]):
        priced[uid] = await make_decision(session, ctx, uid, {
            "command_id": "line-" + digest({"batch": cmd.digest, "usage": uid}),
            "expected_version": lines[uid], "rerun": True, "cost_decision_id": None,
            "expected_decision_id": opened[uid],
        })
    if not replay:
        first = next(iter(lines))
        await record(session, cmd, first, lines[first], priced[first]["id"])
    for uid in lines:
        await require_usage(session, ctx, uid, "write")
    return {"decisions": [priced[uid] for uid in lines],
            "files": len({item["mesh_hash"] for item in items.values()})}


class _Reviewer(NamedTuple):
    usage_id: str
    actor: int
    seat: str
    until: datetime


async def _live_reviewers(session: AsyncSession, org: str, ids: list[str], rules: dict,
                          *, lock: bool = False) -> dict[str, _Reviewer]:
    query = (select(UsageGrant, Membership.org_role).join(Membership, and_(
             Membership.id == UsageGrant.membership_id, Membership.user_id == UsageGrant.user_id,
             Membership.org_id == UsageGrant.org_id)).join(User, User.id == Membership.user_id).where(
             UsageGrant.org_id == org, UsageGrant.usage_id.in_(ids), UsageGrant.api_key_id == 0,
             Membership.org_role.in_(("member", "admin")), User.role.in_(("analyst", "admin")),
             User.is_active.is_(True), *live_grants(now())))
    if lock:
        query = query.with_for_update(read=True)
    live: dict[tuple[str, int, str], list[UsageGrant]] = {}
    for grant, role in await session.execute(query):
        if grant.action in rules["admin_seats"] and role != "admin":
            continue
        if grant.action in SEATS and (not grant.expires_at or
                grant.expires_at - grant.valid_from > timedelta(days=rules["max_delegation_days"])):
            continue
        live.setdefault((grant.usage_id, grant.user_id, grant.action), []).append(grant)
    reviewers = {}
    for (uid, actor, seat), grants in live.items():
        reads = live.get((uid, actor, "read"), [])
        if seat not in SEATS or len(grants) != 1 or len(reads) != 1:
            continue
        # An approval stops counting when either its delegation or its read scope ends.
        grant = grants[0]
        until = min(g.expires_at for g in (grant, reads[0]) if g.expires_at)
        reviewers[grant.id] = _Reviewer(uid, actor, seat, until)
    return reviewers


def _review_data(row: UsageReview) -> dict:
    return {k: getattr(row, k) for k in (
        "id", "seat", "action", "actor", "grant_id", "snapshot_hash", "reason", "exception_scope",
        "valid_until", "sequence", "created_at")}


def _quality_hold(snapshot: dict, current: dict) -> str | None:
    if current["blocked"]:
        return current["reason"] or "Resolve the quality hold."
    if "quality" not in snapshot and current["status"] == "not_required":
        return None
    if snapshot.get("quality") != current:
        return "Quality evidence changed. Run a new calculation and request fresh reviews."
    return None


def _route_hold(routes: list[dict]) -> str | None:
    if len(routes) != 1:
        return "No single estimate matches the requested process and quantity. Check both and recalculate."
    route = routes[0]
    exclusions = excluded_from_price(route)
    if "environment" in exclusions:
        return "Choose a material and process that meet the declared service environment, then recalculate."
    if "specification" in exclusions:
        return "This process cannot meet the part specifications. Review the required finish and inspection."
    if "finish_machining" in exclusions:
        return "Include finish machining before comparing this blank with a finished part."
    if exclusions:
        return "The estimate is incomplete. Check the required manufacturing operations and recalculate."
    if route.get("dfm_ready") is False:
        return "Resolve the design issues for this process before release."
    price = route.get("unit_cost_usd")
    if not isinstance(price, (int, float)) or isinstance(price, bool) or not 0 < price < math.inf:
        return "Check the cost inputs and recalculate a positive unit price."
    return None


def _verified_requirements(item: dict, decision: DecisionUsage, history: dict[int, dict] | None) -> bool:
    if digest(item["requirements"]) != item["requirements_hash"]:
        return False
    snapshot = decision.snapshot
    if history is None:
        return item["requirements_hash"] == snapshot.get("requirements_hash")
    revision = history.get(decision.version)
    return (revision is not None and revision["version"] == decision.version == snapshot.get("version")
            and revision["requirements"] == snapshot.get("requirements")
            and digest(revision["requirements"]) == revision["requirements_hash"] == snapshot.get("requirements_hash"))


def _evaluate(item: dict, decision: DecisionUsage, events: list[UsageReview],
              live: dict[str, _Reviewer], rules: dict, incident: bool, quality: dict, *,
              history: dict[int, dict] | None = None) -> dict:
    snapshot = decision.snapshot
    issues: dict[str, str] = {}
    stale = (decision.version != item["version"] or decision.superseded_at is not None or
             item["requirements_hash"] != snapshot.get("requirements_hash"))
    if stale:
        issues["superseded"] = "Decision superseded by a new version"
    if incident:
        issues["authority"] = "Releases paused during an incident"
    if (snapshot.get("review_policy") != rules or decision.snapshot_hash != digest(snapshot) or snapshot["policy_version"] != POLICY_VERSION
            or snapshot["usage_id"] != item["id"] or snapshot.get("required_seats") != list(SEATS)
            or (not stale and any(snapshot.get(key) != value for key, value in _identity(item).items()))
            or not _verified_requirements(item, decision, history)):
        issues["integrity"] = "Snapshot or policy changed"
    if item["design"]["lifecycle"] != "released":
        issues["design"] = "Design has no recorded release"
    expired = not item["active"]
    if expired:
        issues["expired"] = "Usage outside its effective period"
    if reason := _quality_hold(snapshot, quality):
        issues["quality"] = reason
    estimate = None
    if snapshot["reference_only"]:
        issues["reference"] = "Reference only. Run this usage before review."
    else:
        inputs = snapshot["inputs"]
        routes = [e for e in scoped_estimates(snapshot["result"])
                  if e.get("process") == inputs["process"] and e.get("quantity") == inputs["quantity"]]
        if reason := _route_hold(routes):
            issues["route"] = reason
        elif "integrity" not in issues:
            estimate = {"process": inputs["process"], "quantity": inputs["quantity"],
                        "unit_cost_usd": routes[0]["unit_cost_usd"], "engine_version": snapshot["engine_version"],
                        "calculated_at": decision.created_at, "exclusions": routes[0].get("exclusions") or []}
    latest = {e.seat: e for e in events}
    accepted: set[int] = set()
    review_deadlines = []
    missing_seats = []
    for seat in SEATS:
        event = latest.get(seat)
        if event and event.action == "approve":
            reviewer = live.get(event.grant_id)
            if event.valid_until and event.valid_until <= now():
                expired = True
                issues["expired"] = f"{seat} approval expired"
            elif (not reviewer or reviewer.usage_id != item["id"] or reviewer.actor != event.actor
                  or reviewer.seat != seat or reviewer.until <= now()):
                issues["authority"] = f"{seat} authority ended"
            elif event.actor in accepted or event.actor in (item["owner"], item["author"], decision.author):
                issues["authority"] = f"{seat} needs an independent reviewer"
            else:
                accepted.add(event.actor)
                review_deadlines.append(min(reviewer.until, event.valid_until or reviewer.until))
                continue
        elif event:
            issues["withdrawn" if event.action == "withdraw" else "rejected"] = f"{seat} review {'withdrawn' if event.action == 'withdraw' else 'rejected'}"
        missing_seats.append(seat)
    if missing_seats:
        issues["approval"] = "Missing approval from " + ", ".join(missing_seats)
    reasons = list(issues.values())
    status = "superseded" if stale else "expired" if expired else "blocked" if reasons else "reviewed"
    return {"id": decision.id, "snapshot_hash": decision.snapshot_hash, "snapshot": snapshot,
            "review_change_at": min(review_deadlines, default=None),
            "author": decision.author, "created_at": decision.created_at, "version": decision.version,
            "reason_code": next(iter(issues), "reviewed"), "status": status, "missing_seats": missing_seats, "blockers": reasons, "release_ready": not reasons,
            "quality": quality, "estimate": None if stale or expired else estimate,
            **({"historical_estimate": estimate} if history is not None else {}),
            "reviews": [_review_data(e) for e in events]}


async def _decisions(session: AsyncSession, org: str, items: dict[str, dict], *, history: dict[int, dict] | None = None,
                     decision_id: str | None = None, lock: bool = False) -> dict[str, list[dict]]:
    if not items:
        return {}
    query = select(DecisionUsage).where(DecisionUsage.org_id == org, DecisionUsage.usage_id.in_(items.keys()))
    if decision_id is not None:
        query = query.where(DecisionUsage.id == decision_id)
    elif history is None:
        query = query.where(DecisionUsage.superseded_at.is_(None))
    rows = list(await session.scalars(query.order_by(DecisionUsage.created_at.desc())))
    if not rows:
        return {}
    events: dict[str, list[UsageReview]] = {}
    review_rows = await session.scalars(select(UsageReview).where(
        UsageReview.org_id == org, UsageReview.decision_id.in_([d.id for d in rows])).order_by(UsageReview.sequence))
    for review in review_rows:
        events.setdefault(review.decision_id, []).append(review)
    rules = await governance(session, org)
    incident = rules.pop("incident_hold")
    live = await _live_reviewers(session, org, list(items), rules, lock=lock)
    quality = await release_assessments(session, {d.usage_id: items[d.usage_id] for d in rows}, lock=lock)
    results: dict[str, list[dict]] = {}
    for d in rows:
        results.setdefault(d.usage_id, []).append(_evaluate(
            items[d.usage_id], d, events.get(d.id, []), live, rules, incident, quality[d.usage_id], history=history))
    return results


async def decision_detail(session: AsyncSession, item: dict, decision_id: str, *, lock: bool = False) -> dict:
    decisions = await _decisions(session, item["org_id"], {item["id"]: item}, decision_id=decision_id, lock=lock)
    if not decisions:
        raise missing()
    return decisions[item["id"]][0]


async def review(session: AsyncSession, ctx: OrgAuthContext, usage_id: str, decision_id: str, body: dict) -> dict:
    cmd, replay = await command(session, ctx, "review", body, usage_id + decision_id)
    seat = body["seat"]
    item = await require_usage(session, ctx, usage_id, seat, None if replay else body["expected_version"], lock=True)
    rules = await governance(session, item["org_id"])
    held = rules.pop("incident_hold")
    if held and body["action"] != "withdraw":
        raise HTTPException(409, "Incident hold active")
    decision = await decision_detail(session, item, decision_id, lock=True)
    if replay:
        return {"withdrawn": True} if held else decision
    if decision["snapshot_hash"] != body["snapshot_hash"] or decision["status"] == "superseded":
        raise HTTPException(409, "Snapshot changed. Review the current decision.")
    if decision["snapshot"]["reference_only"]:
        raise HTTPException(409, "Cannot sign a legacy reference")
    if body["action"] == "approve":
        reason = _quality_hold(decision["snapshot"], decision["quality"])
        if reason:
            raise HTTPException(409, reason)
    prior = {r["seat"]: r for r in decision["reviews"]}
    previous = prior.get(seat)
    actor = ctx.user_id
    grant = (await permitted(session, ctx, usage_id=usage_id)).get(usage_id, {}).get(seat)
    if not grant:
        raise HTTPException(403, "Delegation ended")
    if body["action"] == "withdraw":
        if not previous or previous["actor"] != actor or previous["action"] == "withdraw":
            raise HTTPException(403, "Only the active reviewer can withdraw")
        if previous["grant_id"] != grant.id:
            raise HTTPException(409, "A new delegation cannot withdraw an earlier delegation's review.")
    else:
        editor = await session.scalar(select(UsageRequirements.author).filter_by(
            org_id=cmd.org_id, usage_id=usage_id, author=actor))
        if editor or actor in (item["owner"], decision["author"]) or any(
                r["actor"] == actor and r["action"] == "approve" for s, r in prior.items() if s != seat):
            raise HTTPException(403, "Reviewers must be independent of authors and other seats")
    if body.get("expected_grant_id"):
        if (body["expected_grant_id"] != grant.id or
                body.get("expected_review_id") != (previous["id"] if previous else None)):
            raise HTTPException(409, "The seat or its review changed. Reopen the decision.")
    elif previous:
        first_withdrawal = body["action"] == "withdraw" and sum(r["seat"] == seat for r in decision["reviews"]) == 1
        expired = previous["valid_until"] and previous["valid_until"] <= now()
        if previous["grant_id"] != grant.id or not (first_withdrawal or expired or previous["action"] == "withdraw"):
            raise HTTPException(409, "Review the latest delegation and signature before changing this seat.")
    if body["action"] != "withdraw":
        if rules != decision["snapshot"].get("review_policy"):
            raise HTTPException(409, "Review policy changed or incident hold active")
        if not grant.expires_at or grant.expires_at - grant.valid_from > timedelta(days=rules["max_delegation_days"]):
            raise HTTPException(403, "This delegation exceeds the current review policy")
        if seat in rules["admin_seats"] and ctx.org_role != "admin":
            raise HTTPException(403, "This seat requires an administrator")
        if rules["separate_grantor"] and grant.grantor in (actor, item["owner"], decision["author"], item["author"]):
            raise HTTPException(403, "Grantor must be independent")
    until = datetime.fromisoformat(body["valid_until"]) if body.get("valid_until") else None
    if body["action"] == "approve" and rules["max_approval_days"]:
        if not until or until > now() + timedelta(days=rules["max_approval_days"]):
            raise HTTPException(422, "Approval exceeds the configured period")
    if body.get("exception_scope") and not until:
        raise HTTPException(422, "An exception must expire")
    if until and (until <= now() or (grant.expires_at and until > grant.expires_at)):
        raise HTTPException(422, "Review period is outside this delegation")
    event = UsageReview(id=str(ULID()), org_id=cmd.org_id, usage_id=usage_id, decision_id=decision_id,
                        seat=seat, sequence=len(decision["reviews"]) + 1, actor=actor, grant_id=grant.id,
                        action=body["action"], snapshot_hash=body["snapshot_hash"], reason=body["reason"],
                        exception_scope=body.get("exception_scope"), valid_until=until)
    session.add(event)
    await record(session, cmd, usage_id, item["version"], event.id)
    if event.action == "approve":
        from src.jobs.release_tasks import schedule_watch

        await schedule_watch(session, cmd.org_id, usage_id)
    result = await decision_detail(session, item, decision_id)
    if event.action in ("reject", "withdraw"):
        await alert_owner(session, cmd.org_id, usage_id, cmd.actor, item["version"])
    elif result["release_ready"]:
        from src.services.notification_service import resolve_by_source

        await resolve_by_source(session, org_id=cmd.org_id, source_type="usage", source_id=usage_id, kind="usage.review")
    return {"withdrawn": True} if held else result


async def require_release(session: AsyncSession, ctx: OrgAuthContext, usage_id: str,
                          decision_id: str, snapshot_hash: str) -> dict:
    """Buyer authority only. The supplier service also verifies facility and named recipient."""
    if os.getenv("USAGE_WRITES_FROZEN") == "1":
        raise HTTPException(503, "Controlled releases are paused during recovery")
    item = await require_usage(session, ctx, usage_id, "release", lock=True)
    result = await decision_detail(session, item, decision_id, lock=True)
    if not result["release_ready"] or result["snapshot_hash"] != snapshot_hash:
        raise HTTPException(409, "Decision needs a current, independently approved snapshot")
    if result["snapshot"]["review_policy"]["separate_releaser"]:
        excluded = {item["owner"], item["author"], result["author"]} | {r["actor"] for r in result["reviews"]}
        editor = await session.scalar(select(UsageRequirements.author).filter_by(
            org_id=item["org_id"], usage_id=usage_id, author=ctx.user_id))
        if editor or ctx.user_id in excluded:
            raise HTTPException(403, "Release requires an independent person")
    await authorized_event(session, item["org_id"], ctx.user_id, "usage.release_authorized",
                           usage_id, revision=item["version"])
    return {**result, "usage": item}


def _queue_item(item: dict, decision: dict | None) -> dict:
    reasons = decision["blockers"] if decision else ["Run a scoped cost decision"]
    status = decision["status"] if decision else "draft"
    code = decision["reason_code"] if decision else "draft"
    if not item["active"]:
        reasons, status, code = ["Usage outside its effective period"], "expired", "expired"
    actions = item["permissions"]
    next_action = "Contact owner"
    if decision and status == "reviewed" and "release" in actions:
        next_action = "Check supplier eligibility"
    elif code == "quality" and decision:
        next_action = "Resolve quality hold" if decision["quality"]["blocked"] else "Rerun after quality change"
    elif decision and status == "blocked" and any(seat in actions for seat in decision["missing_seats"]):
        next_action = "Review decision"
    elif "write" in actions and item["active"]:
        next_action = "Run decision" if not decision or status == "superseded" else "Review requirements"
    estimate = decision.get("estimate") if decision else None
    return {**item, "decision": decision, "blockers": reasons, "status": status,
            "estimate": estimate, "currency": "USD" if estimate else None,
            "price_basis": "per part at the requested quantity" if estimate else None,
            "price_reason": None if estimate else reasons[0],
            "reason_code": code, "reason": reasons[0] if reasons else "Internal reviews complete", "next_action": next_action}


async def detail(session: AsyncSession, ctx: OrgAuthContext, usage_id: str) -> dict:
    item = await require_usage(session, ctx, usage_id)
    results = await _decisions(session, item["org_id"], {usage_id: item})
    if any(seat in item["permissions"] for seat in SEATS):
        grants = (await permitted(session, ctx, usage_id=usage_id)).get(usage_id, {})
        item["review_authority"] = {
            seat: {"id": grants[seat].id, "expires_at": grants[seat].expires_at}
            for seat in SEATS if seat in grants and seat in item["permissions"]
        }
    return _queue_item(item, results.get(usage_id, [None])[0])


def _summary(item: dict, decision: dict | None):
    row = _queue_item(item, decision)
    if decision:
        row["decision"] = {k: v for k, v in decision.items() if k not in ("snapshot", "reviews")}
    return row


async def queue(session: AsyncSession, ctx: OrgAuthContext, *, filters: dict, offset: int, limit: int) -> dict:
    if not ctx.org_id:
        return {"items": [], "count": 0}
    permissions = await queue_permissions(session, ctx, filters.get("role"))
    revision = current_requirements()
    query = (usage_rows(ctx.org_id, revision).join(permissions, true())
             .add_columns(permissions.c.permissions, permissions.c.permissions_change_at))
    if filters.get("selection"):
        query = query.where(PartUsage.id.in_(filters["selection"]))
    for field in ("mesh_hash", "program", "site", "owner"):
        if filters.get(field) is not None:
            query = query.where(getattr(PartUsage, field) == filters[field])
    if filters.get("due_before"):
        query = query.where(revision.document["due_date"].astext <= filters["due_before"].isoformat())
    order = (revision.created_at.desc(), PartUsage.id)
    status, reason = filters.get("status"), filters.get("reason")
    requested = {s for s in (status, reason) if s}
    calculated = (select(DecisionUsage.id).where(
        DecisionUsage.org_id == ctx.org_id, DecisionUsage.usage_id == PartUsage.id,
        DecisionUsage.superseded_at.is_(None),
    ).correlate(PartUsage).exists())
    if "draft" in requested:
        if requested != {"draft"}:
            return {"items": [], "count": 0}
        query = query.where(effective_usage(revision), ~calculated)
    if not requested or requested == {"draft"}:
        page = query.add_columns(func.count().over().label("total")).order_by(*order).offset(offset).limit(limit)
        rows = (await session.execute(page)).all()
        if not rows:
            count = await session.scalar(select(func.count()).select_from(query.subquery())) if offset else 0
            return {"items": [], "count": count}
        items = {r[0].id: usage_data(r, r.permissions) for r in rows}
        latest = {} if requested else await _decisions(session, ctx.org_id, items)
        return {"items": [_summary(row, latest.get(uid, [None])[0]) for uid, row in items.items()],
                "count": rows[0].total}

    # A decision may lose authority or quality evidence after it was signed.
    # Evaluate current outcomes in bounded batches before counting matches.
    if requested != {"expired"}:
        query = query.where(calculated)
    visible = []
    count = 0
    rows = await session.stream(query.order_by(*order).execution_options(yield_per=200))
    try:
        async for chunk in rows.partitions():
            items = {r[0].id: usage_data(r, r.permissions) for r in chunk}
            results = await _decisions(session, ctx.org_id, items)
            for uid, item in items.items():
                row = _summary(item, results.get(uid, [None])[0])
                if (status and row["status"] != status) or (reason and row["reason_code"] != reason):
                    continue
                if offset <= count < offset + limit:
                    visible.append(row)
                count += 1
    finally:
        await rows.close()
    return {"items": visible, "count": count}


async def history(session: AsyncSession, ctx: OrgAuthContext, usage_id: str) -> dict:
    item = await require_usage(session, ctx, usage_id)
    rows = await session.scalars(select(UsageRequirements).filter_by(
        org_id=ctx.org_id, usage_id=usage_id).order_by(UsageRequirements.version.desc()))
    versions = [{"version": r.version, "requirements": r.document, "requirements_hash": r.digest,
                 "author": r.author, "created_at": r.created_at} for r in rows]
    results = await _decisions(session, item["org_id"], {usage_id: item},
                               history={r["version"]: r for r in versions})
    grants = []
    if "admin" in item["permissions"]:
        grants = [grant_data(g) for g in await session.scalars(select(UsageGrant).filter_by(
            org_id=ctx.org_id, usage_id=usage_id).order_by(UsageGrant.created_at))]
    return {"requirements": versions, "decisions": results.get(usage_id, []), "grants": grants}
