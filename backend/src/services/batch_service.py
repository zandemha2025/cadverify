"""Batch service -- create, extract, query, and export batch operations.

Handles batch creation, ZIP extraction with bomb protection, CSV manifest
parsing, progress queries, atomic counter updates, and CSV export.
"""
from __future__ import annotations

import csv
import io
import logging
import os
import tempfile
import zipfile
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import AsyncGenerator, Optional, overload

from sqlalchemy import and_, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from ulid import ULID

from src.auth.org_context import caller_org_subquery
from src.db.models import Analysis, Batch, BatchItem, CostDecision

logger = logging.getLogger("cadverify.batch_service")

_TRUTHY = {"1", "true", "yes", "on"}


def _flag(name: str, default: str) -> bool:
    return os.getenv(name, default).strip().lower() in _TRUTHY


class ZipTooLargeError(ValueError):
    """Uploaded ZIP exceeded the configured size cap (streamed, early-rejected)."""


class ManifestTooLargeError(ValueError):
    """Uploaded CSV manifest exceeded its small authoritative byte cap."""


# ---------------------------------------------------------------------------
# Constants (from env vars)
# ---------------------------------------------------------------------------

BATCH_MAX_ITEMS = int(os.getenv("BATCH_MAX_ITEMS", "10000"))
BATCH_MAX_ZIP_BYTES = int(os.getenv("BATCH_MAX_ZIP_BYTES", str(5 * 1024**3)))
BATCH_MAX_FILE_BYTES = int(os.getenv("BATCH_MAX_FILE_BYTES", str(100 * 1024**2)))
# Manifests contain metadata for at most BATCH_MAX_ITEMS rows and never need to
# scale with the ZIP payload. A 2 MiB default leaves ample room for 10,000 CSV
# rows while bounding multipart form memory independently of the 5 GiB ZIP cap.
BATCH_MAX_MANIFEST_BYTES = int(
    os.getenv("BATCH_MAX_MANIFEST_BYTES", str(2 * 1024**2))
)
# A 5 GiB ZIP plus at most 10 GiB of expanded CAD stays within the common
# 20 GiB Fargate ephemeral-disk budget when direct preparation concurrency is
# the safe default of one. Operators with a deliberately different workload /
# disk budget can set BATCH_MAX_UNCOMPRESSED_BYTES explicitly.
BATCH_MAX_UNCOMPRESSED_BYTES = int(
    os.getenv(
        "BATCH_MAX_UNCOMPRESSED_BYTES",
        str(min(10 * 1024**3, max(BATCH_MAX_ZIP_BYTES, 2 * BATCH_MAX_ZIP_BYTES))),
    )
)
MAX_COMPRESSION_RATIO = 100
# Keep one batch inside the worker's 12-job execution pool. These are product
# invariants rather than tuning hints: values outside this range are rejected at
# the API boundary, rechecked by the service, and constrained in PostgreSQL.
MIN_BATCH_CONCURRENCY = 1
MAX_BATCH_CONCURRENCY = 12
DEFAULT_BATCH_CONCURRENCY = int(os.getenv("DEFAULT_BATCH_CONCURRENCY", "10"))
if not MIN_BATCH_CONCURRENCY <= DEFAULT_BATCH_CONCURRENCY <= MAX_BATCH_CONCURRENCY:
    raise RuntimeError(
        "DEFAULT_BATCH_CONCURRENCY must be between "
        f"{MIN_BATCH_CONCURRENCY} and {MAX_BATCH_CONCURRENCY}"
    )
BATCH_BLOB_DIR = os.getenv("BATCH_BLOB_DIR", "/data/blobs/batch")
VALID_EXTENSIONS = {".stl", ".step", ".stp", ".iges", ".igs"}
NATIVE_CAD_EXTENSIONS = {
    ".sldprt",
    ".sldasm",
    ".slddrw",
    ".prt",
    ".asm",
    ".ipt",
    ".iam",
    ".catpart",
    ".catproduct",
    ".x_t",
    ".x_b",
    ".sat",
    ".sab",
    ".jt",
    ".3dxml",
}
DRAWING_EXTENSIONS = {".dwg", ".dxf", ".drw", ".idw"}
CAD_TRIAGE_EXTENSIONS = NATIVE_CAD_EXTENSIONS | DRAWING_EXTENSIONS

_VALID_PRIORITIES = {"low", "normal", "high"}
_CSV_EXPORT_PAGE_SIZE = 200


def validate_batch_concurrency_limit(value: Optional[int]) -> int:
    """Return the effective per-batch concurrency or reject it.

    This intentionally does not use ``value or default``: zero and negative
    values are invalid requests, not aliases for the default.
    """

    effective = DEFAULT_BATCH_CONCURRENCY if value is None else value
    if isinstance(effective, bool) or not isinstance(effective, int):
        raise ValueError("concurrency_limit must be an integer")
    if not MIN_BATCH_CONCURRENCY <= effective <= MAX_BATCH_CONCURRENCY:
        raise ValueError(
            "concurrency_limit must be between "
            f"{MIN_BATCH_CONCURRENCY} and {MAX_BATCH_CONCURRENCY}"
        )
    return effective


def _batch_store():
    """Return the configured durable store for extracted batch objects."""
    from src.storage import get_object_store

    return get_object_store(
        "batch",
        default_root=os.getenv("BATCH_BLOB_DIR", BATCH_BLOB_DIR),
    )


def _batch_key(batch_ulid: str, filename: str) -> str:
    if not batch_ulid or "/" in batch_ulid or "\\" in batch_ulid or batch_ulid in {".", ".."}:
        raise ValueError("invalid batch identifier for object storage")
    if not filename or os.path.basename(filename) != filename or filename in {".", ".."}:
        raise ValueError("invalid batch filename for object storage")
    return f"{batch_ulid}/{filename}"


def read_batch_blob(batch_ulid: str, filename: str) -> bytes:
    """Read an extracted batch object from local disk or the configured S3 store."""
    return _batch_store().get(_batch_key(batch_ulid, filename))


def delete_batch_blob(batch_ulid: str, filename: str) -> None:
    """Delete one extracted batch object (idempotent)."""
    _batch_store().delete(_batch_key(batch_ulid, filename))

# W3 cost-batch job type. BATCH_COST_ENABLED gates the cost path at create time
# (default ON); when off, a cost batch is rejected 501 (mirrors S3 honesty).
VALID_JOB_TYPES = {"dfm", "cost"}

# Cost-manifest validity vectors — mirror the POST /validate/cost validators
# (routes.py ``_REGIONS`` / ``_MATERIAL_CLASSES`` / ``_MAX_QTYS`` / ``_MAX_QTY``)
# so a manifest-supplied value is accepted iff the live cost route would accept
# it. Kept as literals here (not imported from the API layer) to avoid a
# service→router import cycle; they are stable domain enums.
_COST_VALID_REGIONS = {"US", "EU", "MX", "CN", "IN", "SA"}
_COST_VALID_MATERIAL_CLASSES = {
    "polymer", "aluminum", "steel", "stainless", "titanium",
}
_COST_MAX_QTYS = 6
_COST_MAX_QTY = 10_000_000


def _nullable_api_key_id(api_key_id: Optional[int]) -> Optional[int]:
    """Return a real API-key FK, or NULL for dashboard-session auth.

    Dashboard sessions intentionally use ``0`` as an in-memory sentinel. It is
    never a row in ``api_keys`` and therefore must not cross the persistence
    boundary into nullable foreign-key columns.
    """
    return api_key_id or None


# ---------------------------------------------------------------------------
# Batch CRUD
# ---------------------------------------------------------------------------


async def create_batch(
    session: AsyncSession,
    user_id: int,
    input_mode: str,
    webhook_url: Optional[str] = None,
    webhook_secret: Optional[str] = None,
    concurrency_limit: Optional[int] = None,
    api_key_id: Optional[int] = None,
    job_type: str = "dfm",
) -> Batch:
    """Create a Batch row with status='pending'. Returns the Batch object."""
    from src.auth.org_context import resolve_org

    from src.services.webhook_service import seal_webhook_secret

    effective_concurrency = validate_batch_concurrency_limit(concurrency_limit)
    batch = Batch(
        ulid=str(ULID()),
        user_id=user_id,
        org_id=await resolve_org(session, user_id),
        input_mode=input_mode,
        job_type=job_type,
        webhook_url=webhook_url,
        # Stored sealed (Fernet, the connector-credential key); never plaintext.
        webhook_secret=seal_webhook_secret(webhook_secret),
        concurrency_limit=effective_concurrency,
        api_key_id=_nullable_api_key_id(api_key_id),
    )
    session.add(batch)
    await session.flush()

    # Audit: batch.submitted
    from src.services.audit_service import emit_event
    await emit_event(
        session,
        actor_id=user_id,
        action="batch.submitted",
        resource_type="batch",
        resource_id=batch.ulid,
        detail={"input_mode": input_mode, "job_type": job_type},
        org_id=batch.org_id,
    )

    return batch


# ---------------------------------------------------------------------------
# ZIP extraction with bomb protection
# ---------------------------------------------------------------------------


async def stream_upload_to_tempfile(
    upload,
    max_bytes: int,
    chunk_size: int = 1024 * 1024,
) -> str:
    """Stream an UploadFile to a temp file, rejecting once *max_bytes* exceeded.

    F-ARCH-9: the old path did ``await file.read()`` -- pulling the entire
    (potentially multi-GB) ZIP into RAM before checking the size cap. We now
    stream in chunks and reject as soon as the cumulative size crosses the cap,
    so an oversized upload never fully materializes in memory.

    Returns the temp file path (caller owns cleanup on success). On rejection the
    partial temp file is removed and ``ZipTooLargeError`` is raised.
    """
    fd, path = tempfile.mkstemp(suffix=".zip", prefix="cv_batch_")
    total = 0
    try:
        with os.fdopen(fd, "wb") as out:
            while True:
                chunk = await upload.read(chunk_size)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise ZipTooLargeError(
                        f"ZIP upload exceeds maximum size of {max_bytes} bytes"
                    )
                out.write(chunk)
    except BaseException:
        try:
            os.unlink(path)
        except OSError:
            pass
        raise
    return path


async def read_manifest_upload_bounded(
    upload,
    max_bytes: int | None = None,
    chunk_size: int = 64 * 1024,
) -> bytes:
    """Read a small manifest without ever buffering more than its cap + 1.

    ``UploadFile.read(n)`` is normally exact for the spooled multipart file,
    but the loop also handles short reads from test or alternate file objects.
    The extra byte makes the limit authoritative without an unbounded EOF read.
    """
    limit = BATCH_MAX_MANIFEST_BYTES if max_bytes is None else int(max_bytes)
    if limit <= 0:
        raise ValueError("manifest byte limit must be positive")
    read_size = max(1, min(int(chunk_size), limit + 1))
    content = bytearray()
    while len(content) <= limit:
        remaining = limit + 1 - len(content)
        chunk = await upload.read(min(read_size, remaining))
        if not chunk:
            return bytes(content)
        content.extend(chunk)
    raise ManifestTooLargeError(
        f"Manifest exceeds maximum size of {limit} bytes"
    )


def _dedup_name(base: str, seen: set[str]) -> str:
    """Return a name unique within *seen*, suffixing ``_1``, ``_2`` on collision.

    Prevents the F-ARCH-9 silent collapse: two archive entries with the same
    basename in different folders (``a/part.stl`` + ``b/part.stl``) used to
    overwrite each other on disk and produce two items pointing at one file.
    """
    if base not in seen:
        seen.add(base)
        return base
    stem, ext = os.path.splitext(base)
    i = 1
    while True:
        candidate = f"{stem}_{i}{ext}"
        if candidate not in seen:
            seen.add(candidate)
            return candidate
        i += 1


def _unsupported_cad_error(ext: str) -> str:
    kind = "drawing" if ext in DRAWING_EXTENSIONS else "native CAD"
    conversion_guidance = "drawings require conversion before processing."
    return (
        f"Unsupported {kind} file type {ext or '(none)'}. "
        "Upload STL, STEP/STP, or IGES/IGS for batch analysis; native CAD and "
        f"{conversion_guidance}"
    )


def _extract_zipfile(zf: zipfile.ZipFile, batch_ulid: str) -> list[dict]:
    """Core extraction shared by the bytes- and path-based entry points.

    Enforces:
    - Max items (BATCH_MAX_ITEMS)
    - Per-file size limit (BATCH_MAX_FILE_BYTES)
    - Compression ratio limit (MAX_COMPRESSION_RATIO) for zip bomb protection
    - Path traversal prevention via os.path.basename()
    - Basename dedup so same-named files in different folders don't collapse
      (BATCH_ZIP_DEDUP, default on)
    """
    results: list[dict] = []
    from src.storage import LocalObjectStore

    store = _batch_store()

    dedup = _flag("BATCH_ZIP_DEDUP", "1")
    seen: set[str] = set()

    cad_entries = []
    for info in zf.infolist():
        if info.is_dir():
            continue
        base = os.path.basename(info.filename)
        if not base:
            continue
        ext = os.path.splitext(base)[1].lower()
        if ext not in VALID_EXTENSIONS and ext not in CAD_TRIAGE_EXTENSIONS:
            continue  # skip non-CAD silently
        # Assign the final on-disk name up front (deduped) so both skip records
        # and extracted files carry a distinct, stable filename.
        safe_name = _dedup_name(base, seen) if dedup else base
        cad_entries.append((info, safe_name, ext))

    if len(cad_entries) > BATCH_MAX_ITEMS:
        raise ValueError(
            f"ZIP contains {len(cad_entries)} CAD files, "
            f"exceeding limit of {BATCH_MAX_ITEMS}"
        )

    total_uncompressed_bytes = sum(info.file_size for info, _name, _ext in cad_entries)
    if total_uncompressed_bytes > BATCH_MAX_UNCOMPRESSED_BYTES:
        raise ValueError(
            f"ZIP expands to {total_uncompressed_bytes} total uncompressed CAD bytes, "
            f"exceeding limit of {BATCH_MAX_UNCOMPRESSED_BYTES}; split the workload "
            "into smaller ZIP batches"
        )

    try:
        for info, safe_name, ext in cad_entries:
            if ext in CAD_TRIAGE_EXTENSIONS:
                results.append({
                    "filename": safe_name,
                    "status": "skipped",
                    "error": _unsupported_cad_error(ext),
                    "size": info.file_size,
                })
                continue

            # Pre-check uncompressed size
            if info.file_size > BATCH_MAX_FILE_BYTES:
                results.append({
                    "filename": safe_name,
                    "status": "skipped",
                    "error": f"File size {info.file_size} exceeds limit {BATCH_MAX_FILE_BYTES}",
                })
                continue

            # Compression ratio check (zip bomb protection)
            if info.compress_size > 0:
                ratio = info.file_size / info.compress_size
                if ratio > MAX_COMPRESSION_RATIO:
                    raise ValueError(
                        f"Compression ratio {ratio:.0f}:1 for '{safe_name}' "
                        f"exceeds limit {MAX_COMPRESSION_RATIO}:1 (possible zip bomb)"
                    )

            key = _batch_key(batch_ulid, safe_name)
            with zf.open(info) as src:
                locator = store.put(
                    key,
                    src,
                    content_type="application/octet-stream",
                )
            path = store.local_path(key) if isinstance(store, LocalObjectStore) else locator
            results.append({
                "filename": safe_name,
                "path": path,
                "object_key": key,
                "size": info.file_size,
            })
    except BaseException:
        # A rejected archive must not leave a partially persisted customer batch.
        store.delete_prefix(batch_ulid)
        raise

    return results


def extract_zip_to_items(zip_bytes: bytes, batch_ulid: str) -> list[dict]:
    """Extract valid CAD files from an in-memory ZIP archive to disk."""
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        return _extract_zipfile(zf, batch_ulid)


def extract_zip_path_to_items(zip_path: str, batch_ulid: str) -> list[dict]:
    """Extract valid CAD files from a ZIP on disk (streamed upload path).

    zipfile reads entries lazily from the file, so the whole archive is never
    held in RAM -- the counterpart to stream_upload_to_tempfile().
    """
    with zipfile.ZipFile(zip_path, "r") as zf:
        return _extract_zipfile(zf, batch_ulid)


# ---------------------------------------------------------------------------
# CSV manifest parsing
# ---------------------------------------------------------------------------


def parse_csv_manifest(csv_content: str, *, validate_cost: bool = False) -> list[dict]:
    """Parse a CSV manifest with columns: filename, process_types, rule_pack, priority.

    'filename' is required; others are optional with sensible defaults.
    Raises ValueError on missing filename column or invalid priority values.

    When *validate_cost* is True (a cost batch), the optional cost columns
    ``quantities`` (semicolon-separated ints, e.g. "1;100;1000"), ``region``,
    ``material_class`` and ``shop`` are parsed and validated against the SAME
    vectors the live POST /validate/cost route accepts — an invalid value raises
    ``ValueError`` naming the 1-indexed row, which the router turns into a
    structured 400. Missing values stay ``None`` → the worker uses engine
    defaults. DFM batches (validate_cost False) ignore these columns entirely, so
    their behaviour is byte-identical.
    """
    reader = csv.DictReader(io.StringIO(csv_content))
    if reader.fieldnames is None or "filename" not in reader.fieldnames:
        raise ValueError("CSV manifest must contain a 'filename' column")

    items: list[dict] = []
    for row_num, row in enumerate(reader, start=2):  # start=2 for 1-indexed + header
        filename = (row.get("filename") or "").strip()
        if not filename:
            raise ValueError(f"Row {row_num}: missing filename")

        priority = (row.get("priority") or "normal").strip().lower()
        if priority not in _VALID_PRIORITIES:
            raise ValueError(
                f"Row {row_num}: invalid priority '{priority}'. "
                f"Valid: {sorted(_VALID_PRIORITIES)}"
            )

        item = {
            "filename": filename,
            "process_types": (row.get("process_types") or "").strip() or None,
            "rule_pack": (row.get("rule_pack") or "").strip() or None,
            "priority": priority,
        }

        if validate_cost:
            item.update(_parse_cost_manifest_fields(row, row_num))

        items.append(item)

    return items


def merge_manifest_metadata(
    items_data: list[dict],
    manifest_items: list[dict],
    *,
    job_type: str,
) -> None:
    """Merge optional manifest columns into extracted ZIP items by filename.

    This is the exact metadata merge used by direct-upload preparation. The
    proxied route retains its existing inline merge so its request path remains
    byte-compatible while both paths share the same field semantics.
    """
    manifest_map = {item["filename"]: item for item in manifest_items}
    for item in items_data:
        if item.get("status") == "skipped":
            continue
        metadata = manifest_map.get(item["filename"], {})
        item["process_types"] = metadata.get("process_types")
        item["rule_pack"] = metadata.get("rule_pack")
        item["priority"] = metadata.get("priority", "normal")
        if job_type == "cost":
            item["quantities"] = metadata.get("quantities")
            item["region"] = metadata.get("region")
            item["material_class"] = metadata.get("material_class")
            item["shop"] = metadata.get("shop")


def _parse_cost_manifest_fields(row: dict, row_num: int) -> dict:
    """Validate + normalize the cost columns of one manifest row.

    Returns ``{"quantities","region","material_class","shop"}`` (each None when
    the column is absent/blank → engine default at cost time). Raises ValueError
    naming *row_num* on any invalid value, matching the route's fail-fast 400.
    """
    # quantities: a semicolon-separated list of ints inside one cell.
    raw_qty = (row.get("quantities") or "").strip()
    quantities: Optional[str] = None
    if raw_qty:
        toks = [t.strip() for t in raw_qty.split(";") if t.strip()]
        parsed: list[int] = []
        for tok in toks:
            try:
                v = int(tok)
            except ValueError:
                raise ValueError(
                    f"Row {row_num}: invalid quantity '{tok}' (must be an integer)"
                )
            if not (1 <= v <= _COST_MAX_QTY):
                raise ValueError(
                    f"Row {row_num}: quantity {v} out of range [1, {_COST_MAX_QTY}]"
                )
            parsed.append(v)
        if not parsed:
            raise ValueError(f"Row {row_num}: quantities column is empty")
        if len(parsed) > _COST_MAX_QTYS:
            raise ValueError(
                f"Row {row_num}: at most {_COST_MAX_QTYS} quantities allowed"
            )
        # Re-serialize canonically (strip whitespace) for durable storage.
        quantities = ";".join(str(v) for v in parsed)

    # region
    raw_region = (row.get("region") or "").strip()
    region: Optional[str] = None
    if raw_region:
        if raw_region not in _COST_VALID_REGIONS:
            raise ValueError(
                f"Row {row_num}: unknown region '{raw_region}'. "
                f"Use one of {sorted(_COST_VALID_REGIONS)}"
            )
        region = raw_region

    # material_class
    raw_material = (row.get("material_class") or "").strip()
    material_class: Optional[str] = None
    if raw_material:
        if raw_material not in _COST_VALID_MATERIAL_CLASSES:
            raise ValueError(
                f"Row {row_num}: unknown material_class '{raw_material}'. "
                f"Use one of {sorted(_COST_VALID_MATERIAL_CLASSES)}"
            )
        material_class = raw_material

    # shop: resolve to a known local profile slug (or reject). Mirrors the route's
    # _resolve_shop_param — only an existing profile (by slug or display name) is
    # accepted, never an arbitrary path.
    raw_shop = (row.get("shop") or "").strip()
    shop: Optional[str] = None
    if raw_shop:
        shop = _resolve_manifest_shop(raw_shop, row_num)

    return {
        "quantities": quantities,
        "region": region,
        "material_class": material_class,
        "shop": shop,
    }


def _resolve_manifest_shop(shop: str, row_num: int) -> str:
    """Resolve a caller-supplied shop (slug OR display name) to a known profile
    slug, or raise ValueError(row_num). Reads the local shop-profile store only —
    the same allow-list the cost route enforces (no path traversal)."""
    from src.costing.shop_profile import _slug, load_profile, list_profiles

    req = shop.strip()
    req_slug = _slug(req)
    for slug in list_profiles():
        if req == slug or req_slug == slug:
            return slug
        try:
            p = load_profile(slug)
        except Exception:  # pragma: no cover - defensive; skip unreadable profile
            continue
        if req.lower() == (p.name or "").lower():
            return slug
    raise ValueError(
        f"Row {row_num}: unknown shop '{shop}'. Available: "
        f"{list(list_profiles()) or '(none)'}"
    )


# ---------------------------------------------------------------------------
# Batch items bulk insert
# ---------------------------------------------------------------------------


async def create_batch_items(
    session: AsyncSession,
    batch_id: int,
    items_data: list[dict],
) -> int:
    """Bulk-insert BatchItem rows from parsed manifest/extraction data.

    Returns count of items created.
    """
    from src.auth.org_context import resolve_org_via_batch

    org_id = await resolve_org_via_batch(session, batch_id)
    count = 0
    for item in items_data:
        status = item.get("status", "pending")
        bi = BatchItem(
            ulid=str(ULID()),
            batch_id=batch_id,
            org_id=org_id,
            filename=item["filename"],
            status=status,
            process_types=item.get("process_types"),
            rule_pack=item.get("rule_pack"),
            priority=item.get("priority", "normal"),
            # W3 cost params (None for DFM items / unset manifest cells).
            quantities=item.get("quantities"),
            region=item.get("region"),
            material_class=item.get("material_class"),
            shop=item.get("shop"),
            error_message=item.get("error"),
            file_size_bytes=item.get("size"),
        )
        session.add(bi)
        count += 1
    await session.flush()
    return count



def portfolio_verdict(counts: dict[str, int], total_items: int) -> dict:
    """Roll up exact terminal item states; never turn failures into a pass."""
    passed = int(counts.get("pass", 0))
    issues = int(counts.get("issues", 0))
    failed_verdict = int(counts.get("fail", 0))
    processing_failed = int(counts.get("processing_failed", 0))
    skipped = int(counts.get("skipped", 0))
    completed = passed + issues + failed_verdict
    if processing_failed or failed_verdict or skipped:
        verdict = "fail"
    elif total_items > 0 and completed == total_items and issues == 0:
        verdict = "pass"
    elif completed == total_items:
        verdict = "issues"
    else:
        verdict = "incomplete"
    return {
        "verdict": verdict,
        "total_items": total_items,
        "completed_items": completed,
        "pass_items": passed,
        "issues_items": issues,
        "fail_items": failed_verdict,
        "processing_failed_items": processing_failed,
        "skipped_items": skipped,
        "basis": "Persisted per-part validation verdicts and durable item states.",
    }

# ---------------------------------------------------------------------------
# Progress queries
# ---------------------------------------------------------------------------


async def get_batch_progress(
    session: AsyncSession,
    batch_ulid: str,
    user_id: int,
) -> dict | None:
    """Return batch progress with exact counts derived from durable item state.

    Returns None if the batch does not exist or belongs to another org
    (W1 step 3: org-scoped — ``user_id`` resolves the caller's org boundary).
    """
    stmt = select(Batch).where(
        Batch.ulid == batch_ulid,
        Batch.org_id == caller_org_subquery(user_id),
    )
    batch = (await session.execute(stmt)).scalars().first()
    if batch is None:
        return None

    counts_by_batch = await get_batch_item_status_counts(session, [batch.id])
    counts = counts_by_batch.get(batch.id, {})
    completed_items = counts.get("completed", 0)
    failed_items = counts.get("failed", 0)
    skipped_items = counts.get("skipped", 0)
    pending_items = max(
        0,
        batch.total_items - completed_items - failed_items - skipped_items,
    )
    pace_per_hour: float | None = None
    eta_seconds: int | None = None
    pace_state: str | None = None
    if batch.status in ("pending", "processing") and pending_items > 0:
        per_second, pace_state = await measured_pace(session, batch)
        if per_second:
            pace_per_hour = round(per_second * 3600, 1)
            eta_seconds = int(round(pending_items / per_second))

    return {
        "batch_ulid": batch.ulid,
        "status": batch.status,
        "job_type": batch.job_type,
        "input_mode": batch.input_mode,
        "total_items": batch.total_items,
        "completed_items": completed_items,
        "failed_items": failed_items,
        "skipped_items": skipped_items,
        "pending_items": pending_items,
        "concurrency_limit": batch.concurrency_limit,
        "created_at": batch.created_at.isoformat() if batch.created_at else None,
        "started_at": batch.started_at.isoformat() if batch.started_at else None,
        "completed_at": batch.completed_at.isoformat() if batch.completed_at else None,
        # The pace the run is going at now, measured from its own parts, and the
        # time left at that pace (None until a few parts have finished).
        "pace_per_hour": pace_per_hour,
        "eta_seconds": eta_seconds,
        # "measuring" until 10 parts or 10 minutes have finished since the run
        # (re)started, "stalled" with nothing done in the last 30 minutes (op-26).
        "pace_state": pace_state,
        # A catalog run's files counted as its page counts them (op-28).
        "run_counts": (await catalog_run_counts(session, [batch])).get(batch.id),
    }


PACE_WINDOW_SECONDS = 30 * 60
# No estimate until this many parts, or this long, have finished since the run (re)started (op-26).
PACE_MIN_PARTS = 10
PACE_MIN_SECONDS = 10 * 60


@overload
def _aware(t: datetime) -> datetime: ...
@overload
def _aware(t: Optional[datetime]) -> Optional[datetime]: ...
def _aware(t: Optional[datetime]) -> Optional[datetime]:
    if t is None:
        return None
    return t if t.tzinfo is not None else t.replace(tzinfo=timezone.utc)


def run_started_at(batch: Batch) -> Optional[datetime]:
    """When the run last (re)started: its start, a "Check again" that reopened it, or a resume after a stall."""
    manifest = batch.manifest_json or {}
    resumes = manifest.get("resumes")
    if not isinstance(resumes, dict):
        resumes = {}
    out = _aware(batch.started_at)
    for raw in (manifest.get("restarted_at"), resumes.get("at")):
        try:
            t = _aware(datetime.fromisoformat(raw)) if raw else None
        except (TypeError, ValueError):
            t = None
        if t is not None and (out is None or t > out):
            out = t
    return out


def pace_from(
    finished: list[tuple[Optional[datetime], datetime]],
    in_flight: list[datetime],
    *,
    since: datetime,
    now: datetime,
) -> tuple[Optional[float], str]:
    """Parts a second, smoothed over the run's last 30 minutes, and what it is (op-26).

    ``finished``: (worker started it, it finished) for each part done since the
    run (re)started at ``since``; ``in_flight``: when a worker started each part
    it has now. ``"measuring"`` (None) until PACE_MIN_PARTS parts or
    PACE_MIN_SECONDS have finished since ``since``: the first parts say little
    about the rest (three landing together once read as 180 an hour).

    Then the pace is the work done in the window (from ``since``, or 30 minutes
    ago when that's later) over its length: each part that finished in it, the
    share in it of a part that started before it, and for each part in flight
    the share of the run's typical time per part it has had. A steady run's
    pace holds between landings instead of jumping at each one, and a run that
    stalls slows its own pace; with nothing done in the window, ``"stalled"``.
    """
    since, now = _aware(since), _aware(now)
    done = [(_aware(s), _aware(e)) for s, e in finished if e is not None and _aware(e) >= since]
    if not done or (len(done) < PACE_MIN_PARTS and (now - since).total_seconds() < PACE_MIN_SECONDS):
        return None, "measuring"
    window = max(since, now - timedelta(seconds=PACE_WINDOW_SECONDS))
    # The run's typical time per part: the mean, which moves a little with each part (a median jumps
    # between a run's fast and slow parts and moves the estimate with it).
    took = [(e - s).total_seconds() for s, e in done if s is not None and e > s]
    typical = sum(took) / len(took) if took else None
    work = 0.0
    for s, e in done:
        if e < window:
            continue
        if s is None or s >= window:
            work += 1.0
        else:
            work += (e - window).total_seconds() / max(1.0, (e - s).total_seconds())
    if typical:
        for s in in_flight:
            s = _aware(s)
            if s is not None and s < now:
                work += min(1.0, (now - max(s, window)).total_seconds() / typical)
    span = (now - window).total_seconds()
    if work <= 0 or span <= 0:
        return None, "stalled"
    return work / span, "measured"


async def measured_pace(
    session: AsyncSession,
    batch: Batch,
    now: Optional[datetime] = None,
) -> tuple[Optional[float], str]:
    """The run's pace now (``pace_from``) from its own parts' start and finish times."""
    now = now or datetime.now(timezone.utc)
    since = run_started_at(batch) or now
    rows = (
        await session.execute(
            select(BatchItem.status, BatchItem.started_at, BatchItem.completed_at).where(
                BatchItem.batch_id == batch.id,
                or_(
                    and_(BatchItem.status.in_(["completed", "failed"]), BatchItem.completed_at >= since),
                    BatchItem.status == "processing",
                ),
            )
        )
    ).all()
    finished = [(r.started_at, r.completed_at) for r in rows if r.status != "processing" and r.completed_at]
    in_flight = [r.started_at for r in rows if r.status == "processing" and r.started_at]
    return pace_from(finished, in_flight, since=since, now=now)


async def catalog_run_counts(session: AsyncSession, batches: list[Batch]) -> dict[int, dict]:
    """Each catalog run's files counted one way everywhere (``catalog_run_service.run_counts``, op-28)."""
    from src.services.catalog_run_service import run_counts, run_meta

    runs = {b.id: b for b in batches if b.job_type == "catalog"}
    if not runs:
        return {}
    pairs: dict[int, list[tuple[str, str]]] = {i: [] for i in runs}
    rows = await session.execute(
        select(BatchItem.batch_id, BatchItem.filename, BatchItem.status).where(BatchItem.batch_id.in_(list(runs)))
    )
    for batch_id, filename, status in rows.all():
        pairs[batch_id].append((filename, status))
    return {i: run_counts(run_meta(runs[i]), pairs[i]) for i in runs}


async def get_batch_item_status_counts(
    session: AsyncSession,
    batch_ids: list[int],
) -> dict[int, dict[str, int]]:
    """Return exact item-status counts for each requested batch in one query."""

    if not batch_ids:
        return {}
    rows = (
        await session.execute(
            select(BatchItem.batch_id, BatchItem.status, func.count(BatchItem.id))
            .where(BatchItem.batch_id.in_(batch_ids))
            .group_by(BatchItem.batch_id, BatchItem.status)
        )
    ).all()
    result: dict[int, dict[str, int]] = {}
    for batch_id, status, count in rows:
        result.setdefault(int(batch_id), {})[str(status)] = int(count)
    return result


async def get_batch_items_page(
    session: AsyncSession,
    batch_id: int,
    status_filter: Optional[str] = None,
    cursor: Optional[int] = None,
    limit: int = 50,
) -> tuple[list[tuple[BatchItem, Analysis | None]], bool]:
    """Cursor-paginated batch items query.

    Returns (items, has_more).
    """
    stmt = (
        select(BatchItem, Analysis)
        .outerjoin(
            Analysis,
            and_(
                BatchItem.analysis_id == Analysis.id,
                BatchItem.org_id == Analysis.org_id,
            ),
        )
        .where(BatchItem.batch_id == batch_id)
    )

    if status_filter:
        stmt = stmt.where(BatchItem.status == status_filter)

    if cursor is not None:
        stmt = stmt.where(BatchItem.id > cursor)

    stmt = stmt.order_by(BatchItem.id).limit(limit + 1)

    rows = (await session.execute(stmt)).all()
    has_more = len(rows) > limit
    items = [(row[0], row[1]) for row in rows[:limit]]
    return items, has_more


def dfm_analysis_result_fields(analysis: Analysis | None) -> dict:
    """Derive the exact DFM result fields shared by item cards and CSV rows."""

    if analysis is None:
        return {
            "analysis_url": None,
            "verdict": None,
            "best_process": None,
            "issue_count": None,
        }
    result = analysis.result_json or {}
    if "universal_issues" in result or "process_scores" in result:
        from src.services.catalog_service import scoped_findings

        # Match the linked analysis: part-level issues plus its recommended route,
        # deduplicated across both. Full analyses have no top-level `issues` list.
        issue_count = scoped_findings(result, [result.get("best_process") or ""])["total"]
    else:
        issues = result.get("issues")  # Legacy quick-analysis shape, if present.
        issue_count = len(issues) if isinstance(issues, list) else None
    return {
        "analysis_url": f"/api/v1/analyses/{analysis.ulid}",
        "verdict": analysis.verdict or None,
        "best_process": result.get("best_process") or None,
        "issue_count": issue_count,
    }


# ---------------------------------------------------------------------------
# CSV export (streaming)
# ---------------------------------------------------------------------------


async def generate_results_csv(
    session: AsyncSession,
    batch_id: int,
    job_type: str = "dfm",
) -> AsyncGenerator[str, None]:
    """Async generator yielding CSV rows for StreamingResponse.

    Paginated internally (200 items per page) to avoid memory bloat. Branches on
    the batch's *job_type*: a DFM batch joins analyses (verdict/best_process); a
    cost batch joins cost_decisions and emits the should-cost columns. Both honour
    the catalog honesty rule — a cost row withholds ``unit_cost_usd`` when the
    make-now estimate is DFM-blocked, and ``validated`` is copied from the
    engine's confidence band, never computed here.
    """
    if job_type == "cost":
        async for chunk in _generate_cost_results_csv(session, batch_id):
            yield chunk
        return

    header = "filename,status,verdict,best_process,issue_count,duration_ms,analysis_url,error\n"
    yield header

    cursor: int | None = None
    while True:
        stmt = (
            select(BatchItem, Analysis)
            .outerjoin(Analysis, BatchItem.analysis_id == Analysis.id)
            .where(BatchItem.batch_id == batch_id)
        )
        if cursor is not None:
            stmt = stmt.where(BatchItem.id > cursor)
        stmt = stmt.order_by(BatchItem.id).limit(_CSV_EXPORT_PAGE_SIZE)

        rows = (await session.execute(stmt)).all()
        if not rows:
            break

        for bi, analysis in rows:
            result_fields = dfm_analysis_result_fields(analysis)
            verdict = result_fields["verdict"] or ""
            best_process = result_fields["best_process"] or ""
            issue_count_value = result_fields["issue_count"]
            issue_count = "" if issue_count_value is None else str(issue_count_value)
            analysis_url = result_fields["analysis_url"] or ""
            duration_ms = "" if bi.duration_ms is None else str(bi.duration_ms)

            row_str = (
                f"{_csv_escape(bi.filename)},"
                f"{_csv_escape(bi.status)},"
                f"{_csv_escape(verdict)},"
                f"{_csv_escape(best_process)},"
                f"{issue_count},"
                f"{duration_ms},"
                f"{_csv_escape(analysis_url)},"
                f"{_csv_escape(bi.error_message or '')}\n"
            )
            yield row_str
            cursor = bi.id

        if len(rows) < _CSV_EXPORT_PAGE_SIZE:
            break


def cost_batch_fields(result: dict) -> tuple[dict, bool | None]:
    """Project the same finished price for the webhook and CSV from the recorded evidence."""
    from src.costing.price_scope import display_decision
    from src.services.catalog_service import make_now_estimate

    decision = display_decision(result) or {}
    # Keep the original order. Filtering first can substitute another lot's price.
    estimate = make_now_estimate(result)
    unit = validated = None
    if estimate is not None:
        if estimate.get("dfm_ready", True):
            unit = estimate.get("unit_cost_usd")
        validated = bool((estimate.get("confidence") or {}).get("validated", False))
    return {
        "make_now_process": decision.get("make_now_process"),
        "unit_cost_usd": unit,
        "crossover_qty": decision.get("crossover_qty"),
    }, validated


async def _generate_cost_results_csv(
    session: AsyncSession,
    batch_id: int,
) -> AsyncGenerator[str, None]:
    """Cost-batch CSV: one row per item, joined to its cost_decision.

    ``unit_cost_usd`` follows catalog withholding (empty when the make-now
    estimate is DFM-blocked); ``validated`` is copied verbatim from the estimate's
    confidence band (never computed here).
    """
    header = (
        "filename,status,make_now_process,crossover_qty,quantities,"
        "unit_cost_usd,validated,cost_decision_url,error\n"
    )
    yield header

    cursor: int | None = None
    while True:
        stmt = (
            select(BatchItem, CostDecision)
            .outerjoin(
                CostDecision, BatchItem.cost_decision_id == CostDecision.id
            )
            .where(BatchItem.batch_id == batch_id)
        )
        if cursor is not None:
            stmt = stmt.where(BatchItem.id > cursor)
        stmt = stmt.order_by(BatchItem.id).limit(_CSV_EXPORT_PAGE_SIZE)

        rows = (await session.execute(stmt)).all()
        if not rows:
            break

        for bi, decision in rows:
            make_now_process = ""
            crossover_qty = ""
            quantities = ""
            unit_cost_usd = ""
            validated = ""
            cost_decision_url = ""

            if decision is not None:
                result = decision.result_json or {}
                fields, checked = cost_batch_fields(result)
                make_now_process = fields["make_now_process"] or ""
                if fields["crossover_qty"] is not None:
                    crossover_qty = str(fields["crossover_qty"])
                if fields["unit_cost_usd"] is not None:
                    unit_cost_usd = str(fields["unit_cost_usd"])
                if checked is not None:
                    validated = str(checked)
                qtys = decision.quantities or result.get("quantities") or []
                if isinstance(qtys, list):
                    quantities = ";".join(str(q) for q in qtys)
                cost_decision_url = f"/api/v1/cost-decisions/{decision.ulid}"

            row_str = (
                f"{_csv_escape(bi.filename)},"
                f"{_csv_escape(bi.status)},"
                f"{_csv_escape(make_now_process)},"
                f"{_csv_escape(crossover_qty)},"
                f"{_csv_escape(quantities)},"
                f"{_csv_escape(unit_cost_usd)},"
                f"{_csv_escape(validated)},"
                f"{_csv_escape(cost_decision_url)},"
                f"{_csv_escape(bi.error_message or '')}\n"
            )
            yield row_str
            cursor = bi.id

        if len(rows) < _CSV_EXPORT_PAGE_SIZE:
            break


def _csv_escape(value: str) -> str:
    """One cell of a row joined by hand: formulas neutralized, quoted on a comma, a quote, CR or LF.

    The same helper as every other CSV export (``src.services.csv_safe``).
    """
    from src.services.csv_safe import csv_field

    return csv_field(value)


# ---------------------------------------------------------------------------
# Atomic counter updates
# ---------------------------------------------------------------------------


async def update_batch_counters(
    session: AsyncSession,
    batch_id: int,
    field: str,
) -> None:
    """Atomic SQL increment of a counter field on the batches table.

    field must be 'completed_items' or 'failed_items'.
    Uses raw SQL to avoid read-modify-write race conditions.
    """
    if field not in ("completed_items", "failed_items"):
        raise ValueError(f"Invalid counter field: {field}")

    await session.execute(
        # nosec B608: {field} is not user input — it is validated above against a
        # fixed allowlist ('completed_items'|'failed_items') and batch_id is bound.
        text(f"UPDATE batches SET {field} = {field} + 1 WHERE id = :batch_id"),  # nosec B608
        {"batch_id": batch_id},
    )


# ---------------------------------------------------------------------------
# Failure / orphan handling (F-ARCH-1)
# ---------------------------------------------------------------------------

BATCH_ITEM_MAX_ATTEMPTS = 3

# Kept on a part put back in the run after its check was stopped part way (the
# job's time limit, a worker restart): it says why the next try happens, and
# why the part failed once its tries are used up.
STOPPED_MID_CHECK = "Stopped before it finished (the worker was busy or restarting)"


def exhausted_reason(item: BatchItem, *, stopped: bool = False) -> str:
    """Why a part that used up its tries failed, in plain words."""
    if stopped or (getattr(item, "error_message", None) or "").startswith(STOPPED_MID_CHECK):
        return (
            f"Checking was stopped before it finished {BATCH_ITEM_MAX_ATTEMPTS} times; "
            "the worker was busy or restarting. Check it again."
        )
    return (
        "Temporary storage or database failure persisted after "
        f"{BATCH_ITEM_MAX_ATTEMPTS} attempts."
    )


@dataclass(frozen=True)
class BatchItemLeaseRecovery:
    """Durable outcome of reclaiming expired queue/worker leases."""

    requeued_ulids: tuple[str, ...]
    exhausted_ulids: tuple[str, ...]


def _attempt_count(item: BatchItem) -> int:
    value = getattr(item, "attempt_count", 0)
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


async def recover_stale_batch_item_leases(
    session: AsyncSession,
    batch: Batch,
    *,
    processing_cutoff: datetime,
    queued_cutoff: datetime,
    now: Optional[datetime] = None,
) -> BatchItemLeaseRecovery:
    """Requeue expired leases and terminalize work that exhausted its budget.

    ``attempt_count`` is persisted when work is published. That makes the retry
    ceiling survive Redis redelivery, worker death, and coordinator recovery;
    a crash cannot reset the budget by creating a fresh queue job.
    """

    now = now or datetime.now(timezone.utc)
    rows = (
        await session.execute(
            select(BatchItem)
            .where(
                BatchItem.batch_id == batch.id,
                or_(
                    and_(
                        BatchItem.status == "processing",
                        or_(
                            BatchItem.lease_started_at.is_(None),
                            BatchItem.lease_started_at <= processing_cutoff,
                        ),
                    ),
                    and_(
                        BatchItem.status == "queued",
                        func.coalesce(
                            BatchItem.lease_started_at,
                            BatchItem.created_at,
                        )
                        <= queued_cutoff,
                    ),
                ),
            )
            .with_for_update()
        )
    ).scalars().all()

    requeued: list[str] = []
    exhausted: list[str] = []
    for item in rows:
        # A processing lease this old: its worker stopped part way through.
        stopped = item.status == "processing"
        item.lease_started_at = None
        if _attempt_count(item) >= BATCH_ITEM_MAX_ATTEMPTS:
            item.status = "failed"
            item.completed_at = now
            item.error_message = exhausted_reason(item, stopped=stopped)
            exhausted.append(item.ulid)
            continue

        item.status = "pending"
        item.started_at = None
        item.completed_at = None
        item.error_message = STOPPED_MID_CHECK if stopped else item.error_message
        requeued.append(item.ulid)

    if exhausted:
        batch.failed_items = int(batch.failed_items or 0) + len(exhausted)

    return BatchItemLeaseRecovery(tuple(requeued), tuple(exhausted))

# How long a batch with NO coordinator heartbeat may sit in pending/processing
# before the sweeper declares it orphaned. This is only the fallback anchor (a
# batch whose coordinator never wrote a single heartbeat -- e.g. the API crashed
# between committing the batch and enqueuing its coordinator). Default: 6 hours.
BATCH_ORPHAN_TTL_SECONDS = int(os.getenv("BATCH_ORPHAN_TTL_SECONDS", str(6 * 3600)))

# Heartbeat-based staleness (F-ARCH-6/#2). The self-re-enqueueing coordinator
# writes manifest_json["heartbeat_at"] every poll tick, and run_batch_item
# refreshes the same field on every item completion/failure -- so the heartbeat
# reflects liveness from EITHER source, not just the coordinator. A live
# long-running batch keeps advancing its heartbeat; a dead one (worker crashed,
# coordinator chain broke, a tick was cancelled at arq's job_timeout) stops.
# The sweeper reaps a batch whose heartbeat has not advanced within this
# window -- so a legitimately long batch is NEVER reaped while it is still
# working.
#
# Floored at 600s (not 60s): the coordinator's re-enqueued ticks and every
# batch item share the SAME 12-slot arq pool (WorkerSettings.max_jobs=12), each
# job up to job_timeout=600s. Under pool saturation -- or a deploy pause/worker
# restart lasting longer than a few seconds -- a coordinator tick can easily be
# delayed well past 60s even though the batch is completely healthy. A 60s
# floor made that a false-positive orphan reap that permanently stranded
# not-yet-queued items (the batch is marked failed but items are never
# resumed). 600s matches the worst case of "one more full-length job must
# drain from the shared pool before a tick/item can run again," which is the
# real bound on how stale a live batch's heartbeat can legitimately get.
# Still env-tunable via BATCH_HEARTBEAT_STALE_SECONDS for deployments with a
# different pool/timeout shape.
_BATCH_POLL_INTERVAL_SECONDS = int(os.getenv("BATCH_POLL_INTERVAL_SECONDS", "2"))
BATCH_HEARTBEAT_STALE_FACTOR = int(os.getenv("BATCH_HEARTBEAT_STALE_FACTOR", "10"))
BATCH_HEARTBEAT_STALE_FLOOR_SECONDS = 600
BATCH_HEARTBEAT_STALE_SECONDS = int(
    os.getenv(
        "BATCH_HEARTBEAT_STALE_SECONDS",
        str(
            max(
                BATCH_HEARTBEAT_STALE_FACTOR * _BATCH_POLL_INTERVAL_SECONDS,
                BATCH_HEARTBEAT_STALE_FLOOR_SECONDS,
            )
        ),
    )
)
try:
    _direct_upload_prep_timeout_seconds = int(
        os.getenv("DIRECT_UPLOAD_PREP_TIMEOUT_SECONDS", "1800")
    )
except (TypeError, ValueError):
    _direct_upload_prep_timeout_seconds = 1800
DIRECT_UPLOAD_PREP_STALE_SECONDS = max(
    BATCH_HEARTBEAT_STALE_SECONDS,
    max(660, _direct_upload_prep_timeout_seconds) + 60,
)


def mark_batch_failed(batch: Batch, reason: str) -> None:
    """Mark a Batch row failed and record *why* in manifest_json.

    Reassigns manifest_json (rather than mutating in place) so SQLAlchemy detects
    the JSONB change. Caller commits.
    """
    batch.status = "failed"
    batch.completed_at = datetime.now(timezone.utc)
    manifest = dict(batch.manifest_json or {})
    manifest["failure_reason"] = reason
    batch.manifest_json = manifest


def touch_batch_heartbeat(batch: Batch, now: Optional[datetime] = None) -> None:
    """Record a fresh coordinator heartbeat in manifest_json['heartbeat_at'].

    The self-re-enqueueing coordinator calls this on every poll tick. The orphan
    sweeper uses it to tell a live long-running batch (heartbeat advancing) apart
    from a dead one (heartbeat stale). Reassigns manifest_json so SQLAlchemy sees
    the JSONB mutation. Caller commits.
    """
    now = now or datetime.now(timezone.utc)
    manifest = dict(batch.manifest_json or {})
    manifest["heartbeat_at"] = now.isoformat()
    batch.manifest_json = manifest


def _parse_heartbeat(manifest_json: Optional[dict]) -> Optional[datetime]:
    """Extract a UTC-aware heartbeat timestamp from manifest_json, or None."""
    if not manifest_json:
        return None
    raw = manifest_json.get("heartbeat_at")
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw)
    except (ValueError, TypeError):
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


async def mark_pending_items_terminal(
    session: AsyncSession,
    batch_id: int,
    terminal_status: str = "skipped",
    *,
    error_message: Optional[str] = None,
) -> int:
    """Move a batch's non-terminal items to a terminal state (F-ARCH-1/#3).

    When a batch is marked failed on the enqueue-failure path, its items would
    otherwise keep their non-terminal 'pending' status, so progress endpoints
    (pending_items = total - completed - failed) would advertise work that will
    never run. Terminalize them so the read is consistent. ``error_message``,
    when given, is each item's reason. Caller commits.
    """
    now = datetime.now(timezone.utc)
    values: dict = {
        "status": terminal_status,
        "completed_at": func.coalesce(BatchItem.completed_at, now),
        "lease_started_at": None,
    }
    if error_message is not None:
        values["error_message"] = error_message[:500]
    result = await session.execute(
        update(BatchItem)
        .where(
            BatchItem.batch_id == batch_id,
            BatchItem.status.in_(["pending", "queued", "processing"]),
        )
        .values(**values)
        .returning(BatchItem.id)
    )
    return len(result.scalars().all())


# A stale run is resumed, not failed, while it can go on: its parts are still
# stored and it made progress since it was last resumed (or was resumed fewer
# than this many times without any).
BATCH_RESUME_LIMIT = max(1, int(os.getenv("BATCH_RESUME_LIMIT", "3")))
RUN_STOPPED_PREFIX = "The run stopped before this part was checked: "
FILE_GONE_ITEM = "This part's file is no longer stored. Start a new run with it."


def batch_item_lease_seconds() -> int:
    """How long a processing lease lasts before recovery: the 600 s job ceiling plus a margin.

    Operators may lengthen, but never shorten, this boundary.
    """
    try:
        configured = int(os.getenv("BATCH_ITEM_LEASE_SECONDS", "660"))
    except (TypeError, ValueError):
        configured = 660
    return max(660, configured)


def missing_batch_blobs(batch_ulid: str, filenames: list[str]) -> set[str]:
    """The filenames whose extracted object is no longer in the batch store (blocking I/O)."""
    store = _batch_store()
    missing: set[str] = set()
    for name in filenames:
        try:
            if not store.exists(_batch_key(batch_ulid, name)):
                missing.add(name)
        except ValueError:
            missing.add(name)
    return missing


@dataclass
class _ResumeDecision:
    resume: bool
    reason: Optional[str] = None  # why the run stopped (the run's failure message)
    item_reason: Optional[str] = None  # why each part it skips wasn't checked


async def _resume_stale_batch(
    session: AsyncSession,
    batch: Batch,
    *,
    now: datetime,
    heartbeat_stale_seconds: int,
) -> _ResumeDecision:
    """Resume a stale run whose parts are stored (the caller holds its row lock), or say why not.

    Resuming: parts stuck mid-check past their lease, or queued longer than the
    heartbeat window, go back in the run (their tries counted); a part whose
    file is gone fails with that reason; the heartbeat and the resume count are
    recorded. The caller starts a coordinator after commit.
    """
    import asyncio

    remaining = (
        await session.execute(
            select(BatchItem.id, BatchItem.filename).where(
                BatchItem.batch_id == batch.id,
                BatchItem.status.in_(["pending", "queued", "processing"]),
            )
        )
    ).all()
    missing = (
        await asyncio.to_thread(missing_batch_blobs, batch.ulid, [r.filename for r in remaining])
        if remaining
        else set()
    )
    if remaining and len(missing) == len(remaining):
        return _ResumeDecision(
            False,
            "its files are no longer stored, so its parts can't be checked again here. Start a new run with them",
            "the run's files are no longer stored. Start a new run with this part.",
        )

    done = int(batch.completed_items or 0) + int(batch.failed_items or 0)
    manifest = dict(batch.manifest_json or {})
    prior = manifest.get("resumes")
    if not isinstance(prior, dict):
        prior = {}
    try:
        prior_count, prior_done = int(prior.get("count") or 0), int(prior.get("done") or 0)
    except (TypeError, ValueError):
        prior_count, prior_done = 0, 0
    count = prior_count + 1 if prior_count and done <= prior_done else 1
    if count > BATCH_RESUME_LIMIT:
        return _ResumeDecision(
            False,
            f"it made no progress after {BATCH_RESUME_LIMIT} restarts. Check the parts again",
            f"the run made no progress after {BATCH_RESUME_LIMIT} restarts. Check it again.",
        )

    if missing:
        gone = [r.id for r in remaining if r.filename in missing]
        await session.execute(
            update(BatchItem)
            .where(BatchItem.id.in_(gone), BatchItem.status.in_(["pending", "queued", "processing"]))
            .values(status="failed", completed_at=now, lease_started_at=None, error_message=FILE_GONE_ITEM)
        )
        batch.failed_items = int(batch.failed_items or 0) + len(gone)
    recovery = await recover_stale_batch_item_leases(
        session,
        batch,
        processing_cutoff=now - timedelta(seconds=batch_item_lease_seconds()),
        queued_cutoff=now - timedelta(seconds=heartbeat_stale_seconds),
        now=now,
    )
    manifest = dict(batch.manifest_json or {})
    manifest["resumes"] = {"count": count, "done": done, "at": now.isoformat()}
    manifest["heartbeat_at"] = now.isoformat()
    batch.manifest_json = manifest
    logger.warning(
        "Resumed stale batch %s (resume %d; %d part(s) back in the run, %d out of tries, %d file(s) gone)",
        batch.ulid, count, len(recovery.requeued_ulids), len(recovery.exhausted_ulids), len(missing),
    )
    return _ResumeDecision(True)


async def reconcile_terminal_batch_items(
    session: AsyncSession,
    *,
    now: Optional[datetime] = None,
) -> int:
    """Skip every non-terminal child whose parent is already terminal.

    Cancellation performs this transition synchronously. This sweep is the
    crash/race backstop for older rows and for a worker that died after claiming
    an item: terminal parents are never resumed, so their children must also be
    terminal for progress to reach zero pending items.
    """

    now = now or datetime.now(timezone.utc)
    terminal_batch_ids = select(Batch.id).where(
        Batch.status.in_(["completed", "failed", "cancelled"])
    )
    result = await session.execute(
        update(BatchItem)
        .where(
            BatchItem.batch_id.in_(terminal_batch_ids),
            BatchItem.status.in_(["pending", "queued", "processing"]),
        )
        .values(
            status="skipped",
            completed_at=func.coalesce(BatchItem.completed_at, now),
            lease_started_at=None,
        )
        .returning(BatchItem.id)
    )
    return len(result.scalars().all())


async def sweep_orphaned_batches(
    session: AsyncSession,
    ttl_seconds: Optional[int] = None,
    heartbeat_stale_seconds: Optional[int] = None,
    now: Optional[datetime] = None,
    *,
    resumed: Optional[list[str]] = None,
    stopped: Optional[list[str]] = None,
) -> int:
    """Resume stale batches that can go on; mark the rest failed=orphaned.

    Staleness is measured from the coordinator's heartbeat
    (manifest_json['heartbeat_at']) when present: a batch is reaped only once its
    heartbeat is older than *heartbeat_stale_seconds*, so a legitimately long
    batch that keeps ticking is never reaped (F-ARCH-6/#2). Only when NO heartbeat
    was ever written -- the coordinator never ran (crash between commit and
    enqueue) -- do we fall back to the wall-clock TTL from started_at/created_at.

    A stale batch whose parts were unpacked (``input_mode`` zip) is resumed
    while its files are stored and it hasn't been resumed BATCH_RESUME_LIMIT
    times without progress (``_resume_stale_batch``); its ulid goes in
    ``resumed`` for the caller to start a coordinator after commit. Otherwise it
    fails, and each part it skips says why ("The run stopped before this part
    was checked: ..."); the ulids of those go in ``stopped``.

    Returns the number of batches reaped (failed). Caller commits.
    """
    ttl = BATCH_ORPHAN_TTL_SECONDS if ttl_seconds is None else ttl_seconds
    hb_stale = (
        BATCH_HEARTBEAT_STALE_SECONDS
        if heartbeat_stale_seconds is None
        else heartbeat_stale_seconds
    )
    now = now or datetime.now(timezone.utc)
    ttl_cutoff = now - timedelta(seconds=ttl)
    hb_cutoff = now - timedelta(seconds=hb_stale)

    stmt = select(Batch).where(
        Batch.status.in_(["pending", "processing", "extracting"])
    )
    rows = (await session.execute(stmt)).scalars().all()

    reaped = 0
    for batch in rows:
        heartbeat = _parse_heartbeat(batch.manifest_json)
        stale = False
        if heartbeat is not None:
            # Primary path: reap only when the heartbeat has gone stale.
            effective_hb_cutoff = (
                now
                - timedelta(seconds=DIRECT_UPLOAD_PREP_STALE_SECONDS)
                if batch.status == "extracting"
                else hb_cutoff
            )
            if heartbeat <= effective_hb_cutoff:
                stale = True
        else:
            # Fallback: no heartbeat ever written -> the coordinator never ran.
            anchor = batch.started_at or batch.created_at
            if anchor is not None:
                # Normalize naive timestamps (defensive) to UTC-aware.
                if anchor.tzinfo is None:
                    anchor = anchor.replace(tzinfo=timezone.utc)
                stale = anchor <= ttl_cutoff
        if not stale:
            continue

        # Every run the sweep stops keeps why (op-25): a run it can't resume says so.
        stop_reason: Optional[str] = "its worker stopped and the run couldn't be resumed. Check the parts again"
        item_reason = "its worker stopped and the run couldn't be resumed."
        if batch.status != "extracting" and batch.input_mode == "zip":
            # Lock the row and look again: a tick or a part that finished since
            # the read above wins, and the resume's counters can't race them.
            locked = (
                await session.execute(
                    select(Batch)
                    .where(Batch.id == batch.id, Batch.status == batch.status)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).scalars().first()
            if locked is None:
                continue
            fresh = _parse_heartbeat(locked.manifest_json)
            if fresh is not None and fresh > hb_cutoff:
                continue
            decision = await _resume_stale_batch(
                session, locked, now=now, heartbeat_stale_seconds=hb_stale
            )
            if decision.resume:
                if resumed is not None:
                    resumed.append(locked.ulid)
                continue
            stop_reason = decision.reason or stop_reason
            item_reason = decision.item_reason or item_reason

        # Compare-and-swap both active status and the exact manifest observed
        # above. If a coordinator refreshed heartbeat or cancellation committed
        # after our read, this update affects zero rows and the newer state wins.
        old_status = batch.status
        old_manifest = batch.manifest_json
        new_manifest = dict(old_manifest or {})
        new_manifest["failure_reason"] = "orphaned"
        if stop_reason is not None:
            new_manifest["failure"] = {
                "code": "run_stopped",
                "message": f"The run stopped before every part was checked: {stop_reason}.",
            }
        manifest_predicate = (
            Batch.manifest_json.is_(None)
            if old_manifest is None
            else Batch.manifest_json == old_manifest
        )
        claimed = await session.execute(
            update(Batch)
            .where(
                Batch.id == batch.id,
                Batch.status == old_status,
                manifest_predicate,
            )
            .values(
                status="failed",
                completed_at=now,
                manifest_json=new_manifest,
            )
            .returning(Batch.id)
        )
        if claimed.scalar_one_or_none() is None:
            logger.info(
                "Skipped orphan reap for batch %s because newer state won",
                batch.ulid,
            )
            continue
        # Keep the loaded object coherent for callers/tests in this transaction.
        batch.status = "failed"
        batch.completed_at = now
        batch.manifest_json = new_manifest
        await mark_pending_items_terminal(
            session,
            batch.id,
            "skipped",
            error_message=RUN_STOPPED_PREFIX + item_reason,
        )
        if stopped is not None:
            stopped.append(batch.ulid)
        reaped += 1
        logger.warning(
            "Reaped orphaned batch %s (status was %s, heartbeat=%s)",
            batch.ulid,
            old_status,
            heartbeat.isoformat() if heartbeat is not None else "absent",
        )
    return reaped


# ---------------------------------------------------------------------------
# Cleanup
# ---------------------------------------------------------------------------


def cleanup_batch_files(batch_ulid: str) -> None:
    """Delete every persisted object for ``batch_ulid``.

    Called by cleanup task after retention period.
    """
    if not batch_ulid or "/" in batch_ulid or "\\" in batch_ulid or batch_ulid in {".", ".."}:
        raise ValueError("invalid batch identifier for cleanup")
    deleted = _batch_store().delete_prefix(batch_ulid)
    logger.info("Cleaned up batch files: batch=%s objects=%d", batch_ulid, deleted)
