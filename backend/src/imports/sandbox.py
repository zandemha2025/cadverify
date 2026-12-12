"""Default-off, database-only description changes. There is no transport to a vendor."""

import hashlib
import hmac
import json
import os

from fastapi import HTTPException
from sqlalchemy import select
from ulid import ULID

from src.db.imports import SandboxChange, SandboxValue
from src.planning.common import digest
from src.services.usage_access import lock_key, now, principal

from .reconcile import row_digest
from .service import _previous, audit, freshness, head, load_batch, missing


def _key():
    key = os.getenv("LOCAL_IMPORT_SIGNING_KEY", "")
    if (
        os.getenv("ENABLE_LOCAL_IMPORT_SANDBOX") != "1"
        or os.getenv("APP_ENV") not in ("local", "test")
        or len(key) < 32
    ):
        raise HTTPException(403, "The local write-back simulation is disabled")
    return key.encode()


def _sign(org, statement):
    data = json.dumps([org, statement], sort_keys=True, separators=(",", ":")).encode()
    return hmac.new(_key(), data, hashlib.sha256).hexdigest()


def _detail(row):
    return {
        "id": row.id,
        "batch_id": row.batch_id,
        "status": row.status,
        "signature": row.signature,
        "statement": row.statement,
        "local_simulation": True,
        "external_writes": 0,
    }


async def _context(session, ctx, bid, *, historical=False):
    _key()
    batch, current = await load_batch(session, ctx, bid, write=True)
    latest = await head(session, ctx.org_id, batch.source)
    if batch.source != "sap" or batch.settings["references"]:
        raise HTTPException(403, "Only unlinked material descriptions are supported in this simulation")
    active = bool(
        current and freshness(batch) and latest and latest.batch_id == bid and batch.status == "published"
    )
    if not active and not historical:
        raise HTTPException(409, "A current reconciled snapshot is required")
    return batch, latest, active


async def _readback(session, ctx, batch, key):
    return await session.get(SandboxValue, (ctx.org_id, batch.source, key), populate_existing=True)


async def propose(session, ctx, bid, body):
    batch, latest, _ = await _context(session, ctx, bid)
    if batch.digest != body.digest:
        raise HTTPException(409, "Snapshot digest changed")
    await lock_key(session, "sandbox-change", ctx.org_id, body.command_id)
    earlier = await session.scalar(
        select(SandboxChange).filter_by(org_id=ctx.org_id, command_id=body.command_id)
    )
    if earlier:
        values = earlier.statement
        if (earlier.actor, earlier.batch_id, values["key"], values["new"], values["ticket"]) != (
            ctx.user_id,
            bid,
            body.key,
            body.new_description,
            body.ticket,
        ):
            raise HTTPException(409, "Command ID already used")
        return await detail(session, ctx, bid, earlier.id)
    entry = (await _previous(session, latest)).get(body.key)
    if not entry or entry["normalized"]["kind"] != "product" or not entry["normalized"].get("description"):
        raise HTTPException(422, "Choose a product with a current description")
    previous = await _readback(session, ctx, batch, body.key)
    old = entry["normalized"]["description"]
    if previous:
        prior = await session.get(SandboxChange, (ctx.org_id, previous.change_id))
        if not prior or prior.status != "applied":
            raise HTTPException(409, "Reconcile the earlier simulation ticket before proposing another change.")
        if (
            not hmac.compare_digest(_sign(ctx.org_id, prior.statement), prior.signature)
            or prior.statement["key"] != body.key
            or prior.statement["new"] != previous.value
            or prior.statement["id"] != previous.change_id
        ):
            raise HTTPException(
                409, "Training copy differs from its signed receipt. Stop and review the copy."
            )
        if prior.statement.get("source_sha256") == entry["digest"]:
            old = previous.value
    if old == body.new_description or not body.new_description.strip() or not body.ticket.strip():
        raise HTTPException(422, "Provide a change ticket and a different description")
    statement = {
        "id": str(ULID()),
        "source": batch.source,
        "key": body.key,
        "field": "description",
        "old": old,
        "new": body.new_description,
        "unit": "text",
        "revision": entry["revision"],
        "source_sha256": entry["digest"],
        "ticket": body.ticket,
        "snapshot_hash": latest.snapshot_hash,
        "batch_id": bid,
        "actor": ctx.user_id,
        "reviewer": None,
        "command_id": body.command_id,
        "prior_change": previous.change_id if previous else None,
        "prior_value_sha256": digest(previous.value) if previous else None,
    }
    row = SandboxChange(
        org_id=ctx.org_id,
        id=statement["id"],
        batch_id=bid,
        actor=ctx.user_id,
        command_id=body.command_id,
        statement=statement,
        signature=_sign(ctx.org_id, statement),
        status="proposed",
    )
    session.add(row)
    await session.flush()
    await audit(session, ctx, batch, "proposed", proposal=row.id, signature=row.signature)
    return _detail(row)


async def _load(session, ctx, bid, cid, signature=None):
    batch, latest, active = await _context(session, ctx, bid, historical=True)
    row = await session.get(SandboxChange, (ctx.org_id, cid), with_for_update=True)
    if not row or row.batch_id != batch.id:
        raise missing()
    # A read-back may finish after a new file arrives. An old review may never
    # be applied to a different snapshot.
    if not active and row.status not in ("uncertain", "applied", "rejected"):
        raise HTTPException(409, "A current reconciled snapshot is required")
    if (
        not hmac.compare_digest(_sign(ctx.org_id, row.statement), row.signature)
        or row.statement["snapshot_hash"] != batch.snapshot_hash
        or active
        and batch.snapshot_hash != latest.snapshot_hash
        or row.statement["batch_id"] != bid
        or row.statement["id"] != cid
        or row.statement["actor"] != row.actor
        or row.statement["reviewer"] != row.reviewer
        or signature
        and not hmac.compare_digest(signature, row.signature)
    ):
        raise HTTPException(409, "Proposal changed. Request a fresh proposal.")
    for actor in (row.actor, row.reviewer):
        if actor:
            member, role, writable = await principal(session, ctx.org_id, actor, lock=True)
            if member.org_role != "admin" or role == "superadmin" or not writable:
                raise HTTPException(403, "A participant no longer has permission")
    return batch, row


async def detail(session, ctx, bid, cid):
    _, row = await _load(session, ctx, bid, cid)
    return _detail(row)


async def panel(session, ctx, data):
    """Show pending simulation work only for a current, supported and authorized snapshot."""
    if data["source"] != "sap" or not data["snapshot_hash"]:
        return None
    can_propose = data["active"] and data["fresh"]
    try:
        _key()
    except HTTPException:
        return None
    batch, _ = await load_batch(session, ctx, data["id"])
    if batch.settings["references"]:
        return None
    rows = await session.scalars(
        select(SandboxChange)
        .filter_by(org_id=ctx.org_id, batch_id=batch.id)
        .order_by(SandboxChange.updated_at.desc(), SandboxChange.id)
    )
    proposals = [
        {"id": row.id, "status": row.status, "ticket": row.statement["ticket"]}
        for row in rows
        if (can_propose or row.status in ("uncertain", "applied", "rejected"))
        and row.statement.get("snapshot_hash") == data["snapshot_hash"]
        and hmac.compare_digest(_sign(ctx.org_id, row.statement), row.signature)
    ]
    if not can_propose and not proposals:
        return None
    return {"external_writes": 0, "proposals": proposals, "can_propose": can_propose}


async def review(session, ctx, bid, cid, body):
    batch, row = await _load(session, ctx, bid, cid, body.signature)
    if row.actor == ctx.user_id:
        raise HTTPException(403, "Another administrator must review the proposal")
    if row.status != "proposed":
        raise HTTPException(409, "This proposal already has a decision")
    if not body.reason.strip():
        raise HTTPException(422, "Give a reason for the review decision.")
    row.reviewer = ctx.user_id
    row.statement = {**row.statement, "reviewer": ctx.user_id, "decision": body.decision, "reason": body.reason}
    row.signature = _sign(ctx.org_id, row.statement)
    row.status = "reviewed" if body.decision == "review" else "rejected"
    row.updated_at = now()
    await audit(session, ctx, batch, "decision", proposal=cid, decision=row.status, signature=row.signature)
    return _detail(row)


async def execute(session, ctx, bid, cid, body):
    batch, row = await _load(session, ctx, bid, cid, body.signature)
    if not body.authorize_local_simulation or row.actor != ctx.user_id:
        raise HTTPException(403, "Only the preparer can authorize the local simulation")
    if row.status not in ("reviewed", "uncertain", "applied") or row.statement.get("decision") != "review":
        raise HTTPException(409, "A reviewed proposal is required")
    key = row.statement["key"]
    value = await _readback(session, ctx, batch, key)
    if row.status == "reviewed":
        if not freshness(batch):
            raise HTTPException(409, "The source snapshot expired. No change was made.")
        source = (await _previous(session, await head(session, ctx.org_id, batch.source))).get(key)
        if (
            not source
            or source["digest"] != row.statement.get("source_sha256")
            or row_digest(source["normalized"]) != source["digest"]
            or row.statement["prior_change"] != (value.change_id if value else None)
            or row.statement.get("prior_value_sha256") != (digest(value.value) if value else None)
        ):
            raise HTTPException(409, "The previous value changed. Request a fresh proposal.")
        if not value:
            value = SandboxValue(org_id=ctx.org_id, source=batch.source, source_key=key)
            session.add(value)
        value.change_id = cid
        value.value = row.statement["new"]
        await session.flush()
        if not freshness(batch):
            raise HTTPException(409, "The source snapshot expired. No change was made.")
        row.updated_at = now()
        if body.simulate_timeout:
            row.status = "uncertain"
            await audit(session, ctx, batch, "uncertain", proposal=cid)
            return {**_detail(row), "readback": None}
    actual = await _readback(session, ctx, batch, key)
    if not actual or actual.change_id != cid or actual.value != row.statement["new"]:
        raise HTTPException(409, "Read-back differs. Do not retry this change.")
    if row.status != "applied":
        row.status = "applied"
        row.updated_at = now()
        await audit(session, ctx, batch, "simulated", proposal=cid, signature=row.signature)
    return {**_detail(row), "readback": actual.value}
