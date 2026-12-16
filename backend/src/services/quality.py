"""Inspection and certificate reviews. A lot decision cannot authorize an order or a release."""

from collections import defaultdict
from datetime import UTC, date, timedelta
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
from sqlalchemy import and_, func, select, tuple_
from sqlalchemy.orm import aliased
from ulid import ULID

from src.db.imports import ImportBatch, ImportRow, Publication, SourceEvent, SourceHead
from src.db.models import Membership, User
from src.db.quality import QualityEvent
from src.db.usages import PartUsage, UsageGrant
from src.imports.contracts import effective
from src.imports.parse import amount
from src.imports.practice import is_example, local_signing_key
from src.imports.quality import quality_holds
from src.imports.reconcile import row_digest
from src.planning.common import digest
from src.services.audit_service import append_audit_entry
from src.services.usage_access import (
    live_grants,
    lock_key,
    missing,
    now,
    permitted,
    require_usage,
    usage_data,
    usage_rows,
)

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
    spec = usage["requirements"].get("quality")
    if (
        spec
        and spec["lot"] == cmd.lot
        and (cmd.quantity != maximum or cmd.specification != spec["specification"])
    ):
        raise HTTPException(422, "Use the declared specification and full required quantity for this lot.")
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


def _seal(event):
    return digest(
        [
            event.org_id,
            event.case_id,
            event.version,
            event.usage_id,
            event.usage_version,
            event.lot,
            event.actor_id,
            event.recorded_at.astimezone(UTC).isoformat(),
            event.command_key,
            event.fingerprint,
            {k: v for k, v in event.snapshot.items() if k != "seal"},
        ]
    )


async def _grants(session, org, reviewers, *, lock=False):
    """Resolve only named reviewers, retaining an action only when exactly one live grant exists."""
    if not reviewers:
        return {}
    query = (
        select(UsageGrant, Membership.org_role)
        .join(
            Membership,
            and_(
                Membership.id == UsageGrant.membership_id,
                Membership.user_id == UsageGrant.user_id,
                Membership.org_id == UsageGrant.org_id,
            ),
        )
        .join(User, User.id == Membership.user_id)
        .where(
            UsageGrant.org_id == org,
            UsageGrant.api_key_id == 0,
            *live_grants(now()),
            tuple_(UsageGrant.usage_id, UsageGrant.user_id).in_(reviewers),
            Membership.org_role.in_(("admin", "member")),
            User.role.in_(("admin", "analyst")),
            User.is_active.is_(True),
        )
    )
    if lock:
        query = query.with_for_update(read=True)
    rows = defaultdict(list)
    for grant, role in await session.execute(query):
        rows[grant.usage_id, grant.user_id, grant.action].append((grant, role))
    return {key: entries[0] for key, entries in rows.items() if len(entries) == 1}


def _authorization(grants, usage_id, actor, *, administrator=False):
    actions = ("read", "write", "quality") if administrator else ("read", "quality")
    current = []
    for action in actions:
        entry = grants.get((usage_id, actor, action))
        if not entry or administrator and entry[1] != "admin":
            return []
        current.append(entry[0].id)
    return current


def _reviewer(binding):
    if isinstance(binding, dict) and type(binding.get("reviewer")) is int:
        return binding["reviewer"]
    return None


def _imports_held(items, grants, usage_id, instant):
    """Only an exact, live deviation can cover its own inspected revision."""
    digests = {item.normalized["source_key"]: item.digest for item in items}
    deviations = set()
    for item in items:
        row, binding = item.normalized, item.approval
        if row.get("usage_id") != usage_id or item.digest != row_digest(row):
            return True
        if binding == {"sha256": item.digest}:
            continue
        reviewer = _reviewer(binding)
        if reviewer is None or binding.get("sha256") != item.digest:
            return True
        current = _authorization(grants, usage_id, reviewer, administrator=True)
        if not current or binding.get("grants") != current:
            return True
        if row["kind"] == "deviation":
            parent = digests.get(row["parent_key"])
            if not parent or binding.get("parent_sha256") != parent:
                return True
            deviations.add(row["source_key"])
    return bool(quality_holds([item.normalized for item in items], instant, authorized=deviations))


async def planning_inspections_held(session, org, usage_id, items, instant):
    reviewers = {(usage_id, actor) for item in items if (actor := _reviewer(item.approval)) is not None}
    return _imports_held(items, await _grants(session, org, reviewers), usage_id, instant)


async def _evidence(session, org, events, *, lock=False):
    """Resolve live inspection and authority once per page, including the 101st row as a hold."""
    if not events:
        return {}, {}
    h, p, e, r = SourceHead, Publication, SourceEvent, ImportRow
    # An unchanged inspection can refer to an event from an earlier source file.
    original = aliased(ImportBatch)
    uid, lot = r.normalized["usage_id"].astext, r.normalized["lot"].astext
    ranked = (
        select(
            r.normalized,
            r.digest,
            ImportBatch.as_of,
            ImportBatch.cursor,
            ImportBatch.settings["training"].as_boolean().label("training"),
            original.cursor.label("event_cursor"),
            original.settings["training"].as_boolean().label("event_training"),
            ImportBatch.settings["freshness_hours"].as_integer().label("hours"),
            ImportBatch.settings["quality_rows"][r.source_key].label("approval"),
            func.row_number().over(partition_by=(uid, lot), order_by=r.digest).label("number"),
        )
        .join_from(r, e, and_(r.org_id == e.org_id, r.batch_id == e.batch_id, r.row_no == e.row_no))
        .join_from(r, original, and_(r.org_id == original.org_id, r.batch_id == original.id))
        .join_from(
            e,
            p,
            and_(
                e.org_id == p.org_id,
                e.source == p.source,
                e.source_key == p.source_key,
                e.revision == p.revision,
            ),
        )
        .join_from(p, h, and_(p.org_id == h.org_id, p.batch_id == h.batch_id, p.source == h.source))
        .join_from(h, ImportBatch, and_(h.org_id == ImportBatch.org_id, h.batch_id == ImportBatch.id))
        .where(
            h.org_id == org,
            h.source == "quality",
            tuple_(uid, lot).in_({(event.usage_id, event.lot) for event in events}),
        )
        .subquery()
    )
    rows = defaultdict(list)
    reviewers = {
        (event.usage_id, event.actor_id) for event in events if event.snapshot.get("decision") == "accept"
    }
    for entry in await session.execute(
        select(ranked).where(ranked.c.number <= 101).order_by(ranked.c.digest)
    ):
        row = entry.normalized
        key = row["usage_id"], row["lot"]
        if (actor := _reviewer(entry.approval)) is not None:
            reviewers.add((key[0], actor))
        rows[key].append(entry)
    return rows, await _grants(session, org, reviewers, lock=lock)


def _samples_in_scope(row, quantity):
    # Different characteristics may use the same pieces from this lot.
    if row["kind"] != "inspection":
        return True
    try:
        return amount(row.get("sample_count"), whole=True, positive=True) <= quantity
    except ValueError:
        return False


def _inspection(items, grants, usage, scope):
    training = any(
        is_example(item.cursor, item.training) or is_example(item.event_cursor, item.event_training)
        for item in items
    )
    allowed = not training or local_signing_key() is not None
    instant = now()
    held = _imports_held(items, grants, usage["id"], instant)
    evidence = []
    invalid_samples = False
    for item in items:
        row = item.normalized
        samples_in_scope = _samples_in_scope(row, scope["quantity"])
        if not samples_in_scope:
            invalid_samples = True
        current = (
            allowed
            and samples_in_scope
            and item.digest == row_digest(row)
            and item.as_of >= instant - timedelta(hours=item.hours)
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
                "sha256": item.digest,
                "current": current,
                **({"review_sha256": digest(item.approval)} if _reviewer(item.approval) is not None else {}),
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
    return {
        **({"training": True} if training else {}),
        **({"invalid_samples": True} if invalid_samples else {}),
        "inspections": evidence[:100],
        "held": held or len(evidence) > 100,
        "truncated": len(evidence) > 100,
    }


def _failures(scope, cert, today):
    errors = []
    for field in ("site", "lot", "specification", "quantity"):
        if cert[field] != scope[field]:
            errors.append("Certificate " + field + " differs from the requested scope.")
    issued = date.fromisoformat(cert["issued"])
    inspected = date.fromisoformat(cert["inspected"])
    if issued > today:
        errors.append("Certificate not yet effective.")
    if date.fromisoformat(cert["expires"]) < today:
        errors.append("Certificate expired.")
    if inspected > issued:
        errors.append("Inspection date is after the certificate issue date.")
    if inspected > today or cert["samples"] > scope["quantity"]:
        errors.append("Check inspection date and sample quantity.")
    if not Decimal(cert["lower"]) <= Decimal(cert["measured"]) <= Decimal(cert["upper"]):
        errors.append("Measurement outside the declared limits.")
    if cert["first_article"] != "pass":
        errors.append("First article missing or failed.")
    return errors


def _describe(ctx, event, usage, evidence):
    snapshot = event.snapshot
    scope = snapshot["scope"]
    now_day = now().date()
    certificate = snapshot["certificate"]
    exception = snapshot["exception"]
    decision = snapshot.get("decision")
    rows, grants = evidence
    live = _inspection(rows.get((event.usage_id, event.lot), []), grants, usage, scope)
    intact = snapshot.get("seal") == _seal(event)
    stale = (
        not usage["active"]
        or event.usage_version != usage["version"]
        or scope["requirements_hash"] != usage["requirements_hash"]
        or scope["lot"] != event.lot
        or scope["site"] != usage["site"]
        or scope["part"] != usage["design"]["part_number"]
        or scope["revision"] != usage["design"]["revision"]
    )
    errors = []
    if not intact:
        errors.append(
            "Evidence integrity check failed. Contact the quality lead."
            if snapshot.get("seal")
            else "This older record needs a fresh submission."
        )
    if stale:
        errors.append(
            "Requirements changed or the usage is no longer active. Open a case on the current revision."
        )
    if live.get("training") and not local_signing_key():
        errors.append("A practice inspection cannot support a quality decision outside the local sandbox.")
    elif live.get("invalid_samples"):
        errors.append("Imported inspection sample count must be between one and the lot quantity.")
    elif live["held"]:
        errors.append(
            "An imported inspection has a hold, changed scope, expired evidence or incomplete coverage."
        )
    if snapshot.get("inspection_digest") and snapshot["inspection_digest"] != digest(live):
        errors.append("Imported inspection evidence changed. Submit a fresh review request.")
    if certificate and intact:
        errors.extend(_failures(scope, certificate, now_day))
    if exception and intact and date.fromisoformat(exception["expires"]) < now_day:
        errors.append("Exception expired.")
    if decision == "reject":
        errors.append("Quality rejected the submission.")
    if decision == "accept" and snapshot.get("review_grants") != _authorization(
        grants, event.usage_id, event.actor_id
    ):
        errors.append("Quality reviewer access changed. Submit a fresh review request.")
    pending = not decision and snapshot["action"] in ("exception", "certificate")
    independent = ctx is not None and ctx.user_id not in (
        snapshot["requester"],
        snapshot["submitted_by"],
        usage["author"],
    )
    can_review = intact and pending and independent and "quality" in usage["permissions"] and not stale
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
        "inspection_at_record": snapshot.get("inspection_at_record"),
        "inspection_changed": live != snapshot.get("inspection_at_record"),
        "snapshot_sha256": digest(snapshot),
        "integrity": intact,
        "provenance": "member_reference",
        "issuer_authenticated": False,
        "reviewer": event.actor_id if decision else None,
        "submitted_by": snapshot["submitted_by"],
        "eligible": status == "current",
        "release_authorized": False,
        "can_edit": not stale
        and (intact or not snapshot.get("seal"))
        and "write" in usage.get("permissions", ()),
        "can_review": can_review,
        "can_accept": can_review and status == "pending",
        "can_request_exception": intact
        and not stale
        and not certificate
        and not snapshot.get("had_certificate")
        and not live["held"],
    }


async def _latest(session, org, cid):
    row = await session.scalar(
        select(QualityEvent).filter_by(org_id=org, case_id=cid).order_by(QualityEvent.version.desc()).limit(1)
    )
    if not row:
        raise missing()
    return row


async def detail(session, ctx, cid, version=None):
    _named(ctx)
    head = await _latest(session, ctx.org_id, cid)
    usage = await require_usage(session, ctx, head.usage_id)
    _allowed(usage)
    event = (
        head
        if version is None or version == head.version
        else await session.get(QualityEvent, (ctx.org_id, cid, version))
    )
    if not event or event.usage_id != head.usage_id:
        raise missing()
    evidence = await _evidence(session, ctx.org_id, [event])
    record = _describe(ctx, event, usage, evidence)
    record["latest_version"] = head.version
    record["historical"] = event.version != head.version
    if record["historical"]:
        record.update(
            status="stale",
            eligible=False,
            can_edit=False,
            can_review=False,
            can_accept=False,
            can_request_exception=False,
        )
        record["reasons"].insert(0, "Historical version. A newer record replaced it.")
    events = await session.scalars(
        select(QualityEvent)
        .filter_by(org_id=ctx.org_id, case_id=cid)
        .where(QualityEvent.version <= event.version)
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


async def cases(session, ctx, offset, limit, eligible, usage_id=None):
    _named(ctx)
    grants = await permitted(session, ctx, usage_id=usage_id)
    ids = [key for key, rights in grants.items() if "quality" in rights or "write" in rights]
    if usage_id and usage_id not in ids:
        raise missing()
    head = aliased(QualityEvent, _heads(ctx.org_id, ids).subquery())
    query = select(head).order_by(head.case_id.desc())
    if eligible:
        query = query.where(
            head.snapshot["decision"].astext == "accept",
            head.snapshot["certificate"]["expires"].astext >= now().date().isoformat(),
        )
    items = []
    can_create = any("write" in rights for rights in grants.values())
    # Offsets address candidate rows, including those that fail dynamic checks after pagination.
    cursor = offset
    for _ in range(4):
        rows = list(await session.scalars(query.offset(cursor).limit(limit + 1)))
        keys = {event.usage_id for event in rows}
        usages = {
            row[0].id: usage_data(row, grants[row[0].id])
            for row in await session.execute(usage_rows(ctx.org_id).where(PartUsage.id.in_(keys)))
        }
        evidence = await _evidence(session, ctx.org_id, rows)
        for event in rows:
            result = _describe(ctx, event, usages[event.usage_id], evidence)
            if not eligible or result["eligible"]:
                if len(items) >= limit:
                    return {"cases": items, "can_create": can_create, "next_offset": cursor}
                items.append(
                    {
                        k: result[k]
                        for k in ("id", "usage_id", "scope", "status", "eligible", "version", "recorded_at")
                    }
                )
            cursor += 1
        if len(rows) <= limit:
            return {"cases": items, "can_create": can_create, "next_offset": None}
    return {"cases": items, "can_create": can_create, "next_offset": cursor}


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
    if "inspection_at_record" not in snapshot:
        rows, grants = await _evidence(session, ctx.org_id, [event])
        snapshot["inspection_at_record"] = _inspection(
            rows.get((event.usage_id, event.lot), []), grants, usage, snapshot["scope"]
        )
    snapshot["seal"] = _seal(event)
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
            org_id=ctx.org_id,
            usage_id=body.usage_id,
            usage_version=body.usage_version,
            lot=body.lot,
            version=1,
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
    current = _describe(ctx, event, usage, await _evidence(session, ctx.org_id, [event], lock=True))
    if not current["integrity"] and (event.snapshot.get("seal") or body.action != "certificate"):
        raise HTTPException(409, "Evidence integrity could not be verified.")
    state = {**event.snapshot, "action": body.action, "reason": body.reason}
    state["inspection_at_record"] = current["inspection"]
    if reviewing:
        if not current["can_review"]:
            raise HTTPException(403, "An independent assigned quality reviewer is required")
        if body.action == "accept" and not current["can_accept"]:
            raise HTTPException(409, "Resolve the inspection or evidence hold before accepting")
        state["decision"] = body.action
        grants = await _grants(session, ctx.org_id, {(event.usage_id, ctx.user_id)}, lock=True)
        state["review_grants"] = _authorization(grants, event.usage_id, ctx.user_id)
        if not state["review_grants"]:
            raise HTTPException(403, "Quality assignment changed.")
    else:
        state.update(
            decision=None,
            certificate=None,
            had_certificate=bool(
                state.get("had_certificate") or state.get("certificate") or body.certificate
            ),
            review_grants=None,
            submitted_by=ctx.user_id,
            submission_reason=body.reason,
            inspection_digest=digest(current["inspection"]),
            exception=None,
        )
        if body.certificate:
            state["certificate"] = body.certificate.model_dump(mode="json")
        elif body.action == "exception":
            if not current["can_request_exception"]:
                raise HTTPException(
                    409, "A lot with submitted evidence or an inspection hold cannot be waived"
                )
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


def _projection(status, reason=None, evidence=None):
    return {
        "required": status != "not_required",
        "status": status,
        "blocked": status not in ("not_required", "current"),
        "reason": reason,
        "evidence_sha256": digest(evidence) if evidence is not None else None,
    }


async def release_assessment(session, item: dict, *, lock=False) -> dict:
    return (await release_assessments(session, {item["id"]: item}, lock=lock))[item["id"]]


async def release_assessments(session, items: dict[str, dict], *, lock=False) -> dict[str, dict]:
    """An authorized usage controls the lot. A certificate or inspection never assigns its own scope."""
    if not items:
        return {}
    org = next(iter(items.values()))["org_id"]
    if any(uid != item["id"] or item["org_id"] != org for uid, item in items.items()):
        raise missing()
    if lock:
        # Publication and quality changes take this same usage lock before making evidence visible.
        rows = await session.execute(
            select(PartUsage.id, PartUsage.version)
            .where(PartUsage.org_id == org, PartUsage.id.in_(items.keys()))
            .order_by(PartUsage.id)
            .with_for_update()
        )
        if dict(rows.all()) != {uid: item["version"] for uid, item in items.items()}:
            raise HTTPException(409, "Requirements changed. Reload before checking quality.")
    output = {}
    targets = {}
    unbound = []
    for uid, item in items.items():
        req = item["requirements"]
        spec = req.get("quality")
        if spec is None:
            unbound.append(uid)
        elif (
            not isinstance(spec, dict)
            or any(not isinstance(spec.get(k), str) or not spec[k].strip() for k in ("lot", "specification"))
            or type(req.get("quantity")) is not int
            or req["quantity"] < 1
        ):
            output[uid] = _projection("unresolved", "Define the applicable lot, specification and quantity.")
        else:
            targets[uid] = spec
    e = QualityEvent
    if unbound:
        linked = set(
            await session.scalars(
                select(e.usage_id).where(e.org_id == org, e.usage_id.in_(unbound)).distinct()
            )
        )
        references = await session.scalar(
            select(ImportBatch.settings["references"])
            .join_from(
                ImportBatch,
                SourceHead,
                and_(ImportBatch.org_id == SourceHead.org_id, ImportBatch.id == SourceHead.batch_id),
            )
            .where(SourceHead.org_id == org, SourceHead.source == "quality")
        )
        for uid in unbound:
            if uid in linked or uid in (references or {}):
                output[uid] = _projection(
                    "unresolved", "Quality evidence is linked. Declare the applicable lot and specification."
                )
            else:
                output[uid] = _projection("not_required")
    if not targets:
        return output
    query = (
        select(e)
        .where(
            e.org_id == org,
            tuple_(e.usage_id, e.usage_version, e.lot).in_(
                [(uid, items[uid]["version"], spec["lot"]) for uid, spec in targets.items()]
            ),
        )
        .distinct(e.usage_id)
        .order_by(e.usage_id, e.version.desc())
    )
    events = {row.usage_id: row for row in await session.scalars(query)}
    evidence = await _evidence(session, org, list(events.values()), lock=lock)
    for uid, spec in targets.items():
        item = items[uid]
        event = events.get(uid)
        if not event:
            output[uid] = _projection(
                "missing", "The required lot needs a certificate for this usage revision."
            )
            continue
        record = _describe(None, event, item, evidence)
        scope = record["scope"]
        pin = [record["snapshot_sha256"], record["inspection"]]
        if (
            scope["specification"] != spec["specification"]
            or scope["quantity"] != item["requirements"]["quantity"]
        ):
            output[uid] = _projection(
                "held", "The certificate does not cover the declared specification and quantity.", pin
            )
        elif not record["eligible"]:
            reason = next(
                iter(record["reasons"]), "A bounded exception cannot replace a required certificate."
            )
            output[uid] = _projection("held", reason, pin)
        else:
            output[uid] = _projection("current", None, pin)
    return output


async def planning_hold(session, ctx, usage):
    """For an authorized use, expose a digest and aggregate hold without certificate details."""
    if usage["requirements"].get("quality"):
        assessed = await release_assessment(session, usage)
        return {
            "source": "quality_cases",
            "snapshot_hash": digest(assessed),
            "current": not assessed["blocked"],
            "held": assessed["blocked"],
        }
    e = QualityEvent
    query = (
        select(e)
        .where(e.org_id == ctx.org_id, e.usage_id == usage["id"])
        .distinct(e.lot)
        .order_by(e.lot, e.usage_version.desc(), e.version.desc())
        .limit(51)
    )
    events = list(await session.scalars(query))
    if not events:
        return None
    evidence = await _evidence(session, ctx.org_id, events)
    states = []
    for event in events:
        record = _describe(ctx, event, usage, evidence)
        states.append([event.case_id, event.version, record["status"], record["snapshot_sha256"]])
    held = len(events) > 50 or any(status != "current" for _, _, status, _ in states)
    return {
        "source": "quality_cases",
        "snapshot_hash": digest(sorted(states)),
        "current": not held,
        "held": held,
    }
