"""Inspection and certificate reviews. A lot decision cannot authorize an order or a release."""

from datetime import date, timedelta
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)
from sqlalchemy import and_, select
from ulid import ULID

from src.db.imports import ImportBatch, ImportRow, Publication, SourceEvent, SourceHead
from src.db.quality import QualityEvent
from src.imports.contracts import effective
from src.imports.quality import quality_holds, review_current
from src.planning.common import digest
from src.services.audit_service import append_audit_entry
from src.services.usage_access import lock_key, missing, now, permitted, require_usage

Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180, pattern=r"^[^\x00-\x1f]+$")
]
Reason = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000, pattern=r"^[^\x00-\x1f]+$")
]
Positive = Annotated[int, Field(strict=True, ge=1, le=2147483647)]
Measurement = Annotated[str, StringConstraints(pattern=r"^-?\d{1,12}(\.\d{1,9})?$")]


def _day(value):
    if not isinstance(value, str) or len(value) != 10 or date.fromisoformat(value).isoformat() != value:
        raise ValueError("Use an ISO calendar date.")
    return value


CalendarDate = Annotated[date, BeforeValidator(_day)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Open(Input):
    command_id: Name
    usage_id: Name
    usage_version: Positive
    lot: Name
    specification: Name
    quantity: Positive
    reason: Reason


class Certificate(Input):
    reference: Name
    issuer: Name
    sha256: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
    lot: Name
    site: Name
    quantity: Positive
    specification: Name
    issued: CalendarDate
    expires: CalendarDate
    inspection_plan: Name
    inspected: CalendarDate
    characteristic: Name
    samples: Positive
    unit: Name
    measured: Measurement
    lower: Measurement
    upper: Measurement
    first_article: Literal["pass", "fail", "missing"]

    @model_validator(mode="after")
    def sensible_ranges(self):
        if self.issued > self.expires or Decimal(self.lower) > Decimal(self.upper):
            raise ValueError("Check the effective dates and measurement limits.")
        return self


class Change(Input):
    command_id: Name
    expected_version: Positive
    reason: Reason
    action: Literal["replacement", "certificate", "exception", "accept", "reject"]
    certificate: Certificate | None = None
    quantity: Positive | None = None
    expires: CalendarDate | None = None

    @model_validator(mode="after")
    def payload(self):
        if (self.action == "certificate") != (self.certificate is not None):
            raise ValueError("Attach the certificate only when submitting evidence.")
        if (self.action == "exception") != (self.quantity is not None) or (self.action == "exception") != (
            self.expires is not None
        ):
            raise ValueError("Only an exception needs a quantity and an expiry date.")
        return self


def _named(ctx):
    if ctx.api_key_id or ctx.is_superadmin:
        raise HTTPException(403, "Use a named member with a quality or editing assignment")


def _allowed(usage):
    if not {"quality", "write"}.intersection(usage["permissions"]):
        raise missing()


def _scope(usage, cmd):
    maximum = usage["requirements"].get("quantity")
    if type(maximum) is not int or cmd.quantity > maximum:
        raise HTTPException(422, "Enter a quantity within the current requirements")
    return {
        "site": usage["site"],
        "revision": usage["design"]["revision"],
        "part": usage["design"]["part_number"],
        "requirements_hash": usage["requirements_hash"],
        "duty": usage["duty"],
        "process": usage["requirements"].get("process"),
        "lot": cmd.lot,
        "specification": cmd.specification,
        "quantity": cmd.quantity,
    }


async def _inspection(session, ctx, usage, scope):
    h, p, e, r = SourceHead, Publication, SourceEvent, ImportRow
    rows = await session.execute(
        select(
            r.normalized,
            r.digest,
            ImportBatch.as_of,
            ImportBatch.settings["freshness_hours"].as_integer(),
            ImportBatch.settings["quality_reviews"][usage["id"]],
        )
        .join_from(r, e, and_(r.org_id == e.org_id, r.batch_id == e.batch_id, r.row_no == e.row_no))
        .join_from(
            e,
            p,
            and_(
                e.org_id == p.org_id, e.source == p.source, e.source_key == p.source_key, e.revision == p.revision
            ),
        )
        .join_from(p, h, and_(p.org_id == h.org_id, p.batch_id == h.batch_id, p.source == h.source))
        .join_from(h, ImportBatch, and_(h.org_id == ImportBatch.org_id, h.batch_id == ImportBatch.id))
        .where(
            h.org_id == ctx.org_id,
            h.source == "quality",
            r.normalized["usage_id"].astext == usage["id"],
            r.normalized["lot"].astext == scope["lot"],
        )
        .order_by(r.digest)
        .limit(101)
    )
    evidence = []
    items = rows.all()
    review = items[0][4] if items else None
    live = await review_current(session, ctx, usage["id"], review)
    instant = now()
    held = not live or bool(
        quality_holds([item[0] for item in items], instant, authorized=live and bool(review))
    )
    for row, fingerprint, as_of, hours, _ in items:
        current = (
            as_of >= instant - timedelta(hours=hours)
            and int(row["usage_version"]) == usage["version"]
            and row["site_id"] == scope["site"]
            and row["drawing"] == scope["revision"]
            and row["part_id"] == scope["part"]
            and effective(row, instant)
        )
        if not current:
            held = True
        evidence.append(
            {
                "sha256": fingerprint,
                "current": current,
                **({"review_sha256": digest(review)} if review else {}),
                **{
                    k: row.get(k)
                    for k in (
                        "inspection_plan",
                        "characteristic",
                        "sample_count",
                        "unit",
                        "result",
                        "first_article",
                        "disposition",
                        "certificate",
                    )
                },
            }
        )
    return {"inspections": evidence[:100], "held": held or len(evidence) > 100, "truncated": len(evidence) > 100}


def _failures(scope, cert, today):
    errors = []
    for field in ("site", "lot", "specification", "quantity"):
        if cert[field] != scope[field]:
            errors.append("Certificate " + field + " differs from the requested scope.")
    if date.fromisoformat(cert["issued"]) > today:
        errors.append("Certificate not yet effective.")
    if date.fromisoformat(cert["expires"]) < today:
        errors.append("Certificate expired.")
    if date.fromisoformat(cert["inspected"]) > today or cert["samples"] > scope["quantity"]:
        errors.append("Check inspection date and sample quantity.")
    if not Decimal(cert["lower"]) <= Decimal(cert["measured"]) <= Decimal(cert["upper"]):
        errors.append("Measurement outside the declared limits.")
    if cert["first_article"] != "pass":
        errors.append("First article missing or failed.")
    return errors


async def _review_current(session, ctx, event):
    reviewer = ctx.model_copy(update={"user_id": event.actor_id, "api_key_id": 0, "is_superadmin": False})
    try:
        grants = (await permitted(session, reviewer, usage_id=event.usage_id)).get(event.usage_id, {})
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        return False
    return all(k in grants and grants[k].created_at <= event.recorded_at for k in ("read", "quality"))


async def _describe(session, ctx, event, usage):
    snapshot = event.snapshot
    scope = snapshot["scope"]
    now_day = now().date()
    certificate = snapshot["certificate"]
    exception = snapshot["exception"]
    decision = snapshot.get("decision")
    live = await _inspection(session, ctx, usage, scope)
    stale = (
        not usage["active"]
        or event.usage_version != usage["version"]
        or scope["requirements_hash"] != usage["requirements_hash"]
    )
    errors = []
    if stale:
        errors.append(
            "Requirements changed or the usage is no longer active. Open a case on the current revision."
        )
    if live["held"]:
        errors.append("An imported inspection has a hold, changed scope, expired evidence or incomplete coverage.")
    if snapshot.get("inspection_digest") and snapshot["inspection_digest"] != digest(live):
        errors.append("Imported inspection evidence changed. Submit a fresh review request.")
    if certificate:
        errors.extend(_failures(scope, certificate, now_day))
    if exception and date.fromisoformat(exception["expires"]) < now_day:
        errors.append("Exception expired.")
    if decision == "reject":
        errors.append("Quality rejected the submission.")
    if decision == "accept" and not await _review_current(session, ctx, event):
        errors.append("Quality reviewer access changed. Submit a fresh review request.")
    pending = not decision and snapshot["action"] in ("exception", "certificate")
    independent = ctx.user_id not in (snapshot["requester"], snapshot["submitted_by"], usage["author"])
    can_review = pending and independent and "quality" in usage["permissions"] and not stale
    if stale:
        status = "stale"
    elif errors:
        status = "held"
    elif pending:
        status = "pending"
        errors.append("Awaiting an independent quality review.")
    elif decision == "accept":
        status = "exception" if exception else "current"
    else:
        status = "missing"
        errors.append("Replacement certificate required.")
    return {
        "id": event.case_id,
        "usage_id": event.usage_id,
        "usage_version": event.usage_version,
        "version": event.version,
        "recorded_at": event.recorded_at,
        "status": status,
        "reasons": errors,
        "scope": scope,
        "certificate": certificate,
        "exception": exception,
        "decision": decision,
        "reason": snapshot["reason"],
        "submission_reason": snapshot["submission_reason"],
        "inspection": live,
        "eligible": status == "current",
        "release_authorized": False,
        "can_edit": not stale and "write" in usage["permissions"],
        "can_review": can_review,
        "can_accept": can_review and status == "pending",
        "can_request_exception": not stale and not certificate and not live["held"],
    }


async def _latest(session, org, cid):
    row = await session.scalar(
        select(QualityEvent).filter_by(org_id=org, case_id=cid).order_by(QualityEvent.version.desc()).limit(1)
    )
    if not row:
        raise missing()
    return row


async def detail(session, ctx, cid):
    _named(ctx)
    event = await _latest(session, ctx.org_id, cid)
    usage = await require_usage(session, ctx, event.usage_id)
    _allowed(usage)
    record = await _describe(session, ctx, event, usage)
    events = await session.scalars(
        select(QualityEvent)
        .filter_by(org_id=ctx.org_id, case_id=cid)
        .order_by(QualityEvent.version.desc())
        .limit(50)
    )
    record["history"] = [
        {
            "version": item.version,
            "action": item.snapshot["action"],
            "reason": item.snapshot["reason"],
            "recorded_at": item.recorded_at,
            "actor": item.actor_id,
            "snapshot_sha256": digest(item.snapshot),
        }
        for item in events
    ]
    return record


def _heads(org, ids):
    e = QualityEvent
    return (
        select(e)
        .where(e.org_id == org, e.usage_id.in_(ids))
        .distinct(e.case_id)
        .order_by(e.case_id.desc(), e.version.desc())
    )


async def cases(session, ctx, offset, limit, eligible):
    _named(ctx)
    grants = await permitted(session, ctx)
    ids = [key for key, rights in grants.items() if "quality" in rights or "write" in rights]
    rows = list(await session.scalars(_heads(ctx.org_id, ids).offset(offset).limit(limit + 1)))
    cache = {}
    items = []
    for event in rows[:limit]:
        key = event.usage_id
        if key not in cache:
            cache[key] = await require_usage(session, ctx, key)
            _allowed(cache[key])
        result = await _describe(session, ctx, event, cache[key])
        if not eligible or result["eligible"]:
            items.append(
                {k: result[k] for k in ("id", "usage_id", "scope", "status", "eligible", "version", "recorded_at")}
            )
    return {"cases": items, "next_offset": offset + limit if len(rows) > limit else None}


async def _command(session, ctx, body, route):
    _named(ctx)
    await lock_key(session, "import-source", ctx.org_id, "quality")
    key = digest([ctx.user_id, body.command_id])
    fingerprint = digest([route, body.model_dump(mode="json")])
    row = await session.scalar(select(QualityEvent).filter_by(org_id=ctx.org_id, command_key=key))
    if row and (row.fingerprint != fingerprint or (route != "open" and route != row.case_id)):
        raise HTTPException(409, "Command ID was already used")
    return key, fingerprint, row


async def _record(session, ctx, usage, cid, version, key, fingerprint, snapshot):
    event = QualityEvent(
        org_id=ctx.org_id,
        case_id=cid,
        version=version,
        usage_id=usage["id"],
        usage_version=usage["version"],
        lot=snapshot["scope"]["lot"],
        command_key=key,
        fingerprint=fingerprint,
        snapshot=snapshot,
        actor_id=ctx.user_id,
        recorded_at=now(),
    )
    session.add(event)
    await session.flush()
    await append_audit_entry(
        session,
        ctx.user_id,
        "quality." + snapshot["action"],
        "quality_case",
        cid,
        {"version": version, "snapshot_sha256": digest(snapshot)},
        org_id=ctx.org_id,
    )
    return await detail(session, ctx, cid)


async def create(session, ctx, body: Open):
    key, fingerprint, prior = await _command(session, ctx, body, "open")
    usage = await require_usage(session, ctx, body.usage_id, "write", body.usage_version, lock=True)
    if prior:
        return await detail(session, ctx, prior.case_id)
    existing = await session.scalar(
        select(QualityEvent.case_id).filter_by(
            org_id=ctx.org_id, usage_id=body.usage_id, usage_version=body.usage_version, lot=body.lot, version=1
        )
    )
    if existing:
        raise HTTPException(409, "This lot already has a quality record for the requested revision")
    state = {
        "scope": _scope(usage, body),
        "action": "replacement",
        "certificate": None,
        "exception": None,
        "requester": ctx.user_id,
        "submitted_by": ctx.user_id,
        "submission_reason": body.reason,
        "reason": body.reason,
    }
    return await _record(session, ctx, usage, str(ULID()), 1, key, fingerprint, state)


async def change(session, ctx, cid, body: Change):
    key, fingerprint, prior = await _command(session, ctx, body, cid)
    event = await _latest(session, ctx.org_id, cid)
    reviewing = body.action in ("accept", "reject")
    usage = await require_usage(
        session, ctx, event.usage_id, "quality" if reviewing else "write", event.usage_version, lock=True
    )
    if prior:
        return await detail(session, ctx, cid)
    if event.version != body.expected_version:
        raise HTTPException(409, "Quality record changed. Reload before saving.")
    current = await _describe(session, ctx, event, usage)
    state = {**event.snapshot, "action": body.action, "reason": body.reason}
    if reviewing:
        if not current["can_review"]:
            raise HTTPException(403, "An independent assigned quality reviewer is required")
        if body.action == "accept" and not current["can_accept"]:
            raise HTTPException(409, "Resolve the inspection or evidence hold before accepting")
        state["decision"] = body.action
    else:
        state.update(
            decision=None,
            submitted_by=ctx.user_id,
            submission_reason=body.reason,
            inspection_digest=digest(current["inspection"]),
            exception=None,
        )
        if body.certificate:
            state["certificate"] = body.certificate.model_dump(mode="json")
        elif body.action == "exception":
            if not current["can_request_exception"]:
                raise HTTPException(409, "A lot with submitted evidence or an inspection hold cannot be waived")
            today = now().date()
            if (
                not body.quantity
                or body.quantity > state["scope"]["quantity"]
                or not body.expires
                or not today <= body.expires <= today + timedelta(days=30)
            ):
                raise HTTPException(422, "Restrict the exception to this lot quantity and the next 30 days")
            state["exception"] = {"quantity": body.quantity, "expires": body.expires.isoformat()}
    return await _record(session, ctx, usage, cid, event.version + 1, key, fingerprint, state)


async def planning_hold(session, ctx, usage):
    """For an authorized use, expose a digest and aggregate hold without certificate details."""
    query = _heads(ctx.org_id, [usage["id"]]).limit(51)
    events = list(await session.scalars(query))
    if not events:
        return None
    latest = {}
    for event in events:
        if event.lot not in latest or latest[event.lot].usage_version < event.usage_version:
            latest[event.lot] = event
    states = []
    for event in latest.values():
        record = await _describe(session, ctx, event, usage)
        states.append([event.case_id, event.version, record["status"]])
    held = len(events) > 50 or any(status != "current" for _, _, status in states)
    return {"source": "quality_cases", "snapshot_hash": digest(sorted(states)), "current": not held, "held": held}
