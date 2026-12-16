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
from src.services.quality import planning_inspections_held
from src.services.usage_access import lock_key, now, permitted, principal, require_usage

from .contracts import Preview, effective, timestamp
from .lineage import lineage, preview_digest, staged_digest
from .practice import MARKER, fictional, is_example, local_signing_key, restriction
from .quality import InspectionRow, approve_rows, identity, required_reviews
from .reconcile import reconcile

# Rule changes require a new preview even when the export bytes and schema are unchanged.
RECONCILIATION_VERSIONS = {"mes": 2, "sourcing": 3, "quality": 2}
RECHECK = "Reconciliation rules changed. Preview the complete file again before using it."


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
        {"source": batch.source, "digest": batch.digest, "training": fictional(batch), **extra},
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


async def _access(session, ctx, references, *, write=False):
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
    if batch.source == "worksheet":
        raise HTTPException(409, "Worksheets are read-only. Open the worksheet check from import history.")
    if write:
        await lock_key(session, "import-source", ctx.org_id, batch.source)
        await session.refresh(batch, with_for_update=True)
    current = await _access(session, ctx, batch.settings["references"], write=write)
    return batch, current


async def head(session, org, source):
    return await session.get(SourceHead, (org, source), populate_existing=True)


def _current_rules(batch):
    required = RECONCILIATION_VERSIONS.get(batch.source)
    return required is None or batch.settings.get("reconciliation_version") == required


def freshness(batch):
    return _current_rules(batch) and batch.as_of >= now() - timedelta(hours=batch.settings["freshness_hours"])


async def active_origins(session, org):
    # One row per active source. Worksheets and unpublished drafts do not commit a workspace.
    statement = (
        select(ImportBatch.cursor, ImportBatch.settings["training"].as_boolean())
        .join_from(
            ImportBatch,
            SourceHead,
            and_(ImportBatch.org_id == SourceHead.org_id, ImportBatch.id == SourceHead.batch_id),
        )
        .where(ImportBatch.org_id == org)
    )
    return frozenset(is_example(cursor, training) for cursor, training in await session.execute(statement))


def describe(batch, latest, current=True, *, short=False, origins=frozenset()):
    active = bool(latest and latest.batch_id == batch.id)
    report = batch.report
    training = fictional(batch)
    blocked = None if batch.source == "worksheet" else restriction(training, origins)
    if not _current_rules(batch):
        blocked = blocked or RECHECK
    fresh = batch.source != "worksheet" and freshness(batch) and current
    gate = (
        batch.status == "ready"
        and report["publishable"]
        and not blocked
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
        "status": "blocked" if blocked and (batch.status == "ready" or active) else batch.status,
        "training": training,
        "published_at": batch.published_at,
        "snapshot_hash": batch.snapshot_hash,
        "last_complete": latest.as_of if latest else None,
        "active": active,
        "fresh": fresh,
        "publishable": gate,
        "external_writes": 0,
        "counts": report["counts"],
        "issues": [*report["issues"], blocked] if blocked else report["issues"],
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


async def preview(session, ctx, body: Preview):
    await member(session, ctx, write=True)
    as_of = timestamp(body.as_of)
    if as_of > now() + timedelta(minutes=5):
        raise HTTPException(422, "Snapshot is dated in the future")
    file_hash = hashlib.sha256(body.content.encode()).hexdigest()
    metadata = body.model_dump(exclude={"content", "training"})
    if body.source in RECONCILIATION_VERSIONS:
        metadata["reconciliation_version"] = RECONCILIATION_VERSIONS[body.source]
    # Omit the training flag for ordinary exports so their retries keep the same digest.
    if is_example(body.cursor, body.training) or MARKER in body.content:
        metadata["training"] = True
    signature = digest([ctx.org_id, ctx.user_id, metadata, file_hash])
    await lock_key(session, "import-preview", ctx.org_id, signature)
    replay = await session.scalar(select(ImportBatch).filter_by(org_id=ctx.org_id, digest=signature))
    latest = await head(session, ctx.org_id, body.source)
    origins = await active_origins(session, ctx.org_id)
    if replay:
        current = await _access(session, ctx, replay.settings["references"])
        return describe(replay, latest, current, origins=origins)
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
    approvals, quality_rows = {}, {}
    if body.source == "quality":
        approvals, quality_rows = required_reviews(
            records, previous, as_of, report["issues"], prior.settings.get("quality_rows", {}) if prior else {}
        )
    report["publishable"] = report["publishable"] and not report["issues"]
    settings = {
        **metadata,
        "references": refs,
        "quality_closure": bool(approvals),
        "quality_scopes": approvals,
        "quality_rows": quality_rows,
        "staged_sha256": await run_in_threadpool(staged_digest, records),
    }
    if refs and report["publishable"]:
        settings["lineage"] = await run_in_threadpool(lineage, body, records, report["summary"])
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
        settings=settings,
        report=report,
        status="ready" if report["publishable"] else "blocked",
        parent_id=latest.batch_id if latest else None,
    )
    batch.settings = {**settings, "preview_sha256": preview_digest(batch)}
    session.add(batch)
    await session.flush()
    await _batch_insert(
        session, ImportRow, [{"org_id": ctx.org_id, "batch_id": batch.id, **row} for row in records]
    )
    await audit(session, ctx, batch, "preview", counts=report["counts"])
    return describe(batch, latest, origins=origins)


async def publish(session, ctx, bid, signature):
    batch, _ = await load_batch(session, ctx, bid, write=True)
    latest = await head(session, ctx.org_id, batch.source)
    if batch.digest != signature:
        raise HTTPException(409, "File digest changed")
    # A different source can publish between preview and confirmation. Serialize that first choice.
    await lock_key(session, "import-origin", ctx.org_id)
    if blocked := restriction(fictional(batch), await active_origins(session, ctx.org_id)):
        raise HTTPException(409, blocked)
    if not _current_rules(batch):
        raise HTTPException(409, RECHECK)
    if batch.status == "published" and latest and latest.batch_id == batch.id:
        return {**describe(batch, latest), "applied": 0, "unchanged": batch.row_count}
    if not describe(batch, latest)["publishable"]:
        raise HTTPException(409, "Blocked or superseded file. Preview a corrected snapshot.")
    if preview_digest(batch) != batch.settings.get("preview_sha256"):
        raise HTTPException(409, "The staging controls changed. Preview a corrected export.")
    if batch.settings["quality_closure"]:
        if ctx.user_id == batch.actor_id:
            raise HTTPException(403, "An independent quality reviewer must publish this correction")
        bindings = await approve_rows(
            session, ctx, batch.settings["quality_scopes"], batch.settings["quality_rows"]
        )
        batch.settings = {**batch.settings, "quality_rows": bindings}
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
    if len(rows) != batch.row_count or await run_in_threadpool(staged_digest, rows) != batch.settings.get(
        "staged_sha256"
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
    if not parent or not freshness(parent) or fictional(batch) != fictional(parent):
        return False
    if fictional(parent) and not local_signing_key():
        return False
    if batch.source == "quality":

        def holds(item):
            return {digest(identity(row)) for row in item.report["summary"].get("held_inspections", [])}

        if "held_inspections" not in batch.report["summary"] or holds(batch) - holds(parent):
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
    data = describe(
        batch,
        await head(session, ctx.org_id, batch.source),
        current,
        origins=await active_origins(session, ctx.org_id),
    )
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
        "staged_sha256": batch.settings.get("staged_sha256"),
        "linked_usages": len(batch.settings["references"]),
        "lineage": batch.settings.get("lineage", {}),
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
                "original_unit": r.original_unit,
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
    origins = await active_origins(session, ctx.org_id)
    result = (await session.scalars(query.offset(offset).limit(limit + 1))).all()
    for batch in result[:limit]:
        refs = batch.settings["references"]
        if set(refs) <= grants.keys():
            current = await _access(session, ctx, refs)
            visible.append(describe(batch, latest.get(batch.source), current, short=True, origins=origins))
    return {"imports": visible, "more": len(result) > limit}


async def planning_sources(session, ctx, usage_id, version):
    """Return dependencies, hold state and unpriced balances for one authorized usage."""
    org_id = ctx.org_id
    batch, latest, line = ImportBatch, SourceHead, ImportRow
    published = await session.scalars(
        select(batch)
        .join_from(batch, latest, and_(batch.org_id == latest.org_id, batch.id == latest.batch_id))
        .where(
            batch.org_id == org_id,
            batch.settings["references"][usage_id]["usage_version"].astext.is_not(None),
        )
    )
    snapshots = []
    instant = now()
    for record in published:
        ref = record.settings["references"][usage_id]
        linked = record.settings.get("lineage", {}).get(usage_id)
        if linked is None:
            # A removed reference contributes no evidence. Legacy snapshots need another preview.
            if "lineage" in record.settings:
                continue
            linked = {"linked_rows": 0, "dependency_rows": 0, "snapshot_hash": record.snapshot_hash}
        training = fictional(record)
        current = (
            (not training or local_signing_key() is not None)
            and bool(linked["linked_rows"])
            and ref["usage_version"] == version
            and freshness(record)
            and effective(linked, instant)
        )
        item = {
            "source": record.source,
            **({"training": True} if training else {}),
            "mapping_version": record.mapping_version,
            "schema_version": record.schema_version,
            "current": current,
            "held": False,
            **linked,
        }
        if record.source == "quality":
            bindings = record.settings.get("quality_rows", {})
            selected = await session.execute(
                select(line.normalized, line.digest, line.source_key)
                .where(
                    line.org_id == org_id,
                    line.batch_id == record.id,
                    line.normalized["usage_id"].astext == usage_id,
                    line.status != "duplicate",
                    line.tombstone.is_(False),
                )
                .order_by(line.digest)
            )
            rows = [InspectionRow(row, sha, bindings.get(key)) for row, sha, key in selected]
            item["deviations"] = sum(row.normalized["kind"] == "deviation" for row in rows)
            item["held"] = len(rows) != linked["linked_rows"] or await planning_inspections_held(
                session, org_id, usage_id, rows, instant
            )
            reviews = [row.approval for row in rows if isinstance(row.approval, dict) and "reviewer" in row.approval]
            if reviews:
                item["snapshot_hash"] = digest([item["snapshot_hash"], reviews])
        snapshots.append(item)
    return sorted(snapshots, key=lambda item: item["source"])
