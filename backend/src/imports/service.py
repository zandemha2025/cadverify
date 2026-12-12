"""One transaction per published snapshot. Existing source data and downstream systems are read-only."""

import csv
import hashlib
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import Text, and_, cast, insert, select, text
from sqlalchemy.dialects.postgresql import ARRAY
from starlette.concurrency import run_in_threadpool
from ulid import ULID

from src.db.imports import ImportBatch, ImportRow, Publication, SourceEvent, SourceHead
from src.planning.common import digest
from src.services.audit_service import append_audit_entry
from src.services.usage_access import lock_key, now, permitted, principal, require_usage

from .contracts import Preview, timestamp
from .reconcile import reconcile


def missing():
    return HTTPException(404, "Import not found")


async def member(session, ctx, *, write=False):
    membership, role, writable = await principal(session, ctx.org_id, ctx.user_id, ctx.api_key_id, lock=write)
    if membership.org_role != "admin" or role == "superadmin" or ctx.api_key_id:
        raise HTTPException(403, "Use a signed-in organization administrator")
    if write and not writable:
        raise HTTPException(403, "This session is read-only")


async def audit(session, ctx, batch, action, **extra):
    await append_audit_entry(
        session,
        ctx.user_id,
        "imports." + action,
        "import",
        batch.id,
        {"source": batch.source, "digest": batch.digest, **extra},
        org_id=ctx.org_id,
    )


def _references(records):
    scope = {}
    for item in records:
        row = item["normalized"]
        if not row.get("usage_id"):
            continue
        binding = {
            "usage_version": int(row["usage_version"]),
            "site": row["site_id"],
            "revision": row.get("drawing"),
            "part_number": row.get("part_id"),
        }
        if scope.setdefault(row["usage_id"], binding) != binding:
            raise HTTPException(422, "A controlled usage has conflicting references")
    if len(scope) > 100:
        raise HTTPException(422, "At most 100 distinct usage references per file")
    return scope


async def _access(session, ctx, references, *, write=False, quality=False):
    current = True
    for key, record in sorted(references.items()):
        item = await require_usage(
            session,
            ctx,
            key,
            action="write" if write else "read",
            expected_version=record["usage_version"] if write else None,
            lock=write,
        )
        if quality and "quality" not in item["permissions"]:
            raise HTTPException(403, "Quality authority required to close a hold")
        if record["site"] != item["site"] or any(
            record[k] and record[k] != item["design"][k] for k in ("part_number", "revision")
        ):
            raise HTTPException(409, "The file does not match the controlled usage")
        current = current and item["version"] == record["usage_version"] and item["active"]
    return current


async def load_batch(session, ctx, bid, *, write=False):
    await member(session, ctx, write=write)
    batch = await session.get(ImportBatch, (ctx.org_id, bid))
    if not batch:
        raise missing()
    if write:
        await lock_key(session, "import-source", ctx.org_id, batch.source)
        await session.refresh(batch, with_for_update=True)
    current = await _access(session, ctx, batch.settings["references"], write=write)
    return batch, current


async def head(session, org, source):
    return await session.get(SourceHead, (org, source), populate_existing=True)


def freshness(batch):
    return batch.as_of + timedelta(hours=batch.settings["freshness_hours"]) >= now()


def describe(batch, latest, current=True, *, short=False):
    active = bool(latest and latest.batch_id == batch.id)
    report = batch.report
    fresh = freshness(batch) and current
    gate = (
        batch.status == "ready"
        and report["publishable"]
        and fresh
        and batch.parent_id == (latest.batch_id if latest else None)
    )
    return {
        "id": batch.id,
        "source": batch.source,
        "schema_version": batch.schema_version,
        "as_of": batch.as_of,
        "digest": batch.digest,
        "file_sha256": batch.file_hash,
        "created_at": batch.created_at,
        "cursor": batch.cursor,
        "complete": batch.complete,
        "status": batch.status,
        "published_at": batch.published_at,
        "snapshot_hash": batch.snapshot_hash,
        "last_complete": latest.as_of if latest else None,
        "active": active,
        "fresh": fresh,
        "publishable": gate,
        "external_writes": 0,
        "counts": report["counts"],
        "issues": report["issues"],
        "totals_by_currency_unit": report["totals_by_currency_unit"],
        **({} if short else {"rejects": report["rejects"], "summary": report["summary"]}),
    }


async def _batch_insert(session, model, items):
    for i in range(0, len(items), 500):
        await session.execute(insert(model.__table__), items[i : i + 500])


async def _previous(session, latest):
    if not latest:
        return {}
    p, e, r = Publication, SourceEvent, ImportRow
    rows = await session.execute(
        select(p.source_key, p.revision, e.event_time, e.digest, r.normalized)
        .join_from(
            p,
            e,
            and_(
                e.org_id == p.org_id, e.source == p.source, e.source_key == p.source_key, e.revision == p.revision
            ),
        )
        .join_from(e, r, and_(r.org_id == e.org_id, r.batch_id == e.batch_id, r.row_no == e.row_no))
        .where(p.org_id == latest.org_id, p.batch_id == latest.batch_id)
    )
    return {row.source_key: row._mapping for row in rows}


async def _history(session, org, source, revisions):
    if not revisions:
        return {}
    keys, versions = zip(*revisions, strict=True)
    rows = await session.execute(
        text("""
        SELECT e.source_key,e.revision,e.digest
        FROM source_events e
        JOIN unnest(CAST(:keys AS TEXT[]), CAST(:versions AS TEXT[])) AS wanted(source_key,revision)
        ON wanted.source_key=e.source_key AND wanted.revision=e.revision
        WHERE e.org_id=:org AND e.source=:source
    """),
        {"keys": list(keys), "versions": list(versions), "source": source, "org": org},
    )
    return {(k, v): h for k, v, h in rows}


def _quality_closure(source, records, prior):
    if source != "quality":
        return False
    held = set(prior.report["summary"]["held_lots"]) if prior else set()
    for record in records:
        row = record["normalized"]
        if record["status"] != "accepted":
            continue
        if row.get("kind") == "deviation" or row.get("lot") in held and row.get("disposition") == "pass":
            return True
    return False


async def preview(session, ctx, body: Preview):
    await member(session, ctx, write=True)
    as_of = timestamp(body.as_of)
    if as_of > now() + timedelta(minutes=5):
        raise HTTPException(422, "Snapshot is dated in the future")
    file_hash = hashlib.sha256(body.content.encode()).hexdigest()
    metadata = body.model_dump(exclude={"content"})
    signature = digest([ctx.org_id, ctx.user_id, metadata, file_hash])
    await lock_key(session, "import-preview", ctx.org_id, signature)
    replay = await session.scalar(select(ImportBatch).filter_by(org_id=ctx.org_id, digest=signature))
    latest = await head(session, ctx.org_id, body.source)
    if replay:
        current = await _access(session, ctx, replay.settings["references"])
        return describe(replay, latest, current)
    prior = None
    if latest:
        prior = await session.get(ImportBatch, (ctx.org_id, latest.batch_id))
        await _access(session, ctx, prior.settings["references"])
    previous = await _previous(session, latest)
    try:
        records, report = await run_in_threadpool(reconcile, body, previous, {})
    except (ValueError, OverflowError, RecursionError, csv.Error) as exc:
        raise HTTPException(422, str(exc)[:240]) from exc
    historical = await _history(
        session,
        ctx.org_id,
        body.source,
        [(r["source_key"], r["revision"]) for r in records if r["status"] == "accepted"],
    )
    if any(
        historical.get((r["source_key"], r["revision"]), r["digest"]) != r["digest"]
        for r in records
        if r["status"] == "accepted"
    ):
        report["issues"].append("Previously published revision conflicts with this payload.")
    if latest:
        additions = [r for r in records if r["status"] == "accepted" and r["source_key"] not in previous]
        if additions:
            e = SourceEvent
            rows = await session.execute(
                select(e.source_key, e.event_time)
                .where(
                    e.org_id == ctx.org_id,
                    e.source == body.source,
                    e.source_key.in_([r["source_key"] for r in additions]),
                )
                .distinct(e.source_key)
                .order_by(e.source_key, e.event_time.desc())
            )
            last = {key: instant for key, instant in rows}
            if any(r["source_key"] in last and r["event_time"] <= last[r["source_key"]] for r in additions):
                report["issues"].append("A stale source revision cannot restore a removed record.")
    if latest and as_of < latest.as_of:
        report["issues"].append("Snapshot predates the last complete import.")
    if prior and body.mapping != prior.settings["mapping"] and body.mapping_version == prior.mapping_version:
        report["issues"].append("Change mapping version before replacing the column mapping.")
    refs = _references(records)
    await _access(session, ctx, refs, write=True)
    closes = _quality_closure(body.source, records, prior)
    if closes and any(
        not entry["normalized"].get("usage_id") for entry in records if entry["status"] == "accepted"
    ):
        report["issues"].append("Closing a lot hold requires a scoped quality authority.")
    if prior and body.source == "quality":
        old = set(prior.report["summary"]["held_lots"])
        new = set(report["summary"]["held_lots"])
        corrected = {
            entry["normalized"].get("lot")
            for entry in records
            if entry["status"] == "accepted"
            and entry["normalized"].get("disposition") == "pass"
            and entry["normalized"].get("usage_id")
        }
        if old - new - corrected:
            report["issues"].append("A held lot cannot disappear without a reviewed disposition.")
    report["publishable"] = report["publishable"] and not report["issues"]
    batch = ImportBatch(
        org_id=ctx.org_id,
        id=str(ULID()),
        source=body.source,
        schema_version=body.schema_version,
        mapping_version=body.mapping_version,
        actor_id=ctx.user_id,
        digest=signature,
        file_hash=file_hash,
        as_of=as_of,
        cursor=body.cursor,
        complete=body.complete,
        row_count=len(records),
        settings={**metadata, "references": refs, "quality_closure": closes},
        report=report,
        status="ready" if report["publishable"] else "blocked",
        parent_id=latest.batch_id if latest else None,
    )
    session.add(batch)
    await session.flush()
    await _batch_insert(
        session, ImportRow, [{"org_id": ctx.org_id, "batch_id": batch.id, **row} for row in records]
    )
    await audit(session, ctx, batch, "preview", counts=report["counts"])
    return describe(batch, latest)


async def publish(session, ctx, bid, signature):
    batch, _ = await load_batch(session, ctx, bid, write=True)
    latest = await head(session, ctx.org_id, batch.source)
    if batch.digest != signature:
        raise HTTPException(409, "File digest changed")
    if batch.status == "published" and latest and latest.batch_id == batch.id:
        return {**describe(batch, latest), "applied": 0, "unchanged": batch.row_count}
    if not describe(batch, latest)["publishable"]:
        raise HTTPException(409, "Blocked or superseded file. Preview a corrected snapshot.")
    if batch.settings["quality_closure"]:
        if ctx.user_id == batch.actor_id:
            raise HTTPException(403, "An independent quality reviewer must publish this correction")
        await _access(session, ctx, batch.settings["references"], write=True, quality=True)
    rows = (
        (
            await session.execute(
                select(ImportRow.__table__)
                .where(ImportRow.org_id == ctx.org_id, ImportRow.batch_id == batch.id)
                .order_by(ImportRow.row_no)
            )
        )
        .mappings()
        .all()
    )
    if len(rows) != batch.row_count or any(
        r.status == "rejected" or digest(r.normalized) != r.digest for r in rows
    ):
        raise HTTPException(409, "Staging integrity failed")
    accepted = [r for r in rows if r.status == "accepted"]
    history = await _history(session, ctx.org_id, batch.source, [(r.source_key, r.revision) for r in accepted])
    events = []
    for row in accepted:
        previous = history.get((row.source_key, row.revision))
        if previous and previous != row.digest:
            raise HTTPException(409, "A different event already has this revision")
        if not previous:
            events.append(
                {
                    "org_id": ctx.org_id,
                    "source": batch.source,
                    "source_key": row.source_key,
                    "revision": row.revision,
                    "batch_id": bid,
                    "row_no": row.row_no,
                    "digest": row.digest,
                    "event_time": row.event_time,
                }
            )
    await _batch_insert(session, SourceEvent, events)
    active = [r for r in rows if r.status != "duplicate" and not r.tombstone]
    await _batch_insert(
        session,
        Publication,
        [
            {
                "org_id": ctx.org_id,
                "batch_id": bid,
                "source": batch.source,
                "source_key": row.source_key,
                "revision": row.revision,
            }
            for row in active
        ],
    )
    batch.snapshot_hash = digest({r.source_key: r.digest for r in active})
    batch.status = "published"
    batch.published_at = now()
    if not latest:
        latest = SourceHead(org_id=ctx.org_id, source=batch.source)
        session.add(latest)
    _point(latest, batch)
    await session.flush()
    await audit(session, ctx, batch, "published", snapshot_hash=batch.snapshot_hash, applied=len(accepted))
    if not freshness(batch):
        raise HTTPException(409, "This snapshot expired during publication. Export a current file.")
    return {**describe(batch, latest), "applied": len(accepted), "unchanged": len(rows) - len(accepted)}


def _point(latest, batch):
    latest.batch_id = batch.id
    latest.cursor = batch.cursor
    latest.as_of = batch.as_of
    latest.snapshot_hash = batch.snapshot_hash
    latest.updated_at = now()


def _can_restore(batch, parent):
    if not parent or not freshness(parent):
        return False
    if batch.source == "quality" and set(batch.report["summary"]["held_lots"]) - set(
        parent.report["summary"]["held_lots"]
    ):
        return False
    return True


async def restore(session, ctx, bid, body):
    batch, _ = await load_batch(session, ctx, bid, write=True)
    latest = await head(session, ctx.org_id, batch.source)
    if batch.digest != body.digest or not batch.parent_id or not latest:
        raise HTTPException(409, "No matching previous snapshot")
    if batch.status == "restored" and latest.batch_id == batch.parent_id:
        return describe(batch, latest)
    if latest.batch_id != bid:
        raise HTTPException(409, "Only the active snapshot can be rolled back")
    parent = await session.get(ImportBatch, (ctx.org_id, batch.parent_id))
    if not parent or not freshness(parent):
        raise HTTPException(409, "The previous snapshot is missing or out of date.")
    await _access(session, ctx, parent.settings["references"], write=True)
    _point(latest, parent)
    batch.status = "restored"
    await audit(session, ctx, batch, "restored", reason=body.reason, parent=parent.id)
    if not _can_restore(batch, parent):
        raise HTTPException(409, "Rollback cannot remove a quality hold or restore stale data")
    return describe(batch, latest)


async def detail(session, ctx, bid):
    batch, current = await load_batch(session, ctx, bid)
    data = describe(batch, await head(session, ctx.org_id, batch.source), current)
    # The row view is permission-checked separately. Do not include raw source bytes here.
    settings = {
        key: batch.settings[key]
        for key in (
            "expected_rows", "allowed_sites", "mapping", "mapping_version",
            "currency_totals", "quantity_totals", "freshness_hours", "catalog_revision", "format",
        )
    }
    can_restore = data["active"] and batch.parent_id is not None
    if can_restore:
        parent = await session.get(ImportBatch, (ctx.org_id, batch.parent_id))
        can_restore = _can_restore(batch, parent)
        if can_restore:
            try:
                can_restore = await _access(session, ctx, parent.settings["references"])
            except HTTPException as exc:
                if exc.status_code not in {403, 404, 409}:
                    raise
                can_restore = False
    return {
        **data,
        "actor": batch.actor_id,
        "can_restore": can_restore,
        "settings": settings,
        "independent_quality_review": batch.settings["quality_closure"],
    }


async def rows(session, ctx, bid, offset, limit, status):
    batch, _ = await load_batch(session, ctx, bid)
    query = select(ImportRow).filter_by(org_id=ctx.org_id, batch_id=batch.id)
    if status:
        query = query.filter_by(status=status)
    records = await session.scalars(query.order_by(ImportRow.row_no).offset(offset).limit(limit))
    return {
        "rows": [
            {
                "row": r.row_no,
                "key": r.source_key,
                "revision": r.revision,
                "status": r.status,
                "reason": r.reason,
                "normalized": r.normalized,
                "digest": r.digest,
                "received_at": r.received_at,
            }
            for r in records
        ]
    }


async def batches(session, ctx, offset, limit):
    await member(session, ctx)
    grants = await permitted(session, ctx)
    latest = {s.source: s for s in await session.scalars(select(SourceHead).filter_by(org_id=ctx.org_id))}
    # Subtract authorized IDs before paginating. A page of hidden rows would
    # otherwise hide older permitted snapshots and disclose another program's volume.
    ungranted = ImportBatch.settings["references"].op("-")(cast(list(grants), ARRAY(Text)))
    query = (
        select(ImportBatch)
        .filter_by(org_id=ctx.org_id)
        .where(ungranted == {})
        .order_by(ImportBatch.created_at.desc(), ImportBatch.id)
    )
    visible = []
    result = (await session.scalars(query.offset(offset).limit(limit + 1))).all()
    for batch in result[:limit]:
        refs = batch.settings["references"]
        if set(refs) <= grants.keys():
            current = await _access(session, ctx, refs)
            visible.append(describe(batch, latest.get(batch.source), current, short=True))
    return {"imports": visible, "more": len(result) > limit}


async def planning_sources(session, org_id, usage_id, version):
    """Return only the identity and hold state for an already authorized usage."""
    batch, latest, line = ImportBatch, SourceHead, ImportRow
    published = await session.scalars(
        select(batch)
        .join_from(batch, latest, and_(batch.org_id == latest.org_id, batch.id == latest.batch_id))
        .where(
            batch.org_id == org_id,
            batch.settings["references"][usage_id]["usage_version"].astext.is_not(None),
        )
    )
    records = {item.id: item for item in published}
    if not records:
        return []
    rows = await session.execute(
        select(line.batch_id, line.normalized).where(
            line.org_id == org_id,
            line.batch_id.in_(records.keys()),
            line.normalized["usage_id"].astext == usage_id,
            line.tombstone.is_(False),
        )
    )
    snapshots = {}
    held = {bid: set(record.report["summary"].get("held_lots", [])) for bid, record in records.items()}
    for batch_id, fields in rows:
        record = records[batch_id]
        item = snapshots.setdefault(
            record.source,
            {
                "source": record.source,
                "snapshot_hash": record.snapshot_hash,
                "current": freshness(record),
                "held": False,
            },
        )
        if (
            int(fields["usage_version"]) != version
            or fields.get("valid_until")
            and timestamp(fields["valid_until"]) <= now()
        ):
            item["current"] = False
        if record.source == "quality" and fields.get("lot") in held[batch_id]:
            item["held"] = True
    return [snapshots[source] for source in sorted(snapshots)]
