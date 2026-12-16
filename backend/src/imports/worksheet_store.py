"""Unverified buyer worksheets share the import journal but can never become a source head."""

import csv
from datetime import UTC, date, datetime, time
from typing import Annotated, Literal

from fastapi import HTTPException, Response
from pydantic import Field
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool
from ulid import ULID

from src.db.imports import ImportBatch, ImportRow
from src.services.usage_access import lock_key, now

from . import service, worksheet
from .contracts import Input, Name
from .lineage import preview_digest


class File(Input):
    content: Annotated[str, Field(min_length=1, max_length=8_000_000)]
    delimiter: Literal["comma", "semicolon", "tab"]
    header: Annotated[int, Field(ge=1, le=25)]
    kind: Literal["stock", "pairs"]


class Check(File):
    mapping: dict[Name, Name] = Field(max_length=6)
    numbers: Literal["plain", "period", "comma"]
    label: Name
    sample: bool = False
    as_of: Annotated[str, Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]
    unit_confirmed: bool = False
    single_site: Name | None = None
    reservations_excluded: bool = False
    capacity: Annotated[int, Field(ge=0, le=100_000_000)] | None = None
    assumed_yield: Annotated[int, Field(ge=1, le=100)] | None = None
    previous: Annotated[str, Field(pattern=r"^[0-9A-HJKMNP-TV-Z]{26}$")] | None = None


async def inspect(session, ctx, body: File):
    await service.member(session, ctx)
    try:
        return await run_in_threadpool(
            worksheet.columns, body.content, body.kind, body.delimiter, body.header
        )
    except (csv.Error, ValueError) as exc:
        raise HTTPException(422, str(exc)[:240]) from exc


async def _next(session, org, bid):
    return await session.scalar(
        select(ImportBatch.id).filter_by(org_id=org, source="worksheet", parent_id=bid)
    )


def _intact(batch):
    return batch.settings.get("preview_sha256") == preview_digest(batch)


async def _report(session, ctx, bid):
    batch = await session.get(ImportBatch, (ctx.org_id, bid))
    if not batch or batch.source != "worksheet":
        raise service.missing()
    if not await run_in_threadpool(_intact, batch):
        raise HTTPException(409, "The recorded worksheet changed. Check a fresh export.")
    rows = list(
        await session.scalars(
            select(ImportRow.normalized).filter_by(org_id=ctx.org_id, batch_id=bid).order_by(ImportRow.row_no)
        )
    )
    evidence = {**batch.report["worksheet"], "rows": rows}
    if (
        len(rows) != batch.row_count
        or await run_in_threadpool(worksheet.checksum, evidence) != batch.settings["evidence_sha256"]
    ):
        raise HTTPException(409, "The recorded rows changed. Check a fresh export.")
    return batch, evidence


async def detail(session, ctx, bid):
    await service.member(session, ctx)
    batch, evidence = await _report(session, ctx, bid)
    return {
        "id": batch.id,
        "actor": batch.actor_id,
        "created_at": batch.created_at,
        "training": worksheet.is_practice(evidence),
        "evidence": evidence,
        "next_id": await _next(session, ctx.org_id, bid),
        "evidence_sha256": batch.settings["evidence_sha256"],
    }


async def download(session, ctx, bid, digest):
    await service.member(session, ctx)
    batch, evidence = await _report(session, ctx, bid)
    if digest != batch.settings["evidence_sha256"]:
        raise HTTPException(409, "The requested evidence differs from the saved worksheet.")
    return Response(
        content=await run_in_threadpool(worksheet.encoded, evidence),
        media_type="application/json",
        headers={
            "Cache-Control": "private, no-store",
            "Content-Disposition": f'attachment; filename="worksheet-{digest[:12]}.json"',
            "X-Content-Type-Options": "nosniff",
        },
    )


def _prepare(body, previous_sha):
    try:
        as_of = datetime.combine(date.fromisoformat(body.as_of), time(), UTC)
        if as_of > now() or not body.label.strip():
            raise ValueError("Enter a worksheet name and a data date no later than today.")
        policy = body.model_dump(exclude={"content"})
        policy["previous_sha256"] = previous_sha
        evidence = worksheet.calculate(body.content, policy)
    except (csv.Error, ValueError) as exc:
        raise HTTPException(422, str(exc)[:240]) from exc
    signature = worksheet.checksum(evidence)
    rows = evidence.pop("rows")
    rejected = sum(bool(r["reason"]) for r in rows)
    report = {
        "worksheet": evidence,
        "counts": {
            "received": len(rows),
            "rejected": rejected,
            "accepted": len(rows) - rejected,
            "duplicates": 0,
            "unchanged": 0,
        },
        "issues": ["Resolve all rejected rows before using this calculation."] if rejected else [],
        "publishable": False,
        "totals_by_currency_unit": [],
    }
    return as_of, signature, rows, report


async def save(session, ctx, body: Check):
    await service.member(session, ctx, write=True)
    parent_sha = None
    correcting_ordinary = False
    if body.previous:
        await lock_key(session, "worksheet-correction", ctx.org_id, body.previous)
        parent, _ = await _report(session, ctx, body.previous)
        if parent.report["worksheet"]["policy"]["kind"] != body.kind:
            raise HTTPException(409, "A correction must use the original worksheet type.")
        correcting_ordinary = not worksheet.is_practice(parent.report["worksheet"])
        if not correcting_ordinary:
            body = body.model_copy(update={"sample": True})
        parent_sha = parent.settings["evidence_sha256"]
    as_of, signature, rows, report = await run_in_threadpool(_prepare, body, parent_sha)
    digest = worksheet.checksum([ctx.org_id, "worksheet", signature])
    await lock_key(session, "worksheet", ctx.org_id, digest)
    replay = await session.scalar(select(ImportBatch).filter_by(org_id=ctx.org_id, digest=digest))
    if replay:
        await _report(session, ctx, replay.id)
        return {"id": replay.id}
    if correcting_ordinary and report["worksheet"]["policy"]["sample"]:
        raise HTTPException(
            409, "Start a separate worksheet for practice. A sample cannot replace an ordinary worksheet."
        )
    if body.previous and await _next(session, ctx.org_id, body.previous):
        raise HTTPException(409, "Another correction exists. Open the latest worksheet from import history.")

    batch = ImportBatch(
        org_id=ctx.org_id,
        id=str(ULID()),
        source="worksheet",
        schema_version=1,
        mapping_version="v1",
        actor_id=ctx.user_id,
        digest=digest,
        file_hash=report["worksheet"]["file_sha256"],
        as_of=as_of,
        cursor=body.label,
        complete=False,
        row_count=len(rows),
        settings={"references": {}, "evidence_sha256": signature},
        status="blocked" if report["issues"] else "ready",
        report=report,
        parent_id=body.previous,
    )
    batch.settings = {**batch.settings, "preview_sha256": preview_digest(batch)}
    session.add(batch)
    await session.flush()
    await service._batch_insert(
        session,
        ImportRow,
        [
            {
                "org_id": ctx.org_id,
                "batch_id": batch.id,
                "row_no": r["line"],
                "normalized": r,
                "source_key": str(r["line"]),
                "revision": signature,
                "original_unit": r["fields"].get("unit"),
                "digest": r["row_sha256"],
                "tombstone": False,
                "status": "rejected" if r["reason"] else "accepted",
                "reason": r["reason"],
            }
            for r in rows
        ],
    )
    await service.audit(session, ctx, batch, "worksheet", counts=report["counts"], previous=body.previous)
    return {"id": batch.id}
