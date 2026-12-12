"""Analysis service — pipeline orchestration with hash, dedup, persist.

Wraps the existing analysis pipeline (analyzers, features, scoring) with
SHA-256 hashing, per-user dedup cache lookup, ORM persistence, and usage
event tracking.
"""
from __future__ import annotations

import asyncio
import gc
import hashlib
import logging
import math
import os
import time
from dataclasses import dataclass
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from ulid import ULID

from src import __version__ as _app_version
from src.analysis.base_analyzer import (
    analyze_geometry,
    decimation_issue,
    run_universal_checks,
)
from src.analysis.context import GeometryContext, analysis_mesh_hash
from src.analysis.features import detect_all as detect_features
from src.analysis.models import AnalysisResult, ProcessType, Severity
from src.analysis.processes import get_analyzer
from src.analysis.rules import get_rule_pack
from src.auth.require_api_key import AuthedUser
from src.costing.units import mesh_source_units
from src.db.models import Analysis, UsageEvent
from src.fixes.fix_suggester import enhance_suggestions, get_priority_fixes
from src.matcher.profile_matcher import rank_processes, score_process
from src.services import compute_budget

logger = logging.getLogger("cadverify.analysis_service")


@dataclass(frozen=True)
class AnalysisRun:
    """Internal result plus the exact Analysis row written or reused.

    Request handlers keep receiving the historical response dictionary. Delayed
    workers opt into this wrapper so they can link the exact cache variant that
    ``run_analysis`` selected, rather than racing a later "latest by mesh" query.
    """

    result: dict
    analysis_id: int | None
    stage_timings_ms: dict[str, float] | None = None


def _analysis_core(mesh, target_processes, pack, orientation, suffix, filename,
                    cost_cache_key, pressure_in=None):
    """The pure synchronous analysis core: geometry → context → features →
    universal checks → part type → analyzers → signature → cost-reuse entry.
    Module-level and argument-only so the bounded runner can execute the whole
    pass inside a capped child process; it owns no caches, DB or loop state.

    ``pressure_in`` (``analysis.pressure_screen.PressureScreenInput``) runs the
    clause-anchored UG-27 wall screen when the caller declared a rated
    pressure; None skips it entirely (the default, unchanged behavior).
    """
    sync_timings: dict[str, float] = {}
    sync_started = time.perf_counter()
    geometry = analyze_geometry(mesh)
    sync_timings["geometry"] = _elapsed_ms(sync_started)
    sync_started = time.perf_counter()
    ctx = GeometryContext.build(mesh, geometry)
    sync_timings["context"] = _elapsed_ms(sync_started)
    # ctx.mesh == mesh unless build() decimated an oversize mesh; detect on
    # ctx.mesh so feature indices align with the context per-face arrays.
    sync_started = time.perf_counter()
    features = detect_features(ctx.mesh)
    sync_timings["features"] = _elapsed_ms(sync_started)
    ctx.features = features
    sync_started = time.perf_counter()
    universal_issues = run_universal_checks(mesh)
    sync_timings["universal_checks"] = _elapsed_ms(sync_started)
    # Honestly surface to the user when the mesh was decimated for analysis.
    dec_issue = decimation_issue(ctx)
    if dec_issue is not None:
        universal_issues.append(dec_issue)
    # The clause-anchored pressure screen runs only when the caller declared a
    # rated pressure; it declines loudly (WARNING) rather than silently when
    # geometry or material data cannot support it.
    if pressure_in is not None:
        sync_started = time.perf_counter()
        try:
            from src.analysis.pressure_screen import run_pressure_screen

            universal_issues.extend(run_pressure_screen(ctx, pressure_in))
        except Exception:
            logger.exception("pressure screen failed — reported as unavailable")
            from src.analysis.models import Issue, Severity

            universal_issues.append(Issue(
                code="PRESSURE_SCREEN_UNAVAILABLE",
                severity=Severity.WARNING,
                message="Pressure screen could not run: an internal error occurred. "
                        "This is a screen, not a certification.",
                process=None,
            ))
        sync_timings["pressure_screen"] = _elapsed_ms(sync_started)
    # What the file holds (one solid, or several bodies and what kind of set),
    # on the analysis mesh so body faces line up with the 3D view.
    sync_started = time.perf_counter()
    part_type = _part_type(ctx.mesh)
    sync_timings["part_type"] = _elapsed_ms(sync_started)

    process_scores = []
    sync_started = time.perf_counter()
    for proc in target_processes:
        new_analyzer = get_analyzer(proc)
        if new_analyzer is None:
            logger.warning(
                "No registered analyzer for process %s -- skipping",
                proc.value,
            )
            continue
        try:
            proc_issues = new_analyzer.analyze(ctx)
        except Exception:
            logger.exception("Analyzer failed for %s", proc.value)
            continue
        if pack:
            proc_issues = pack.apply(proc_issues, proc)
        ps = score_process(proc_issues, geometry, proc)
        process_scores.append(ps)
    sync_timings["process_analyzers"] = _elapsed_ms(sync_started)
    if orientation is not None:
        from src.analysis.orientation import all_issues, turn_points_to_file

        # Region centres in the file's coordinates, like its 3D view.
        turn_points_to_file(orientation, all_issues(universal_issues, process_scores))

    # Customer-context Slice 1: compute the 18-dim shape signature while the
    # mesh + geometry + ctx are still alive (they are freed before persist).
    # Best-effort / NON-FATAL — a signature failure must never affect analysis.
    signature_vec = None
    sync_started = time.perf_counter()
    try:
        from src.eval.similarity import feature_vector

        # A turned check is the same part: the corpus keeps the file's own signature.
        if orientation is None:
            signature_vec = feature_vector(ctx.mesh, geometry, ctx).tolist()
    except Exception:
        logger.warning(
            "shape-signature computation failed — corpus write-back skipped",
            exc_info=True,
        )
    sync_timings["signature"] = _elapsed_ms(sync_started)
    cost_entry = None
    if cost_cache_key is not None:
        try:
            cost_entry = _cost_engine_entry(
                mesh, geometry, ctx, universal_issues, process_scores,
                suffix, filename,
            )
        except Exception:
            logger.warning("analysed-part reuse skipped", exc_info=True)
    return (
        geometry, ctx, features, universal_issues, process_scores,
        signature_vec, sync_timings, cost_entry, part_type,
    )




def _analysis_return(
    result: dict,
    analysis_id: int | None,
    return_persisted_id: bool,
    stage_timings_ms: dict[str, float] | None = None,
) -> dict | AnalysisRun:
    if return_persisted_id:
        return AnalysisRun(
            result=result,
            analysis_id=analysis_id,
            stage_timings_ms=stage_timings_ms,
        )
    return result


def _elapsed_ms(started: float) -> float:
    return round((time.perf_counter() - started) * 1000, 1)

_PERF_STAGE_ORDER = (
    "upload_read",
    "hash",
    "cache_lookup",
    "parse",
    "geometry",
    "context",
    "features",
    "universal_checks",
    "pressure_screen",
    "process_analyzers",
    "signature",
    "serialize",
    "pmi",
    "persistence",
    "total",
)


def server_timing_header(stage_timings_ms: dict[str, float] | None) -> str | None:
    """Serialize bounded internal durations for the authenticated public route.

    Names are a fixed allowlist and values are finite, non-negative milliseconds.
    No CAD names, tenant identifiers, hashes, or other request data can enter the
    response header.
    """
    if not stage_timings_ms:
        return None
    values: list[str] = []
    for name in _PERF_STAGE_ORDER:
        value = stage_timings_ms.get(name)
        if not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
            continue
        values.append(f"{name};dur={value:.1f}")
    return ", ".join(values) or None


def _force_gc_after_analysis() -> bool:
    """Return True if FORCE_GC_AFTER_ANALYSIS=true (default false)."""
    return os.getenv("FORCE_GC_AFTER_ANALYSIS", "false").strip().lower() == "true"


# ---------------------------------------------------------------------------
# Hashing utilities
# ---------------------------------------------------------------------------


async def release_read_connection(session) -> None:
    """End a web request's read-only transaction before it waits for compute room.

    A session holds its pooled connection from its first query until it
    commits. ``/validate`` and ``/validate/cost`` read (the cached analysis, the
    shop) and then wait up to ``COMPUTE_WAIT_SECONDS`` for room and compute for
    up to a minute; that connection would stay out of the pool all along. When
    the session has only read, commit it now: the next query takes a
    connection again. Only in a web process (a worker's session may carry its
    job's writes), and never with pending changes.
    """
    if not isinstance(session, AsyncSession) or compute_budget.default_wait() is None:
        return
    try:
        if not session.in_transaction() or session.new or session.dirty or session.deleted:
            return
        await session.commit()
    except Exception:
        logger.debug("could not end the read transaction before the compute wait", exc_info=True)


def compute_mesh_hash(file_bytes: bytes) -> str:
    """SHA-256 hex digest of raw uploaded file bytes (D-09)."""
    return hashlib.sha256(file_bytes).hexdigest()


def compute_process_set_hash(process_values: list[str]) -> str:
    """SHA-256 of sorted, comma-joined process type values (D-11)."""
    canonical = ",".join(sorted(process_values))
    return hashlib.sha256(canonical.encode()).hexdigest()


async def _persist_source_evidence(
    org_id: str,
    mesh_hash: str,
    filename: str,
    file_bytes: bytes,
    *,
    parsed_mesh=None,
    parse_mesh_async_fn=None,
    source_units: str = "mm",
) -> None:
    """Persist exact source plus a canonical STL derivative.

    The derivative lets the ground-truth engine consume STEP/IGES sources
    without a second CAD kernel dependency. Cache hits lazily backfill it by
    parsing only when the object is absent.
    """
    from src.services.source_artifact_service import (
        costable_mesh_exists,
        save_costable_mesh_artifact,
        save_source_artifact,
    )

    async def _ensure_costable_derivative() -> None:
        if await costable_mesh_exists(org_id, mesh_hash, source_units=source_units):
            return
        mesh = parsed_mesh
        if mesh is None:
            if parse_mesh_async_fn is None:
                raise RuntimeError("source evidence requires a parsed mesh")
            mesh, _suffix = await parse_mesh_async_fn(file_bytes, filename)
            if source_units != "mm":
                from src.costing.units import scale_mesh_to_mm

                mesh = scale_mesh_to_mm(mesh, source_units)
        payload = await compute_budget.run_within_budget(
            mesh.export, file_type="stl", label="costable stl",
            need_bytes=compute_budget.need_for_data(file_bytes, filename),
        )
        if not isinstance(payload, (bytes, bytearray, memoryview)) or not payload:
            raise RuntimeError("CAD parser did not produce a costable STL derivative")
        await save_costable_mesh_artifact(org_id, mesh_hash, bytes(payload), source_units=source_units)

    # The exact source object and the canonical derivative have independent,
    # deterministic keys. Persist them concurrently, but await both before the
    # request can succeed: latency falls without weakening evidence durability.
    async with asyncio.TaskGroup() as evidence_writes:
        evidence_writes.create_task(
            save_source_artifact(org_id, mesh_hash, filename, file_bytes)
        )
        evidence_writes.create_task(_ensure_costable_derivative())


# ---------------------------------------------------------------------------
# Cache lookup
# ---------------------------------------------------------------------------


async def _check_cache(
    session: AsyncSession,
    user_id: int,
    mesh_hash: str,
    process_set_hash: str,
    analysis_version: str,
    *,
    org_id: str | None = None,
) -> Analysis | None:
    """Return an existing Analysis row from the caller's organization.

    Request paths may omit ``org_id`` and use the caller's validated active-org
    subquery. Delayed workers pass the immutable organization persisted on their
    parent batch/job so a later user organization switch cannot change ownership.
    """
    from src.auth.org_context import caller_org_subquery

    org_scope = org_id if org_id is not None else caller_org_subquery(user_id)
    stmt = select(Analysis).where(
        Analysis.org_id == org_scope,
        Analysis.user_id == user_id,
        Analysis.mesh_hash == mesh_hash,
        Analysis.process_set_hash == process_set_hash,
        Analysis.analysis_version == analysis_version,
    )
    return (await session.execute(stmt)).scalars().first()


# ---------------------------------------------------------------------------
# Persist analysis
# ---------------------------------------------------------------------------


def _nullable_api_key_id(user: AuthedUser) -> int | None:
    """Return a real API-key FK, or NULL for dashboard-session auth."""
    return user.api_key_id or None


def _sanitize_nonfinite(value: Any) -> Any:
    """Recursively replace non-finite floats (NaN / ±Inf) with ``None``.

    A degenerate / zero-volume mesh makes trimesh emit NaN for stats like
    center_of_mass; NaN and Inf are *not* valid JSON, so an unsanitized
    result_json makes the asyncpg JSONB INSERT raise
    ``InvalidTextRepresentationError`` and the endpoint returns HTTP 500.

    This is the persist-boundary guard: non-finite → ``null`` (honest
    "uncomputable", never a fabricated ``0``). The verdict itself is untouched
    — the user still gets the honest "geometry invalid" answer, just without a
    crash. Applied to the whole result dict as defense-in-depth on top of the
    per-stat guard in ``analyze_geometry``.
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {k: _sanitize_nonfinite(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_nonfinite(v) for v in value]
    return value


async def _persist_analysis(
    session: AsyncSession,
    user: AuthedUser,
    mesh_hash: str,
    process_set_hash: str,
    analysis_version: str,
    filename: str,
    file_type: str,
    file_size_bytes: int,
    result_json: dict,
    verdict: str,
    face_count: int,
    duration_ms: float,
    signature_vec: Optional[list] = None,
    org_id: str | None = None,
) -> Analysis:
    """Insert a new Analysis row and flush to get the assigned id."""
    from src.auth.org_context import resolve_org

    # Persist-boundary guard: strip non-finite floats (NaN/±Inf) so the JSONB
    # INSERT cannot throw InvalidTextRepresentationError (degenerate meshes).
    result_json = _sanitize_nonfinite(result_json)

    analysis = Analysis(
        ulid=str(ULID()),
        user_id=user.user_id,
        org_id=(org_id if org_id is not None else await resolve_org(session, user.user_id)),
        api_key_id=_nullable_api_key_id(user),
        mesh_hash=mesh_hash,
        process_set_hash=process_set_hash,
        analysis_version=analysis_version,
        filename=filename,
        file_type=file_type,
        file_size_bytes=file_size_bytes,
        result_json=result_json,
        verdict=verdict,
        face_count=face_count,
        duration_ms=duration_ms,
    )
    session.add(analysis)
    await session.flush()  # get id assigned

    # Maintain the materialized per-part catalog projection (Aramco GAP 2 — scale
    # to millions). Same-transaction + graceful-degrade: a projection failure is
    # isolated in a SAVEPOINT and swallowed, never breaking this persist.
    from src.services import part_summary_service

    await part_summary_service.refresh_part_summary_safe(
        session, analysis.org_id, analysis.mesh_hash
    )

    # Customer-context Slice 1: enter this part into the org's identity-retrieval
    # corpus (org-scoped shape signature). The name-hint is the uploaded filename
    # (the name from the file); declared_part_id/program stay NULL until the
    # customer declares them. Best-effort + graceful-degrade in a SAVEPOINT — a
    # corpus write can NEVER break this live analysis persist.
    from src.services import part_signature_service

    await part_signature_service.upsert_signature_safe(
        session,
        analysis.org_id,
        analysis.mesh_hash,
        signature_vec,
        declared_name=filename,
        source="upload",
    )
    return analysis


# ---------------------------------------------------------------------------
# Usage event
# ---------------------------------------------------------------------------


async def _write_usage_event(
    session: AsyncSession,
    user: AuthedUser,
    event_type: str,
    analysis_id: int | None,
    mesh_hash: str | None,
    duration_ms: float | None,
    face_count: int | None,
    org_id: str | None = None,
) -> None:
    """Append a usage_events row (same transaction as analysis persist)."""
    from src.auth.org_context import resolve_org

    event = UsageEvent(
        user_id=user.user_id,
        org_id=(org_id if org_id is not None else await resolve_org(session, user.user_id)),
        api_key_id=_nullable_api_key_id(user),
        event_type=event_type,
        analysis_id=analysis_id,
        mesh_hash=mesh_hash,
        duration_ms=duration_ms,
        face_count=face_count,
    )
    session.add(event)


# ---------------------------------------------------------------------------
# Lazy imports from routes to avoid circular dependency
# (routes.py imports analysis_service; analysis_service needs route helpers)
# ---------------------------------------------------------------------------


def _get_route_helpers():
    """Import route-level helpers lazily to break circular import."""
    from src.api.routes import (
        _analysis_timeout_sec,
        _issue_to_dict,
        _parse_mesh,
        _parse_mesh_async,
        _resolve_target_processes,
        _to_response,
    )
    return (
        _analysis_timeout_sec,
        _issue_to_dict,
        _parse_mesh,
        _resolve_target_processes,
        _to_response,
        _parse_mesh_async,
    )


# ---------------------------------------------------------------------------
# Main entry points
# ---------------------------------------------------------------------------


def _pressure_fingerprint(screen) -> str:
    """Isolate pre-guardrail results and keep every input bit in the cache key."""
    import json

    values = [screen.rated_pressure_bar, screen.material_grade, screen.yield_mpa, screen.tensile_mpa]
    return "pressure-v2=" + hashlib.sha256(json.dumps(values).encode()).hexdigest()


def _resolve_pressure_material(rated_pressure_bar: float, grade: str):
    """Build the screen's input from the caller's declared pressure + grade.

    Pressure requires a specific metal profile or an explicit alias. The cost
    parser accepts partial descriptions and substitutes such as 316 for 316L.
    Those must never silently select strengths here.
    """
    from src.analysis.pressure_screen import PressureScreenInput

    yield_mpa: float | None = None
    tensile_mpa: float | None = None
    if grade.strip():
        try:
            from src.costing.material_grades import family_of_grade, grade_of
            from src.profiles.loader import MATERIALS_STRUCTURED

            key = " ".join(grade.casefold().split())
            wanted = {
                "316l": "ss316l", "ss 316l": "ss316l", "316l stainless": "ss316l",
                "4130": "aisi 4130", "4140": "aisi 4140", "a105": "astm a105",
                "a182 f22": "astm a182 f22", "2205": "duplex 2205", "2507": "super duplex 2507",
            }.get(key, key)
            for m in MATERIALS_STRUCTURED:
                if m.name.casefold() != wanted:
                    continue
                material_key = grade_of(m.name)
                if material_key != "mild_steel" and family_of_grade(material_key) in {
                    "steel", "stainless", "aluminum", "nickel", "titanium",
                }:
                    yield_mpa = m.yield_strength
                    tensile_mpa = m.tensile_strength
                    break
        except Exception:
            logger.warning("pressure material resolution failed", exc_info=True)
    return PressureScreenInput(
        rated_pressure_bar=float(rated_pressure_bar),
        material_grade=grade.strip(),
        yield_mpa=yield_mpa,
        tensile_mpa=tensile_mpa,
    )


async def run_analysis(
    file_bytes: bytes,
    filename: str,
    processes: str | None,
    rule_pack: str | None,
    user: AuthedUser,
    session: AsyncSession,
    include_thickness: bool = False,
    org_id: str | None = None,
    source_units: str | None = None,
    return_persisted_id: bool = False,
    orientation=None,
    rated_pressure_bar: float | None = None,
    material_grade: str | None = None,
) -> dict | AnalysisRun:
    """Full analysis pipeline (see ``_run_analysis``), within the compute budget.

    A fresh analysis holds room in the process's compute budget from its parse
    until it returns (``src.services.compute_budget``; a web request waits at
    most ``COMPUTE_WAIT_SECONDS`` for it, then answers 429 ``server_busy``). A
    cached result takes none. Inside a caller's hold (a catalog part, a big
    file's check) it joins that one.
    """
    async with compute_budget.deferred_hold(label="analysis") as room:
        return await _run_analysis(
            file_bytes, filename, processes, rule_pack, user, session,
            include_thickness=include_thickness, org_id=org_id, source_units=source_units,
            return_persisted_id=return_persisted_id, orientation=orientation, room=room,
            rated_pressure_bar=rated_pressure_bar, material_grade=material_grade,
        )


async def _run_analysis(
    file_bytes: bytes,
    filename: str,
    processes: str | None,
    rule_pack: str | None,
    user: AuthedUser,
    session: AsyncSession,
    include_thickness: bool = False,
    org_id: str | None = None,
    source_units: str | None = None,
    return_persisted_id: bool = False,
    orientation=None,
    room: "compute_budget.DeferredHold | None" = None,
    rated_pressure_bar: float | None = None,
    material_grade: str | None = None,
) -> dict | AnalysisRun:
    """Full analysis pipeline: hash -> dedup check -> analyze -> persist -> track.

    On cache hit returns stored result_json without running analyzers.
    On cache miss runs the full pipeline, persists, writes usage_event.
    Handles race condition via IntegrityError catch (T-03B-01).

    ``orientation`` (``src.analysis.orientation.Orientation``, or None for the
    file's own) turns the part before analysis: its +Z is the build direction
    for printing and the opening direction for molding. The result says which
    orientation it used (``result["orientation"]``) and is its own cached row.
    The source evidence is the file's own bytes and mesh, never the turned copy.
    """
    # Suffix gate BEFORE the cache lookup. The fresh path rejects unsupported
    # suffixes inside the parse prelude, but a cache hit (same bytes, new
    # filename) skips parsing entirely and would otherwise reach source-
    # evidence persistence, where normalize_suffix raises an unhandled
    # ValueError -> 500. Same status and message as the parse-path gate.
    from pathlib import Path as _Path

    from fastapi import HTTPException

    _suffix = _Path(filename or "").suffix.lower()
    if _suffix not in (".stl", ".step", ".stp", ".iges", ".igs"):
        raise HTTPException(
            status_code=400,
            detail=(
                f"Unsupported file type: {_suffix}. "
                "Use .stl, .step, .stp, .iges, or .igs"
            ),
        )
    (
        analysis_timeout_sec_fn,
        _issue_to_dict,
        _parse_mesh_fn,
        resolve_target_processes_fn,
        to_response_fn,
        parse_mesh_async_fn,
    ) = _get_route_helpers()

    start = time.time()
    request_started = time.perf_counter()
    stage_timings_ms: dict[str, float] = {}

    # 1. Hash raw bytes BEFORE parsing (D-09, D-10)
    stage_started = time.perf_counter()
    mesh_hash = compute_mesh_hash(file_bytes)
    stage_timings_ms["hash"] = _elapsed_ms(stage_started)

    # 2. Resolve target processes
    target_processes = resolve_target_processes_fn(processes)

    # 3. Resolve and validate the optional governed rule pack before cache
    # lookup. A rule pack changes issue severity, requirements, and citations,
    # so its name AND version are part of the cache identity. Without this, an
    # aerospace request could incorrectly reuse a prior ungoverned analysis of
    # the same bytes and processes.
    pack = None
    if rule_pack:
        pack = get_rule_pack(rule_pack)
        if pack is None:
            from fastapi import HTTPException
            from src.analysis.rules import available_rule_packs

            raise HTTPException(
                status_code=400,
                detail=f"Unknown rule pack '{rule_pack}'. Available: {available_rule_packs()}",
            )

    # 4. Process set hash. An inch-authored STL is a different interpreted
    # geometry even when its raw bytes and requested processes are identical.
    # Keep that interpretation in the cache key or an earlier mm result can be
    # returned as a plausible-looking but 25.4×-too-small analysis. Explicit mm
    # remains byte/cache-identical to the historical unset default.
    effective_units = mesh_source_units(filename, source_units)
    process_fingerprint = [p.value for p in target_processes]
    if effective_units != "mm":
        process_fingerprint.append(f"source_units={effective_units}")
    if pack is not None:
        process_fingerprint.append(
            f"rule_pack={pack.name.lower()}@{pack.version}"
        )
    from src.analysis.orientation import OrientationError, parse_orientation

    try:
        orientation = parse_orientation(orientation)
    except OrientationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if orientation is not None:
        # A turned check answers a different question about the same bytes.
        process_fingerprint.append(f"orientation={orientation.key}")
    # The pressure screen's verdict depends on the declared pressure and
    # material, not just the bytes: keep both in the cache identity so a
    # 40-bar answer can never be served for a 150-bar question.
    pressure_in = None
    if rated_pressure_bar is not None:
        pressure_in = _resolve_pressure_material(rated_pressure_bar, material_grade or "")
        process_fingerprint.append(_pressure_fingerprint(pressure_in))
    process_set_hash = compute_process_set_hash(
        process_fingerprint
    )

    # 5. Analysis version from package
    analysis_version = _app_version

    # 6. Cache check.
    # The wall-thickness map is opt-in and deliberately NOT persisted (it would
    # bloat every cached row). It needs a live GeometryContext, which only the
    # fresh path builds — so when the caller asks for it we skip the cache short
    # circuit and run analysis, then attach the map to the RETURNED dict only.
    cached = None
    stage_started = time.perf_counter()
    if not include_thickness:
        cached = await _check_cache(
            session,
            user.user_id,
            mesh_hash,
            process_set_hash,
            analysis_version,
            org_id=org_id,
        )
    stage_timings_ms["cache_lookup"] = _elapsed_ms(stage_started)

    if cached is not None:
        # 7. Cache HIT
        logger.info(
            "Cache hit for user=%s mesh_hash=%.12s… version=%s",
            user.user_id,
            mesh_hash,
            analysis_version,
        )
        stage_started = time.perf_counter()
        # A cache hit still carries the caller's exact upload bytes. Persist
        # them under the winning analysis tenant so downstream calibration and
        # governed exports can reconcile to real source evidence. Older rows
        # are therefore backfilled naturally when a user re-opens the file.
        cached_org_id = getattr(cached, "org_id", None)
        if isinstance(cached_org_id, str) and cached_org_id:
            await _persist_source_evidence(
                cached_org_id,
                mesh_hash,
                filename,
                file_bytes,
                parse_mesh_async_fn=parse_mesh_async_fn,
                source_units=effective_units,
            )
        await _write_usage_event(
            session,
            user,
            "analysis_cached",
            cached.id,
            mesh_hash,
            cached.duration_ms,
            cached.face_count,
            org_id=org_id,
        )
        stage_timings_ms["persistence"] = _elapsed_ms(stage_started)
        stage_timings_ms["total"] = _elapsed_ms(request_started)
        return _analysis_return(
            cached.result_json,
            cached.id,
            return_persisted_id,
            stage_timings_ms,
        )

    # 8. Cache MISS — run full pipeline. Room in the compute budget first: the
    # time limits below start once the work does, not while it waits. The
    # cache lookup's connection goes back to the pool before the wait. A STEP or
    # IGES takes room for its parse, then what its mesh needs (size_to_mesh).
    if room is not None:
        await release_read_connection(session)
        await room.take_for_data(file_bytes, filename, provisional=True)
    # Parse via the ASYNC pooled front door (spawn ProcessPool + per-rung hard
    # wall-clock caps that SIGKILL a runaway worker), NOT the synchronous
    # parse_mesh_fn — a sync gmsh call here runs on the event-loop thread and a
    # pathological periodic-surface part (e.g. nist_ctc_05) grinds 2-3 min,
    # freezing /health, signup, and EVERY other tenant (gauntlet F1). The pooled
    # path keeps the loop free and surfaces an honest error to just this request.
    stage_started = time.perf_counter()
    mesh, suffix = await parse_mesh_async_fn(file_bytes, filename)
    stage_timings_ms["parse"] = _elapsed_ms(stage_started)
    # Sized from the mesh now it is known (a busy 429 when it can't grow in time).
    await compute_budget.size_to_mesh(mesh, file_bytes, filename)
    if effective_units != "mm":
        # STL has no units. Convert the parsed mesh at the single geometry seam,
        # before geometry, features, universal checks, process DFM, and persisted
        # output. `scale_mesh_to_mm` returns a copy for inch and never double-scales.
        from src.costing.units import scale_mesh_to_mm

        mesh = scale_mesh_to_mm(mesh, effective_units)
    # The file's own mesh stays the source evidence; analysis runs on the turned copy.
    file_mesh = mesh
    if orientation is not None:
        mesh = orientation.apply(file_mesh)

    # The cost engine scores every registered process with no rule pack. When
    # this analysis is exactly that (all processes, no pack), keep a copy of
    # the analysed part so pricing this file next skips the same work.
    from src.services import part_geometry_cache

    cost_cache_key = (
        part_geometry_cache.key(user.user_id, file_bytes, filename, effective_units,
                                orientation=orientation.key if orientation is not None else None)
        if not processes and pack is None and getattr(user, "user_id", None) is not None
        else None
    )

    def _run_analysis_sync():
        return _analysis_core(mesh, target_processes, pack, orientation, suffix,
                              filename, cost_cache_key, pressure_in=pressure_in)

    timeout_sec = analysis_timeout_sec_fn()
    try:
        # Containment envelope: on a deployment that enables it, the whole
        # analysis core runs inside a capped, killable child process — a
        # pathological file costs one recycled worker and an honest
        # budget-exceeded answer, never the serving instance. The standard web
        # journey (all processes, no rule pack) is exactly the shape the child
        # runs; anything else (a rule pack, narrowed processes) stays in-thread
        # with the per-analyzer containment the core already applies.
        from src.analysis import bounded as _bounded

        if _bounded.enabled() and pack is None:
            (
                geometry, ctx, features, universal_issues, process_scores,
                signature_vec, sync_timings, cost_entry, part_type,
            ) = await _bounded.run_analysis_core(
                mesh,
                [p.value for p in target_processes],
                orientation,
                suffix,
                filename,
                cost_cache_key,
                timeout_s=min(timeout_sec, _bounded._timeout_s()),
                pressure_in=pressure_in,
            )
        else:
            # On a timeout the thread runs on; it keeps its room until it ends.
            (
                geometry, ctx, features, universal_issues, process_scores,
                signature_vec, sync_timings, cost_entry, part_type,
            ) = (
                await compute_budget.run_within_budget(
                    _run_analysis_sync, timeout=timeout_sec, label="analysis",
                    need_bytes=compute_budget.need_for_data(file_bytes, filename),
                )
            )
    except asyncio.TimeoutError:
        from fastapi import HTTPException

        raise HTTPException(
            status_code=504,
            detail=(
                f"Analysis exceeded ANALYSIS_TIMEOUT_SEC={timeout_sec:.0f}s. "
                f"Reduce scope with ?processes=... or try /validate/quick."
            ),
        )

    stage_timings_ms.update(sync_timings)
    duration_ms = round((time.time() - start) * 1000, 1)

    result = AnalysisResult(
        filename=filename,
        file_type=suffix.lstrip("."),
        geometry=geometry,
        segments=ctx.segments,
        universal_issues=universal_issues,
        process_scores=process_scores,
        analysis_time_ms=duration_ms,
    )

    ranked = rank_processes(result)
    if ranked and ranked[0].score > 0:
        result.best_process = ranked[0].process

    result = enhance_suggestions(result)

    stage_started = time.perf_counter()
    result_dict = to_response_fn(result, features, pack)
    result_dict["analysis_mesh_hash"] = analysis_mesh_hash(ctx.mesh)
    if part_type is not None:
        result_dict["part_type"] = part_type
    if orientation is not None:
        from src.analysis.orientation import record_points_to_file

        # Same faces in the same order as the file's own analysis mesh, so the
        # face hash is the file-frame one the 3D view checks (when not decimated).
        decimated = bool(((ctx.metadata or {}).get("decimation") or {}).get("succeeded"))
        file_face_hash = analysis_mesh_hash(file_mesh if not decimated else orientation.unapply(ctx.mesh))
        result_dict["analysis_mesh_hash"] = file_face_hash
        result_dict["orientation"] = orientation.record(file_face_hash=file_face_hash)
        record_points_to_file(orientation, result_dict)
    stage_timings_ms["serialize"] = _elapsed_ms(stage_started)
    if effective_units != "mm":
        result_dict["source_units"] = {
            "declared": effective_units,
            "scale_to_mm": 25.4,
            "provenance": "USER",
            "note": "Source coordinates scaled once before geometry and DFM analysis.",
        }

    # Tolerance analysis for STEP files with AP242 support
    stage_started = time.perf_counter()
    if suffix.lstrip(".") in ("step", "stp"):
        try:
            from src.parsers.step_ap242_parser import is_ap242_supported
            from src.services.tolerance_service import analyze_tolerances, tolerance_report_to_dict

            if is_ap242_supported():
                tol_report = analyze_tolerances(file_bytes, filename, target_processes)
                result_dict["tolerances"] = tolerance_report_to_dict(tol_report)
        except Exception:
            logger.exception(
                "Tolerance analysis failed for %s -- continuing without tolerances",
                filename,
            )
            result_dict["tolerances"] = {
                "has_pmi": False,
                "pmi_note": "Tolerance analysis failed; results based on geometry only.",
            }
    stage_timings_ms["pmi"] = _elapsed_ms(stage_started)

    # Capture values needed after cleanup
    _face_count = geometry.face_count
    _verdict = result.overall_verdict

    # Opt-in wall-thickness map: serialize from the live ctx BEFORE it is freed.
    # Kept out of result_dict so the persisted/cached JSON stays lean; attached
    # to the returned dict only (see below).
    _thickness_map = None
    if include_thickness:
        from src.analysis.serialization import serialize_wall_thickness

        _thickness_map = serialize_wall_thickness(
            ctx.wall_thickness, decimation=(ctx.metadata or {}).get("decimation")
        )

    # Release mesh + context memory before async persist
    try:
        mesh._cache.clear()
        file_mesh._cache.clear()
    except Exception:
        pass
    del ctx, features, universal_issues, process_scores, geometry
    if _force_gc_after_analysis():
        gc.collect()

    # Persist. This includes the durable analysis row, original source, costable
    # derivative, usage event, and audit event; none may move after the response.
    persisted_analysis_id: int | None = None
    stage_started = time.perf_counter()
    try:
        from src.auth.org_context import resolve_org

        persistence_org_id = (
            org_id if org_id is not None else await resolve_org(session, user.user_id)
        )
        persist_coro = _persist_analysis(
            session=session,
            user=user,
            mesh_hash=mesh_hash,
            process_set_hash=process_set_hash,
            analysis_version=analysis_version,
            filename=filename,
            file_type=suffix.lstrip("."),
            file_size_bytes=len(file_bytes),
            result_json=result_dict,
            verdict=_verdict,
            face_count=_face_count,
            duration_ms=duration_ms,
            signature_vec=signature_vec,
            org_id=persistence_org_id,
        )
        if isinstance(persistence_org_id, str) and persistence_org_id:
            # The SQL evidence row/projections and object-store source/derivative
            # do not depend on each other. A TaskGroup keeps the strict all-or-
            # error boundary while overlapping their I/O.
            async with asyncio.TaskGroup() as persistence_writes:
                analysis_task = persistence_writes.create_task(persist_coro)
                persistence_writes.create_task(
                    _persist_source_evidence(
                        persistence_org_id,
                        mesh_hash,
                        filename,
                        file_bytes,
                        parsed_mesh=file_mesh,
                        source_units=effective_units,
                    )
                )
            analysis = analysis_task.result()
        else:
            analysis = await persist_coro
        persisted_analysis_id = analysis.id
        await _write_usage_event(
            session,
            user,
            "analysis_complete",
            analysis.id,
            mesh_hash,
            duration_ms,
            _face_count,
            org_id=org_id,
        )

        # Audit: analysis.created
        from src.services.audit_service import emit_event
        await emit_event(
            session,
            actor_id=user.user_id,
            action="analysis.created",
            resource_type="analysis",
            resource_id=analysis.ulid, file_hash=mesh_hash,
            result_summary=_verdict,
            detail={"process_set_hash": process_set_hash, "file_name": filename},
            org_id=analysis.org_id,
        )
    except (IntegrityError, ExceptionGroup) as exc:
        # TaskGroup wraps a racing insert; unrelated source/storage failures
        # (including mixed groups) must still fail the durable-write boundary.
        if isinstance(exc, ExceptionGroup) and exc.split(IntegrityError)[1] is not None:
            raise
        # T-03B-01: Race condition — concurrent duplicate insert.
        # Roll back the failed flush and re-query the winning row.
        await session.rollback()
        logger.info(
            "IntegrityError on dedup insert (race), re-querying cache for user=%s mesh=%.12s…",
            user.user_id,
            mesh_hash,
        )
        cached = await _check_cache(
            session,
            user.user_id,
            mesh_hash,
            process_set_hash,
            analysis_version,
            org_id=org_id,
        )
        if cached is not None:
            await _write_usage_event(
                session,
                user,
                "analysis_cached",
                cached.id,
                mesh_hash,
                cached.duration_ms,
                cached.face_count,
                org_id=org_id,
            )
            if cost_entry is not None and cost_cache_key is not None:  # an entry is made only under a key
                part_geometry_cache.put(cost_cache_key, cost_entry)
            stage_timings_ms["persistence"] = _elapsed_ms(stage_started)
            stage_timings_ms["total"] = _elapsed_ms(request_started)
            return _analysis_return(
                _with_thickness(cached.result_json, _thickness_map),
                cached.id,
                return_persisted_id,
                stage_timings_ms,
            )
        # If re-query also fails, just return the computed result
        # (usage event lost but the user still gets their response).
        logger.warning("Re-query after IntegrityError returned None — returning computed result")

    # Persistence is done with the mesh: keep the analysed part for pricing.
    if cost_entry is not None and cost_cache_key is not None:  # an entry is made only under a key
        part_geometry_cache.put(cost_cache_key, cost_entry)
    stage_timings_ms["persistence"] = _elapsed_ms(stage_started)
    stage_timings_ms["total"] = _elapsed_ms(request_started)
    return _analysis_return(
        _with_thickness(result_dict, _thickness_map),
        persisted_analysis_id,
        return_persisted_id,
        stage_timings_ms,
    )


def _part_type(mesh) -> dict | None:
    """``src.analysis.part_types.describe`` for the check, bounded; None if it fails.

    A one-shell file answers at once; several bodies get their stock shapes and
    contacts within ``PART_TYPE_BUDGET_SEC`` (default 8 s).
    """
    from src.analysis.part_types import describe

    try:
        budget = float(os.getenv("PART_TYPE_BUDGET_SEC", "8"))
    except ValueError:
        budget = 8.0
    try:
        out = _sanitize_nonfinite(describe(mesh, single_detail=False, cad_provisional=True,
                                           time_budget_sec=max(1.0, budget)))
        return out if isinstance(out, dict) else None
    except Exception:
        logger.warning("part type reading failed; the check goes on without it", exc_info=True)
        return None


def _cost_engine_entry(mesh, geometry, ctx, universal_issues, process_scores, suffix, filename):
    """The analysed part exactly as the cost engine builds it
    (``routes._run_cost_engine_ctx``) from the objects this analysis made, or
    None when this analysis didn't score every registered process.

    The cost engine scores the registered processes in registry order with no
    rule pack and keeps the issues as the analyzers wrote them; this analysis
    goes on to add cross-process suggestions to its own issues in place, so the
    entry takes copies first.
    """
    import copy

    from src.analysis.processes import base as pbase
    from src.eval.similarity import feature_vector
    from src.services import part_geometry_cache

    by_process = {ps.process: ps for ps in process_scores}
    order = [p for p in pbase._REGISTRY if get_analyzer(p)]
    if any(p not in by_process for p in order):
        return None  # an analyzer failed here; the cost engine would run it again
    result = AnalysisResult(
        filename=filename,
        file_type="stl",
        geometry=geometry,
        segments=copy.deepcopy(ctx.segments),
        universal_issues=copy.deepcopy(universal_issues),
        process_scores=copy.deepcopy([by_process[p] for p in order]),
    )
    rank_processes(result)
    return part_geometry_cache.AnalysedPart(
        result=result,
        mesh=mesh,
        features=ctx.features,
        identity_vec=feature_vector(mesh, geometry, ctx),
        suffix=suffix,
        faces=int(len(mesh.faces)),
    )


def _with_thickness(result_dict: dict, thickness_map: dict | None) -> dict:
    """Attach the opt-in wall-thickness map to a RETURNED response dict.

    Returns a shallow copy with ``wall_thickness_map`` added so the map never
    ends up on the persisted/cached ``result_dict`` (default responses stay
    lean). A no-op when the map was not requested.
    """
    if not thickness_map:
        return result_dict
    return {**result_dict, "wall_thickness_map": thickness_map}


async def get_latest_analysis_id(
    session: AsyncSession,
    user_id: int,
    mesh_hash: str,
    *,
    org_id: str | None = None,
) -> int | None:
    """Return the latest analysis for an organization + user + mesh hash.

    Used by the async SAM-3D submit path to link the job to the just-persisted
    analysis row without changing run_analysis's return signature. Request
    paths resolve the caller's validated active organization in SQL; delayed
    workers pass their parent row's persisted ``org_id`` explicitly.
    """
    from src.auth.org_context import caller_org_subquery
    from sqlalchemy import desc

    org_scope = org_id if org_id is not None else caller_org_subquery(user_id)
    stmt = (
        select(Analysis.id)
        .where(
            Analysis.org_id == org_scope,
            Analysis.user_id == user_id,
            Analysis.mesh_hash == mesh_hash,
        )
        .order_by(desc(Analysis.created_at))
        .limit(1)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def run_quick_analysis(
    file_bytes: bytes,
    filename: str,
    user: AuthedUser,
    session: AsyncSession,
    org_id: str | None = None,
) -> dict:
    """Quick pass/fail — universal checks only, with dedup + usage tracking."""
    (
        _analysis_timeout_sec_fn,
        _issue_to_dict,
        _parse_mesh_fn,
        _resolve_target_processes_fn,
        _to_response_fn,
        parse_mesh_async_fn,
    ) = _get_route_helpers()

    start = time.time()

    mesh_hash = compute_mesh_hash(file_bytes)
    process_set_hash = compute_process_set_hash(["quick"])
    analysis_version = _app_version

    # Cache check
    cached = await _check_cache(
        session,
        user.user_id,
        mesh_hash,
        process_set_hash,
        analysis_version,
        org_id=org_id,
    )

    if cached is not None:
        logger.info(
            "Quick cache hit for user=%s mesh_hash=%.12s…",
            user.user_id,
            mesh_hash,
        )
        cached_org_id = getattr(cached, "org_id", None)
        if isinstance(cached_org_id, str) and cached_org_id:
            await _persist_source_evidence(
                cached_org_id,
                mesh_hash,
                filename,
                file_bytes,
                parse_mesh_async_fn=parse_mesh_async_fn,
            )
        await _write_usage_event(
            session,
            user,
            "analysis_cached",
            cached.id,
            mesh_hash,
            cached.duration_ms,
            cached.face_count,
            org_id=org_id,
        )
        return cached.result_json

    # Cache miss — run quick analysis. Async pooled parse (off the event loop,
    # hard-capped) — same reason as run_analysis: a sync gmsh call here freezes
    # every tenant on a pathological part (gauntlet F1).
    async with compute_budget.hold_for_data(file_bytes, filename, label="quick check"):
        mesh, suffix = await parse_mesh_async_fn(file_bytes, filename)

        def _quick():
            return analyze_geometry(mesh), run_universal_checks(mesh)

        # Off the event loop, holding its room until the thread ends.
        geometry, issues = await compute_budget.run_within_budget(_quick, label="quick check")
    has_errors = any(i.severity == Severity.ERROR for i in issues)

    duration_ms = round((time.time() - start) * 1000, 1)

    result_dict = {
        "filename": filename,
        "verdict": "fail" if has_errors else "pass",
        "geometry": {
            "vertices": geometry.vertex_count,
            "faces": geometry.face_count,
            "volume_mm3": round(geometry.volume, 1),
            "bounding_box_mm": [round(d, 1) for d in geometry.bounding_box.dimensions],
            "is_watertight": geometry.is_watertight,
        },
        "issues": [
            {
                "code": i.code,
                "severity": i.severity.value,
                "message": i.message,
                "fix": i.fix_suggestion,
            }
            for i in issues
        ],
    }

    verdict = "fail" if has_errors else "pass"

    # Persist
    try:
        analysis = await _persist_analysis(
            session=session,
            user=user,
            mesh_hash=mesh_hash,
            process_set_hash=process_set_hash,
            analysis_version=analysis_version,
            filename=filename,
            file_type=suffix.lstrip("."),
            file_size_bytes=len(file_bytes),
            result_json=result_dict,
            verdict=verdict,
            face_count=geometry.face_count,
            duration_ms=duration_ms,
            org_id=org_id,
        )
        if isinstance(analysis.org_id, str) and analysis.org_id:
            await _persist_source_evidence(
                analysis.org_id,
                mesh_hash,
                filename,
                file_bytes,
                parsed_mesh=mesh,
            )
        await _write_usage_event(
            session,
            user,
            "analysis_complete",
            analysis.id,
            mesh_hash,
            duration_ms,
            geometry.face_count,
            org_id=org_id,
        )
    except IntegrityError:
        await session.rollback()
        logger.info(
            "IntegrityError on quick dedup insert, re-querying for user=%s",
            user.user_id,
        )
        cached = await _check_cache(
            session,
            user.user_id,
            mesh_hash,
            process_set_hash,
            analysis_version,
            org_id=org_id,
        )
        if cached is not None:
            await _write_usage_event(
                session,
                user,
                "analysis_cached",
                cached.id,
                mesh_hash,
                cached.duration_ms,
                cached.face_count,
                org_id=org_id,
            )
            return cached.result_json
        logger.warning("Re-query after IntegrityError returned None — returning computed result")

    return result_dict
