"""One immutable, one-line RFQ per verified recipient and approved usage revision."""
from __future__ import annotations

import hashlib
import hmac
import io
import json
import zipfile
from datetime import date, datetime, timedelta
from decimal import Decimal
from html import escape
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictInt, StringConstraints, model_validator
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.hashing import hmac_index
from src.auth.rbac import OrgAuthContext
from src.costing.route_scope import complete
from src.db.models import User
from src.db.supplier_evidence import SupplierContact, SupplierInvitation, SupplierReply, SupplierTransfer
from src.db.usages import UsageReview
from src.services import usage_access as access
from src.services.usage_access import now

Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160, pattern=r"^[^\x00-\x1f]+$")]
Digest = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
Money = Annotated[str, StringConstraints(pattern=r"^[0-9]{1,10}(\.[0-9]{1,6})?$")]
Currency = Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")]
Permission = Literal["preview", "zip", "cad", "price", "reply", "redistribute"]


class StrictBody(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class Contact(StrictBody):
    email: Label
    facility_id: Label
    supplier_group: Label
    contact_label: Label
    verification_ref: Label
    proof: Digest
    expires_at: AwareDatetime


class Invitation(StrictBody):
    usage_id: Label
    usage_version: StrictInt = Field(gt=0)
    decision_id: Label
    snapshot_hash: Digest
    recipient_id: StrictInt = Field(gt=0)
    facility_id: Label
    supplier_group: Label
    expires_at: AwareDatetime
    permissions: list[Permission] = Field(min_length=1, max_length=6)
    previous_id: Label | None = None

    @model_validator(mode="after")
    def validate_permissions(self):
        if "preview" not in self.permissions or len(set(self.permissions)) != len(self.permissions):
            raise ValueError("Explicit preview permission and distinct rights are required.")
        return self


class Issue(Invitation):
    # Bind a previous preview without changing stored manifests or their hashes.
    preview_digest: Digest | None = Field(default=None, exclude=True)


class Charges(StrictBody):
    """Extra charges for the whole lot. Unknown inspection on older receipts stays unknown."""
    setup: Money
    tooling: Money
    freight: Money
    tax: Money
    minimum: Money
    inspection: Money | None = None


class Breakdown(StrictBody):
    material: Money
    cutting: Money
    fit_up: Money
    joining: Money
    consumables: Money
    finishing: Money
    inspection_cost: Money
    overhead: Money

    def total(self):
        costs = [Decimal(getattr(self, field)) for field in Breakdown.model_fields]
        if any(costs[i] <= 0 for i in (0, 1, 2, 3, 4, 6)):
            raise ValueError("Provide all material, cutting, fit-up, joining, consumables and inspection costs.")
        return sum(costs, Decimal(0))


class FabricationBid(StrictBody):
    manifest_sha256: Digest
    breakdown: Breakdown


class BidScope(StrictBody):
    process: Label
    quantity: StrictInt = Field(ge=1, le=2_147_483_647)
    revision: Label
    valid_until: Annotated[str, StringConstraints(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]
    charges: Charges | None = None
    fabrication: FabricationBid | None = None

    @model_validator(mode="after")
    def calendar(self):
        date.fromisoformat(self.valid_until)
        return self


class Offer(StrictBody):
    line: StrictInt = Field(ge=1, le=1)
    amount: Money
    currency: Currency
    lead_days: StrictInt = Field(ge=0, le=3650)
    lead_basis: Label | None = None
    terms: Label | None = None
    idempotency_key: Label
    previous_id: Label | None = None
    scope: BidScope | None = None

    @model_validator(mode="after")
    def positive(self):
        if Decimal(self.amount) <= 0:
            raise ValueError("An offer requires a positive amount per unit.")
        return self


class Action(StrictBody):
    expected_offer_id: Label | None = None
    action: Literal["question", "decline", "withdraw", "dispute", "answer"]
    message: str = Field(min_length=1, max_length=1000, pattern=r"^[^\x00]+$")
    idempotency_key: Label


def digest(data) -> str:
    encoded = data if isinstance(data, bytes) else json.dumps(
        data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    return hashlib.sha256(encoded).hexdigest()


def unavailable():
    return HTTPException(404, "This invitation is unavailable.")


def identity_hash(user: User) -> str:
    return digest([user.id, user.email_lower, user.full_name, user.google_sub, user.verified_phone, user.auth_provider])


def proof(user: User, day) -> str:
    return hmac_index(f"supplier-contact:{identity_hash(user)}:{user.session_version}:{day}")


async def identity(session: AsyncSession, user_id: int) -> dict:
    user = await session.get(User, user_id)
    if not user or not user.is_active or not (user.full_name or "").strip():
        raise HTTPException(409, "Set a contact name before requesting verification.")
    return {"recipient_id": user_id, "proof": proof(user, now().date()), "verified_name": user.full_name}


def contact_view(row: SupplierContact) -> dict:
    return {k: getattr(row, k) for k in (
        "id", "recipient_id", "facility_id", "contact_label", "verified_name", "supplier_group", "expires_at")}


async def contacts(session, ctx):
    if ctx.org_role != "admin" and not any("release" in grants for grants in
                                           (await access.permitted(session, ctx)).values()):
        raise unavailable()
    rows = await session.execute(select(SupplierContact, User).join(User, User.id == SupplierContact.recipient_id)
        .where(SupplierContact.org_id == ctx.org_id, User.is_active.is_(True),
               SupplierContact.revoked_at.is_(None), SupplierContact.expires_at > now()))
    return {"contacts": [contact_view(c) for c, u in rows if identity_hash(u) == c.identity_hash]}


async def approve_contact(session, ctx, data: Contact):
    if not now() < data.expires_at <= now() + timedelta(days=365):
        raise HTTPException(422, "Facility approval must expire within one year.")
    user = await session.scalar(select(User).where(User.email_lower == data.email.lower(),
                                                  User.is_active.is_(True)).with_for_update(read=True))
    if (not user or not user.full_name or user.id == ctx.user_id
            or not hmac.compare_digest(proof(user, now().date()), data.proof)):
        raise HTTPException(422, "The contact could not be verified. Check the account and proof.")
    await access.lock_key(session, "supplier-contact", ctx.org_id, str(user.id), data.facility_id)
    existing = await session.scalar(select(SupplierContact).where(
        SupplierContact.org_id == ctx.org_id, SupplierContact.recipient_id == user.id,
        SupplierContact.facility_id == data.facility_id, SupplierContact.revoked_at.is_(None),
        SupplierContact.expires_at > now()).with_for_update())
    if existing:
        if all(getattr(existing, k) == v for k, v in data.model_dump(exclude={"proof", "email"}).items()):
            return contact_view(existing)
        raise HTTPException(409, "Revoke the previous facility approval before replacing it.")
    row = SupplierContact(org_id=ctx.org_id, actor_id=ctx.user_id, recipient_id=user.id,
                          identity_hash=identity_hash(user), verified_name=user.full_name,
                          **data.model_dump(exclude={"email", "proof"}))
    session.add(row)
    await session.flush()
    return contact_view(row)


async def revoke_contact(session, ctx, contact_id):
    row = await session.scalar(select(SupplierContact).where(
        SupplierContact.org_id == ctx.org_id, SupplierContact.id == contact_id).with_for_update())
    if not row:
        raise unavailable()
    if not row.revoked_at:
        from src.db.usages import PartUsage
        from src.services.usage_service import alert_owner

        row.revoked_at = now()
        active = select(SupplierInvitation.usage_id).where(
            SupplierInvitation.org_id == ctx.org_id, SupplierInvitation.contact_id == row.id,
            SupplierInvitation.revoked_at.is_(None), SupplierInvitation.expires_at > row.revoked_at,
            SupplierInvitation.state.not_in(("withdrawn", "declined", "superseded")))
        affected = select(PartUsage.id, PartUsage.version).where(
            PartUsage.org_id == ctx.org_id, PartUsage.id.in_(active)).order_by(PartUsage.id)
        for uid, version in await session.execute(affected):
            await alert_owner(session, ctx.org_id, uid, ctx.user_id, version, kind="usage.contact",
                              reason="A facility approval was withdrawn. Its requests are closed.")
    return {"status": "revoked"}


def summary(row: SupplierInvitation, *, buyer=False) -> dict:
    m = row.manifest
    state = "revoked" if row.revoked_at else "expired" if row.expires_at <= now() else row.state
    if row.state == "superseded":
        state = "superseded"
    result = {"id": row.id, "title": m["title"], "facility_id": m["facility_id"],
              "expires_at": row.expires_at, "permissions": m["permissions"], "status": state,
              "manifest_sha256": row.manifest_sha256, "previous_id": m["previous_id"],
              "watermark": m["watermark"], "revision": m["revision"]}
    if buyer:
        result.update({k: m[k] for k in ("usage_id", "usage_version", "decision_id", "snapshot_hash",
                                         "recipient_id", "supplier_group")})
    return result


async def _buyer(session, row):
    membership, role, writable = await access.principal(session, row.org_id, row.actor_id, lock=True)
    if not writable:
        raise unavailable()
    return OrgAuthContext(user_id=row.actor_id, api_key_id=0, key_prefix="session", role=role,
                          org_id=row.org_id, org_role=membership.org_role, is_superadmin=role == "superadmin")


async def _scope(session, ctx, data: Invitation, *, include_grade=True) -> dict:
    from src.services.tenant_controls import external_blocked
    from src.services.usage_reviews import require_release

    if await external_blocked(session, ctx.org_id):
        raise HTTPException(409, "Supplier release is paused for this organization.")
    approved = await require_release(session, ctx, data.usage_id, data.decision_id, data.snapshot_hash)
    usage, snapshot = approved["usage"], approved["snapshot"]
    if (not approved["release_ready"] or usage["version"] != data.usage_version
            or snapshot["mesh_hash"] != usage["mesh_hash"] or snapshot["requirements"] != usage["requirements"]):
        raise HTTPException(409, "The approved request has changed.")
    inputs = snapshot["inputs"]
    qty, process, material = inputs.get("quantity"), inputs.get("process"), inputs.get("material")
    if type(qty) is not int or qty < 1 or not process or not material:
        raise HTTPException(409, "Complete the approved quantity, process and material.")
    specs = usage["requirements"].get("part_specs") or {}
    approved_lines = await session.scalars(select(UsageReview).where(
        UsageReview.org_id == ctx.org_id, UsageReview.usage_id == data.usage_id,
        UsageReview.decision_id == data.decision_id).order_by(UsageReview.sequence))
    reviews = [[r.id, r.grant_id, r.actor, r.action] for r in approved_lines]
    if not reviews:
        raise HTTPException(409, "No approval history is available.")
    part = {"line": 1, "name": usage["design"]["part_number"], "quantity": qty, "process": process,
            "material": material, "specs": {k: specs[k] for k in ("finishes", "inspection") if k in specs},
            "tolerance_class": inputs.get("tolerance_class"), "units": inputs.get("units"),
            "cad": "cad" in data.permissions}
    if process == "weldment_fab":
        details = snapshot["result"].get("fabrication")
        if not details:
            raise HTTPException(409, "The approved assembly scope is missing.")
        part["fabrication"] = {k: details[k] for k in ("members", "joints", "shop_process", "inspection")}
        if include_grade:
            grade = usage["requirements"].get("grade")
            if not grade:
                raise HTTPException(409, "Confirm the assembly grade before requesting a bid.")
            part["fabrication"]["grade"] = grade
    if "price" in data.permissions:
        candidates = [e for e in snapshot["result"].get("estimates", [])
                      if e.get("process") == process and e.get("quantity") == qty
                      and complete(e) and not e.get("environment_excluded")
                      and e.get("dfm_ready") is not False and not e.get("spec_excluded")]
        if len(candidates) != 1 or not candidates[0].get("unit_cost_usd"):
            raise HTTPException(409, "There is no single complete price at that quantity.")
        part["estimate"] = {"quantity": qty, "process": process,
                            "unit_cost_usd": candidates[0]["unit_cost_usd"]}
    issuer_grants = (await access.permitted(session, ctx, usage_id=data.usage_id)).get(data.usage_id, {})
    if not {"release", "read"} <= issuer_grants.keys():
        raise unavailable()
    return {"issuer_grants": [issuer_grants[key].id for key in ("read", "release")],
            "approvals": reviews, "revision": usage["design"]["revision"], "part": part,
            "title": f"{part['name']} · {usage['design']['revision']}",
            "cad_sha256": usage["mesh_hash"], "requirements_hash": usage["requirements_hash"]}


def _response_body(data: Offer | Action) -> dict:
    body = data.model_dump(exclude={"idempotency_key"})
    if isinstance(data, Offer):
        if data.scope is None:
            body.pop("scope", None)
        elif data.scope.fabrication is None:
            body["scope"].pop("fabrication", None)
    if isinstance(data, Action) and "expected_offer_id" not in data.model_fields_set:
        body.pop("expected_offer_id", None)
    return body


async def _verify(session, row, contact, user, permission, *, retry: Action | None = None):
    if (not row or not contact or not user or not user.is_active or contact.revoked_at
            or not now() < row.expires_at <= contact.expires_at or row.revoked_at
            or row.state == "superseded"
            or contact.identity_hash != identity_hash(user) or row.manifest_sha256 != digest(row.manifest)):
        raise unavailable()
    m = row.manifest
    if (m["recipient_id"] != user.id or m["facility_id"] != contact.facility_id
            or m["supplier_group"] != contact.supplier_group or m["contact_id"] != contact.id
            or row.expires_at != datetime.fromisoformat(m["expires_at"])
            or permission not in m["permissions"]):
        raise unavailable()
    if row.state in {"declined", "withdrawn"}:
        if (permission != "reply" or retry is None or
                {"declined": "decline", "withdrawn": "withdraw"}[row.state] != retry.action):
            raise unavailable()
        previous = await session.scalar(select(SupplierReply).filter_by(
            invitation_id=row.id, actor_id=user.id, retry_key=retry.idempotency_key))
        if not previous or previous.body != _response_body(retry):
            raise unavailable()
    buyer = await _buyer(session, row)
    spec = Invitation.model_validate({k: m[k] for k in Invitation.model_fields})
    # Reconstruct the fields the buyer actually shared, including pre-grade requests.
    scope = await _scope(session, buyer, spec, include_grade="grade" in m["part"].get("fabrication", {}))
    if row.expires_at <= now() or any(m[k] != v for k, v in scope.items()):
        raise unavailable()
    return buyer


def _transfer(session, row, uid, action, outcome, sha=None):
    session.add(SupplierTransfer(org_id=row.org_id, actor_id=uid, invitation_id=row.id,
                                 action=action, outcome=outcome, artifact_sha256=sha))


def _joined():
    return (select(SupplierInvitation, SupplierContact, User)
            .join(SupplierContact, SupplierContact.id == SupplierInvitation.contact_id)
            .join(User, User.id == SupplierContact.recipient_id))


async def authorize(session, uid, invitation_id, permission, *, retry: Action | None = None):
    entry = (await session.execute(_joined().where(
        SupplierInvitation.id == invitation_id).with_for_update(of=SupplierInvitation))).one_or_none()
    if not entry:
        raise unavailable()
    row, contact, user = entry
    try:
        if uid != contact.recipient_id:
            raise unavailable()
        await session.refresh(contact, with_for_update={"read": True})
        await session.refresh(user, with_for_update={"read": True})
        buyer = await _verify(session, row, contact, user, permission, retry=retry)
    except HTTPException:
        _transfer(session, row, uid, permission, "denied")
        await session.commit()
        raise unavailable() from None
    if permission in {"preview", "reply"}:
        _transfer(session, row, uid, permission, "authorized")
    return row, buyer


async def _prepare(session, ctx, data: Invitation):
    if ctx.user_id == data.recipient_id or not now() < data.expires_at <= now() + timedelta(days=90):
        raise HTTPException(422, "Choose another recipient and a future expiry within 90 days.")
    await access.lock_key(session, "invitation", ctx.org_id, str(data.recipient_id), data.facility_id, data.usage_id)
    prior = None
    if data.previous_id:
        prior = await session.scalar(select(SupplierInvitation).where(
            SupplierInvitation.org_id == ctx.org_id, SupplierInvitation.id == data.previous_id).with_for_update())
        if (not prior or prior.manifest["recipient_id"] != data.recipient_id
                or prior.manifest["facility_id"] != data.facility_id or prior.manifest["supplier_group"] != data.supplier_group):
            raise unavailable()
        await access.require_usage(session, ctx, prior.usage_id, action="release", lock=True)
    pair = (await session.execute(select(SupplierContact, User).join(User, User.id == SupplierContact.recipient_id)
        .where(SupplierContact.org_id == ctx.org_id, SupplierContact.recipient_id == data.recipient_id,
               SupplierContact.facility_id == data.facility_id, SupplierContact.supplier_group == data.supplier_group,
               SupplierContact.expires_at >= data.expires_at, SupplierContact.revoked_at.is_(None),
               User.is_active.is_(True)).with_for_update(read=True))).one_or_none()
    if not pair or identity_hash(pair[1]) != pair[0].identity_hash:
        raise unavailable()
    contact = pair[0]
    scope = await _scope(session, ctx, data)
    if "cad" in data.permissions:
        blob, _ = await access.read_usage_artifact(session, ctx, data.usage_id, data.usage_version)
        if digest(blob) != scope["cad_sha256"]:
            raise HTTPException(409, "The retained file differs from the approved revision.")
    manifest = {**data.model_dump(mode="json"), **scope, "contact_id": contact.id,
                "watermark": f"{contact.contact_label} · {contact.facility_id} · {contact.verified_name}"}
    return manifest, prior


async def _require_current_slot(session, ctx, data, manifest, prior):
    if prior and prior.state == "superseded":
        raise HTTPException(409, "This invitation already has a replacement. Open the current request.")
    active = await session.scalar(select(SupplierInvitation.id).where(
        SupplierInvitation.org_id == ctx.org_id, SupplierInvitation.contact_id == manifest["contact_id"],
        SupplierInvitation.usage_id == data.usage_id, SupplierInvitation.revoked_at.is_(None),
        SupplierInvitation.id != data.previous_id))
    if active:
        raise HTTPException(409, "Open the current invitation in Sent requests to review a replacement.")


async def preview(session, ctx, data: Invitation):
    manifest, prior = await _prepare(session, ctx, data)
    await _require_current_slot(session, ctx, data, manifest, prior)
    public = {key: manifest[key] for key in (
        "title", "revision", "facility_id", "permissions", "watermark", "previous_id")}
    return {"invitation": {**public, "expires_at": data.expires_at}, "parts": [manifest["part"]],
            "manifest_sha256": digest(manifest)}


async def issue(session, ctx, data: Invitation):
    manifest, prior = await _prepare(session, ctx, data)
    fingerprint = digest(manifest)
    if isinstance(data, Issue) and data.preview_digest and data.preview_digest != fingerprint:
        raise HTTPException(409, "The recipient or contents changed. Preview the request again.")
    existing = await session.scalar(select(SupplierInvitation).where(
        SupplierInvitation.org_id == ctx.org_id, SupplierInvitation.manifest_sha256 == fingerprint))
    if existing:
        if existing.revoked_at or existing.state in ("superseded", "declined", "withdrawn"):
            raise HTTPException(409, "Explicit renewal is required.")
        return summary(existing, buyer=True)
    await _require_current_slot(session, ctx, data, manifest, prior)
    if prior:
        prior.state = "superseded"
        prior.revoked_at = prior.revoked_at or now()
    row = SupplierInvitation(org_id=ctx.org_id, actor_id=ctx.user_id, contact_id=manifest["contact_id"],
                             usage_id=data.usage_id, manifest=manifest, manifest_sha256=fingerprint,
                             expires_at=data.expires_at)
    session.add(row)
    await session.flush()
    _transfer(session, row, ctx.user_id, "issue", "granted")
    return summary(row, buyer=True)


async def buyer_row(session, ctx, invitation_id, *, revoke=False):
    row = await session.scalar(select(SupplierInvitation).where(
        SupplierInvitation.org_id == ctx.org_id, SupplierInvitation.id == invitation_id).with_for_update())
    if not row:
        raise unavailable()
    usage = await access.require_usage(session, ctx, row.usage_id, lock=True)
    if "release" not in usage["permissions"] and (not revoke or "admin" not in usage["permissions"]):
        raise unavailable()
    return row


async def revoke(session, ctx, invitation_id):
    row = await buyer_row(session, ctx, invitation_id, revoke=True)
    if not row.revoked_at:
        row.revoked_at = now()
        _transfer(session, row, ctx.user_id, "revoke", "revoked")
    return summary(row, buyer=True)


async def invitations(session, *, uid=None, ctx=None):
    if ctx:
        visible = [key for key, grants in (await access.permitted(session, ctx)).items() if "release" in grants]
        q = _joined().where(SupplierInvitation.org_id == ctx.org_id, SupplierInvitation.usage_id.in_(visible))
    else:
        q = _joined().where(SupplierContact.recipient_id == uid, SupplierInvitation.revoked_at.is_(None),
                            SupplierInvitation.expires_at > now())
    results = []
    for row, contact, user in await session.execute(q.order_by(SupplierInvitation.id)):
        item = summary(row, buyer=bool(ctx))
        try:
            await _verify(session, row, contact, user, "preview")
        except HTTPException:
            if not ctx:
                continue
            if item["status"] not in {"revoked", "expired", "withdrawn", "declined", "superseded"}:
                item["status"] = "held"
        results.append(item)
    return {"invitations": results[::-1]}


def public_reply(r):
    return {"id": r.id, "version": r.version, "submitted_at": r.created_at, **r.body}


async def detail(session, row, *, buyer=False):
    events = list(await session.scalars(select(SupplierReply).where(
        SupplierReply.invitation_id == row.id).order_by(SupplierReply.id)))
    invitation = summary(row, buyer=buyer)
    if buyer:
        contact = await session.get(SupplierContact, row.contact_id)
        user = await session.get(User, contact.recipient_id)
        try:
            await _verify(session, row, contact, user, "preview")
        except HTTPException:
            if invitation["status"] not in {"revoked", "expired", "withdrawn", "declined", "superseded"}:
                invitation["status"] = "held"
    return {"invitation": invitation, "parts": [row.manifest["part"]],
            "offers": [public_reply(e) for e in events if e.version is not None],
            "actions": [public_reply(e) for e in events if e.version is None]}


async def transfers(session, ctx, invitation_id):
    row = await buyer_row(session, ctx, invitation_id)
    events = await session.scalars(select(SupplierTransfer).where(
        SupplierTransfer.invitation_id == row.id).order_by(desc(SupplierTransfer.id)))
    return {"transfers": [{"id": e.id, "actor_id": e.actor_id if e.outcome != "denied" else None,
                            "at": e.created_at, "action": e.action, "outcome": e.outcome,
                            "artifact_sha256": e.artifact_sha256} for e in events]}


async def latest_offer(session, invitation_id):
    return await session.scalar(select(SupplierReply).where(
        SupplierReply.invitation_id == invitation_id, SupplierReply.version.is_not(None))
        .order_by(desc(SupplierReply.version)).limit(1))


async def current_invitation(session, offer: SupplierReply) -> SupplierInvitation:
    entry = (await session.execute(_joined().where(
        SupplierInvitation.id == offer.invitation_id, SupplierInvitation.org_id == offer.org_id
    ))).one_or_none()
    current = await latest_offer(session, offer.invitation_id)
    if (not entry or not current or current.id != offer.id or entry[0].state != "quoted"
            or offer.actor_id != entry[1].recipient_id):
        raise unavailable()
    await _verify(session, entry[0], entry[1], entry[2], "reply")
    return entry[0]


def fabrication_problem(manifest: dict, body: dict) -> str | None:
    part = manifest["part"]
    scope = body.get("scope") or {}
    quoted = scope.get("fabrication")
    if part["process"] != "weldment_fab":
        return "This request does not cover fabrication." if quoted else None
    if not part.get("fabrication", {}).get("grade"):
        return "This request predates material grades. Ask the buyer to issue a replacement."
    if not quoted:
        return "Provide the eight fabrication costs for one completed assembly."
    if (scope["quantity"] != part["quantity"] or scope["revision"] != manifest["revision"]
            or scope["process"] != part["process"]):
        return "Confirm the requested assembly, lot and revision."
    try:
        bid = FabricationBid.model_validate(quoted)
        if bid.manifest_sha256 != digest(manifest):
            return "Use the current assembly request for this facility."
        total = bid.breakdown.total()
    except ValueError:
        return "Confirm all eight operations. Only finishing and overhead may be zero."
    if total != Decimal(body["amount"]):
        return "The eight fabrication costs must add up to the price per assembly."
    return None


async def respond(session, uid, row, data: Offer | Action, *, buyer=False):
    body = _response_body(data)
    previous = await session.scalar(select(SupplierReply).where(
        SupplierReply.invitation_id == row.id, SupplierReply.actor_id == uid,
        SupplierReply.retry_key == data.idempotency_key))
    if previous:
        if previous.body != body:
            raise HTTPException(409, "This retry key was already used with different values.")
        return public_reply(previous)
    if row.state in {"declined", "withdrawn", "superseded"}:
        raise unavailable()
    version = None
    current = await latest_offer(session, row.id)
    if isinstance(data, Offer):
        if data.previous_id != (current.id if current else None):
            raise HTTPException(409, "Reload the latest offer before submitting a correction.")
        if problem := fabrication_problem(row.manifest, body):
            raise HTTPException(422, problem)
        version = current.version + 1 if current else 1
        row.state = "quoted"
    else:
        if buyer:
            if data.action not in {"dispute", "answer", "question"}:
                raise HTTPException(422, "Only the supplier may decline or withdraw.")
            if row.revoked_at or row.state in ("withdrawn", "declined"):
                raise HTTPException(409, "This invitation is closed.")
            contact = await session.get(SupplierContact, row.contact_id)
            await _verify(session, row, contact, await session.get(User, contact.recipient_id), "reply")
        elif data.action in {"answer", "dispute"}:
            raise HTTPException(422, "Only the buyer may answer or dispute.")
        if (data.action in {"dispute", "withdraw"} and not current) or (data.action == "decline" and current):
            raise HTTPException(409, "This action does not match the current offer.")
        if data.action in {"dispute", "withdraw"}:
            if "expected_offer_id" not in data.model_fields_set:
                if current.version > 1:
                    raise HTTPException(409, "The bid has a correction. Refresh and confirm the current version.")
            elif data.expected_offer_id != current.id:
                raise HTTPException(409, "The selected bid changed. Refresh and check the latest terms.")
        elif "expected_offer_id" in data.model_fields_set:
            raise HTTPException(422, "Only a dispute or withdrawal can target a bid.")
        state = {"dispute": "disputed", "withdraw": "withdrawn", "decline": "declined"}
        if data.action in state:
            row.state = state[data.action]
    event = SupplierReply(org_id=row.org_id, actor_id=uid, invitation_id=row.id, version=version,
                          body=body, retry_key=data.idempotency_key)
    session.add(event)
    await session.flush()
    _transfer(session, row, uid, "offer" if isinstance(data, Offer) else data.action, "recorded")
    return public_reply(event)


def _archive(row, cad):
    from weasyprint import HTML

    invitation = summary(row)
    metadata = {**invitation, "expires_at": row.expires_at.isoformat(), "part": row.manifest["part"]}
    notice = "Downloaded files cannot be recalled. " + (
        "Redistribution permitted." if "redistribute" in invitation["permissions"] else "Do not redistribute.")
    if cad:
        metadata["cad_sha256"] = digest(cad[0])
    metadata["notice"] = notice
    rendered = json.dumps(metadata, ensure_ascii=False, indent=2)
    markup = ('<meta charset="utf-8"><style>pre {white-space:pre-wrap;overflow-wrap:anywhere}</style>'
              f'<h1>Request for quote</h1><h2>{escape(invitation["watermark"])}</h2>'
              f'<p>{escape(notice)}</p><pre>{escape(rendered)}</pre>')
    pdf = HTML(string=markup).write_pdf()
    if not pdf:
        raise ValueError("Missing PDF")
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("request.json", rendered.encode())
        z.writestr("request.pdf", pdf)
        if cad:
            z.writestr("part" + cad[1], cad[0])
    return stream.getvalue()


async def download(session, uid, invitation_id, *, cad_only=False):
    import asyncio

    permission = "cad" if cad_only else "zip"
    row, buyer = await authorize(session, uid, invitation_id, permission)
    cad = None
    if "cad" in row.manifest["permissions"]:
        try:
            cad = await access.read_usage_artifact(session, buyer, row.usage_id, row.manifest["usage_version"])
            if digest(cad[0]) != row.manifest["cad_sha256"] or cad[1].lower() not in (".step", ".stp", ".stl"):
                raise unavailable()
        except HTTPException:
            _transfer(session, row, uid, permission, "denied")
            await session.commit()
            raise unavailable() from None
    if cad_only and cad:
        body, name = cad[0], "part" + cad[1]
    else:
        try:
            body, name = await asyncio.to_thread(_archive, row, cad), "request.zip"
        except Exception:
            _transfer(session, row, uid, permission, "render_failed")
            await session.commit()
            raise HTTPException(503, "Package rendering failed. Retry the request.") from None
    await authorize(session, uid, invitation_id, permission)
    _transfer(session, row, uid, permission, "released", digest(body))
    return body, name
