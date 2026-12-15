"""Catalog service — the org-scoped parts×decisions grid (W1 step 4).

The read surface behind the "lakehouse" catalog: one row per PART (a distinct
``mesh_hash`` within the caller's org), unifying the two artifacts a part can
have — a DFM **analysis** (``analyses``) and a should-cost **decision**
(``cost_decisions``) — into a single grid row. It is the backend the FE-4
catalog door will consume instead of joining the raw ``/analyses`` +
``/cost-decisions`` endpoints on the client.

Two layers, deliberately split:

* **Pure derivation** (this module's top half) — no DB, no I/O. Reads the
  engine's own ``report_to_dict`` / analysis ``result_json`` VERBATIM and derives
  every grid cell (route, unit cost, findings, posture, lifecycle). It is a
  1:1 Python port of the frontend's ``lib/catalog.ts`` + ``lib/dfm-scope.ts`` so
  the two implementations never drift, and it is unit-testable with plain dicts.

* **DB query** (``build_catalog``) — org-scoped fetch + latest-per-part fold +
  hydration, then hands each part to the pure derivation. The tenant boundary is
  ``org_id`` (resolved from the caller upstream) — a caller only ever sees their
  own org's parts.

Honesty contract (identical to the live decision / FE catalog):
  * ``unit_cost`` is WITHHELD (null) on a DFM-blocked route — the grid never
    prints a make-price for a part that can't be made as-designed.
  * ``findings`` is null when the part has no analysis (a cost decision alone
    does NOT embed the DFM Issue array) — an honest absence, never faked from
    the route's blocker count (which is surfaced separately, real).
  * ``unit_cost.validated`` rides the engine's ``confidence.validated`` — which
    is ``False`` for every band today (no Zoox ground truth yet). No number is
    ever laundered into "validated" by living in the catalog.
"""
from __future__ import annotations

import base64
import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Optional, Sequence

from sqlalchemy import and_, func, literal, select, true, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from src.analysis.process_names import PROCESS_NAME, process_label as shared_process_label
from src.costing.price_scope import display_decision, eligible, priced_result, scoped_estimates
from src.db.models import Analysis, CostDecision, PartContext, PartSummary
from src.money import positive_price, price_difference
from src.services import part_context_service as pcsvc

logger = logging.getLogger("cadverify.catalog_service")

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

# Safety cap on how many rows we scan per source table before folding to parts.
# v1's catalog is "early, mostly-empty" (plan §4 W1.4 / vision §8 Q3), so a
# generous cap is never hit in practice; it exists so a pathological org cannot
# force an unbounded scan/hydrate. When a scan hits the cap the response carries
# ``truncated: true`` — the omission is declared, never silent. The scale path
# (a denormalized per-part catalog summary refreshed on write) is a real W-track
# follow-up, not pretended-away here.
CATALOG_SCAN_CAP = 2000

_COSTED = "Costed"
_DRAFTED = "Drafted"


# ---------------------------------------------------------------------------
# Pure derivation — DFM finding scoping (port of frontend lib/dfm-scope.ts)
# ---------------------------------------------------------------------------


def issue_severity_bucket(severity: str) -> str:
    """Issue severity -> headline bucket (mirrors ``lib/dfm-scope`` exactly).

    error/critical/fail -> critical · warning/warn -> advisory · else info.
    The backend Severity enum only emits error/warning/info, but the extra
    aliases keep this byte-identical to the frontend so a future severity never
    silently drifts between the two.
    """
    if severity in ("error", "critical", "fail"):
        return "critical"
    if severity in ("warning", "warn"):
        return "advisory"
    return "info"


def scoped_findings(result_json: dict, scoped_processes: list[str]) -> dict:
    """Route-scoped DFM finding counts from an analysis ``result_json``.

    The #1 demo trust-killer (FRAGILE-1) fixed the same way the FE does it: the
    count reflects the route the part will ACTUALLY be made by — the recommended
    process's issues PLUS the part-level ``universal_issues`` (geometry validity,
    non-watertight, …) which are real regardless of process. Issues from
    processes NOT on the route do not inflate the count. Deduped by
    ``(code, message)`` (first occurrence wins the severity, universal first),
    matching ``lib/dfm-scope`` ``collect``.
    """
    in_scope = {p for p in scoped_processes if p}
    seen: dict[tuple, str] = {}

    def push(issue: dict) -> None:
        key = (issue.get("code"), issue.get("message"))
        if key not in seen:
            seen[key] = issue_severity_bucket(issue.get("severity", ""))

    for iss in result_json.get("universal_issues") or []:
        push(iss)
    for ps in result_json.get("process_scores") or []:
        if ps.get("process") in in_scope:
            for iss in ps.get("issues") or []:
                push(iss)

    counts = {"total": 0, "critical": 0, "advisory": 0, "info": 0}
    for bucket in seen.values():
        counts["total"] += 1
        counts[bucket] += 1
    return counts


# ---------------------------------------------------------------------------
# Pure derivation — cost posture / route / unit (port of lib/catalog.ts)
# ---------------------------------------------------------------------------


def posture(drivers: Optional[list[dict]]) -> dict:
    """Provenance mix across an estimate's drivers (filled vs hollow).

    grounded = MEASURED + SHOP + USER (filled markers) · guess = DEFAULT (hollow
    ring). ``grounded_pct`` is grounded/total in [0,1], 0 when there are no
    drivers. 1:1 with ``lib/catalog.ts`` ``posture``.
    """
    c = {"measured": 0, "shop": 0, "user": 0, "default": 0}
    for d in drivers or []:
        prov = d.get("provenance")
        if prov == "MEASURED":
            c["measured"] += 1
        elif prov == "SHOP":
            c["shop"] += 1
        elif prov == "USER":
            c["user"] += 1
        else:
            c["default"] += 1
    total = c["measured"] + c["shop"] + c["user"] + c["default"]
    grounded = c["measured"] + c["shop"] + c["user"]
    return {
        **c,
        "total": total,
        "grounded": grounded,
        "guess": c["default"],
        "grounded_pct": round(grounded / total, 4) if total > 0 else 0.0,
    }


def opening_basis(quantities, declared: Optional[int] = None) -> Optional[dict]:
    """The quantity a part opens at, the ONE rule the parts list, the part page
    (frontend ``part/model.ts`` ``openingQty``), the catalog board and Decision
    share (ce-19, me-22, op-08), and why:

    * the part's declared yearly quantity when the record priced it (``declared``);
    * else 10 when priced, else the first priced quantity of 10 or more, else the
      largest (``default``). A yearly quantity the record didn't price falls
      through to the default; the part page says so and offers to price it.

    ``tests/fixtures/opening_qty_cases.json`` holds both twins to the same cases.
    ``{"qty": 100, "basis": "default", "declared": 800}``; None when nothing was priced."""
    qs = sorted({int(q) for q in (quantities or []) if isinstance(q, (int, float)) and not isinstance(q, bool) and q > 0})
    if not qs:
        return None
    d = int(declared) if isinstance(declared, (int, float)) and not isinstance(declared, bool) and declared > 0 else None
    if d is not None and d in qs:
        return {"qty": d, "basis": "declared", "declared": d}
    q = 10 if 10 in qs else next((q for q in qs if q >= 10), qs[-1])
    return {"qty": q, "basis": "default", "declared": d}


def opening_qty(quantities, declared: Optional[int] = None) -> Optional[int]:
    """``opening_basis``'s quantity."""
    b = opening_basis(quantities, declared)
    return b["qty"] if b else None


async def annotate_rates(session: AsyncSession, org_id: Optional[str], rows: list[dict]) -> list[dict]:
    """Each costed row's ``rates``: the rate card its price was figured at against the
    one in effect (``rate_card_basis.basis``), one read for the whole page (ce-10)."""
    from src.services import rate_card_basis
    from src.services.rate_library_service import rate_library_enabled

    costed = [r for r in rows if isinstance(r.get("cost_decision"), dict)]
    if not costed or not org_id:
        return rows
    card_rows = await rate_card_basis.org_rate_rows(session, org_id)
    enabled = rate_library_enabled()
    for r in costed:
        cd = r["cost_decision"]
        made = cd.get("created_at") or r.get("updated_at")
        try:
            when = datetime.fromisoformat(made) if isinstance(made, str) else None
        except ValueError:
            when = None
        stamp = {"rate_card": {"version": cd["rate_card"]}} if isinstance(cd.get("rate_card"), int) else {}
        r["rates"] = rate_card_basis.basis(stamp, when, card_rows, enabled=enabled)
    return rows


def make_now_estimate(cost_result_json: dict, *, at_opening_qty: bool = False,
                      declared: Optional[int] = None) -> Optional[dict]:
    """The estimate behind the recommended make-now route.

    The FIRST estimate whose ``process`` equals ``decision.make_now_process`` —
    the same ``pickEstimate`` convention the saved-decision hero and the resident
    Inspector use. None when there is no decision or no matching estimate.

    ``at_opening_qty``: ScaleCAD's pick at the quantity the part page opens at
    (``opening_qty``): the estimate of ``decision.recommendation[q]``'s process
    and material at that quantity, the one the part page's Decision picks there
    (the in-house rule applied, a tie included), so the parts list and the part
    page show the same route and price (ce-19, me-22). Without a recommendation
    at that quantity, the make-now estimate there, as before.
    """
    decision = display_decision(cost_result_json) or {}
    proc = decision.get("make_now_process")
    estimates = scoped_estimates(cost_result_json)
    # Choose the lot before filtering. An excluded price cannot promote the
    # first cheaper price at a different order size.
    if at_opening_qty:
        q = opening_qty(cost_result_json.get("quantities") or [e.get("quantity") for e in estimates], declared)
    else:
        q = next((e.get("quantity") for e in estimates if proc and e.get("process") == proc), None)
    if q is None:
        return None
    recs = decision.get("recommendation") or {}
    rec = _lookup_by_qty(recs, q)
    if rec is None and (q in recs or str(q) in recs):
        return None
    if not rec or (not at_opening_qty and rec.get("process") != proc):
        rec = {}
    process = rec.get("process") or proc
    material = rec.get("material") or decision.get("make_now_material")
    matches = [e for e in estimates if process and e.get("process") == process and e.get("quantity") == q
               and (not material or not e.get("material") or e["material"] == material)]
    if not matches:
        return None
    # The process estimate uses the owned machine's rate. When the job shop
    # wins, the recommendation carries its price but no internal cost lines.
    if rec.get("same_process_outside") is True:
        amount = rec.get("unit_cost_usd")
        if not _matches_shop_price(decision, q, rec):
            return None
        return {"process": process, "material": material, "quantity": q, "unit_cost_usd": amount,
                "dfm_ready": rec.get("dfm_ready", True), "same_process_outside": True}
    est = next((e for e in matches if material and e.get("material") == material), matches[0])
    return est if eligible(est) else None


def _process_score(analysis_result_json: dict, process: str) -> Optional[dict]:
    for ps in analysis_result_json.get("process_scores") or []:
        if ps.get("process") == process:
            return ps
    return None


# ---------------------------------------------------------------------------
# Pure derivation — the row
# ---------------------------------------------------------------------------


@dataclass
class SourceRef:
    """A hydrated source artifact (analysis or cost decision) for one part.

    DB-free by construction so ``derive_row`` unit-tests with plain values.
    From the catalog folds, ``result_json`` holds the record's slim inputs
    (``catalog_inputs``): the keys this module's derivation reads, shared
    between requests, so never mutate it. A new reader of another key adds it
    to ``catalog_inputs``.
    """

    id: str                      # the ulid (also the /api link key)
    filename: str
    file_type: str
    created_at: datetime
    result_json: dict


def derive_row(
    *,
    part_key: str,
    analysis: Optional[SourceRef],
    cost: Optional[SourceRef],
    declared_qty: Optional[int] = None,
) -> dict:
    """Derive one catalog row from a part's (optional) analysis + cost artifacts.

    Every cell binds to a real engine field; a missing field yields ``null``,
    never a fabricated figure. Requires at least one of ``analysis`` / ``cost``.
    """
    if analysis is None and cost is None:  # pragma: no cover - guarded by caller
        raise ValueError("derive_row needs at least one of analysis/cost")

    cost_json = cost.result_json if cost else {}
    an_json = analysis.result_json if analysis else {}
    decision = (display_decision(cost_json) or {}) if cost else {}

    lifecycle_state = _COSTED if cost is not None else _DRAFTED

    # --- recommended route -------------------------------------------------
    # Costed → the decision's make-now route (real). Drafted → the analysis's
    # DFM-recommended best_process (real, but not costed). Either is honestly
    # labeled by ``source`` so the UI never conflates a costed route with a raw
    # DFM suggestion.
    # Priced at the quantity the part opens at: its declared yearly quantity, else the default rule.
    est = make_now_estimate(cost_json, at_opening_qty=True, declared=declared_qty) if cost else None
    qty_basis = (opening_basis(cost_json.get("quantities") or [], declared_qty) if cost else None)
    recommended_route: Optional[dict] = None
    scoped_process = ""
    if cost is not None:
        proc = (est or {}).get("process")
        if not cost_json.get("estimates"):
            proc = decision.get("make_now_process")
        if proc:
            scoped_process = proc
            recommended_route = {
                "process": proc,
                "material": (
                    (est or {}).get("material")
                    or (decision.get("make_now_material") or None)
                ),
                "source": "costed",
            }
    if recommended_route is None and analysis is not None:
        best = (an_json.get("best_process") or "").strip()
        if best:
            scoped_process = scoped_process or best
            ps = _process_score(an_json, best) or {}
            recommended_route = {
                "process": best,
                "material": ps.get("recommended_material") or None,
                "source": "dfm",
            }
    # If costed but the recommended route is unknown, still scope findings to the
    # analysis best_process where available (so the count is never mis-scoped).
    if not scoped_process and analysis is not None:
        scoped_process = (an_json.get("best_process") or "").strip()

    # --- unit cost (withheld on a blocked route) ---------------------------
    unit_cost: Optional[dict] = None
    route_blocker_count = 0
    provenance_posture: Optional[dict] = None
    if est is not None:
        blocked = not est.get("dfm_ready", True)
        blockers = est.get("dfm_blockers") or []
        route_blocker_count = len(blockers)
        ci = est.get("confidence") or {}
        provenance_posture = posture(est.get("drivers"))
        unit_cost = {
            # Withhold the price on a DFM-blocked route — never a make-price for a
            # part that can't be made as-designed.
            "usd": None if blocked else est.get("unit_cost_usd"),
            "qty": est.get("quantity"),
            "currency": "USD",
            "withheld": blocked,
            "withheld_reason": blockers[0] if (blocked and blockers) else None,
            # Honesty: False for every assumption-based band today (no ground
            # truth yet); the catalog never presents an unvalidated cost as
            # measured.
            "validated": bool(ci.get("validated", False)),
            # Why this quantity: the declared yearly one, the next priced above it, or the default rule.
            "qty_basis": (qty_basis or {}).get("basis") if (qty_basis or {}).get("qty") == est.get("quantity") else None,
            "declared_qty": (qty_basis or {}).get("declared"),
        }
    elif cost is not None:
        # Costed but no matching make-now estimate (e.g. GEOMETRY_INVALID) — the
        # cost artifact exists yet carries no price. Posture is honestly absent.
        provenance_posture = None

    # --- findings (route-scoped, from the analysis's real Issue array) -----
    findings: Optional[dict] = None
    if analysis is not None:
        counts = scoped_findings(an_json, [scoped_process] if scoped_process else [])
        findings = {**counts, "scoped_process": scoped_process}

    # --- identity / links / recency ----------------------------------------
    primary = cost or analysis  # the "decision" is the headline artifact
    if primary is None:  # one of them is set: checked at the top
        raise ValueError("derive_row needs at least one of analysis/cost")
    updated = max(
        [r.created_at for r in (analysis, cost) if r is not None]
    )

    return {
        "part_key": part_key,
        "filename": primary.filename,
        "file_type": primary.file_type,
        "lifecycle_state": lifecycle_state,
        "recommended_route": recommended_route,
        "unit_cost": unit_cost,
        "findings": findings,
        "provenance_posture": provenance_posture,
        "route_blocker_count": route_blocker_count,
        "cost_decision": (
            {"id": cost.id, "url": f"/api/v1/cost-decisions/{cost.id}",
             # When it was priced and at which of the org's rate cards (stamped by
             # rate_card_basis.apply_rate_card): the list can say a price is out of date (ce-10).
             "created_at": cost.created_at.isoformat() if cost.created_at else None,
             "rate_card": ((cost_json.get("rate_card") or {}).get("version")
                           if isinstance(cost_json.get("rate_card"), dict) else None)}
            if cost is not None
            else None
        ),
        "analysis": (
            {"id": analysis.id, "url": f"/api/v1/analyses/{analysis.id}"}
            if analysis is not None
            else None
        ),
        "updated_at": updated.isoformat(),
    }


# ---------------------------------------------------------------------------
# Pure derivation — facets + filtering (real predicates over derived rows)
# ---------------------------------------------------------------------------


def row_has_findings(row: dict) -> Optional[bool]:
    """Tri-state: True (>0 route-scoped findings), False (known 0), None (no
    analysis → genuinely unknown, not zero)."""
    f = row.get("findings")
    if f is None:
        return None
    return f.get("total", 0) > 0


def matches_filters(
    row: dict,
    *,
    state: Optional[str],
    route: Optional[str],
    has_findings: Optional[bool],
) -> bool:
    """Whether a derived row passes the requested facet filters. Every predicate
    reads a real derived field; ``has_findings`` excludes unknown (null-findings)
    rows from BOTH True and False, since "no analysis" is not "zero findings"."""
    if state is not None and row.get("lifecycle_state") != state:
        return False
    if route is not None:
        rr = row.get("recommended_route") or {}
        if rr.get("process") != route:
            return False
    if has_findings is not None:
        hf = row_has_findings(row)
        if hf is None or hf != has_findings:
            return False
    return True


def compute_facets(rows: list[dict]) -> dict:
    """Available facet values with real counts over the given rows (unfiltered),
    so the UI can render filter chips that reflect what is actually in the org's
    catalog — every count derived, none invented."""
    by_state: dict[Optional[str], int] = {}  # a row's lifecycle_state, as its dict carries it
    by_route: dict[str, int] = {}
    with_findings = 0
    without_findings = 0
    findings_unknown = 0
    for r in rows:
        st = r.get("lifecycle_state")
        by_state[st] = by_state.get(st, 0) + 1
        rr = r.get("recommended_route") or {}
        proc = rr.get("process")
        if proc:
            by_route[proc] = by_route.get(proc, 0) + 1
        hf = row_has_findings(r)
        if hf is None:
            findings_unknown += 1
        elif hf:
            with_findings += 1
        else:
            without_findings += 1
    return {
        "state": by_state,
        "route": by_route,
        "findings": {
            "with_findings": with_findings,
            "without_findings": without_findings,
            "unknown": findings_unknown,
        },
    }


# ---------------------------------------------------------------------------
# DB query — org-scoped fetch + latest-per-part fold + hydrate
# ---------------------------------------------------------------------------


def _fold_latest_by_mesh(rows: Sequence[Any]) -> dict[str, Any]:
    """Keep the latest artifact per ``mesh_hash``. ``rows`` MUST already be
    ordered ulid-desc (newest first), so the first seen per mesh is the latest.
    ULIDs are monotonic + unique, so this is a stable "latest wins"."""
    latest: dict[str, Any] = {}
    for r in rows:
        if r.mesh_hash not in latest:
            latest[r.mesh_hash] = r
    return latest


async def _current_cost_rows(
    session: AsyncSession, org_id: str, *, part_key: Optional[str], limit: int
) -> list:
    """The org's newest cost decisions that can be a part's price, newest first,
    at most ``limit``: exactly the rows ``WHERE current_price_clause() ORDER BY
    ulid DESC LIMIT limit`` returns, without reading every record's
    ``result_json`` per request to apply that test. The rows are listed without
    it (ulid-desc pages), and whether each one is a what-if comes from
    ``catalog_inputs.current_flags``: the same SQL test, run once per record."""
    from src.services import catalog_inputs

    page = max(limit, 50)
    out: list = []
    before: Optional[str] = None
    while len(out) < limit:
        rows = (
            await session.execute(
                select(
                    CostDecision.id, CostDecision.ulid, CostDecision.mesh_hash,
                    CostDecision.filename, CostDecision.file_type, CostDecision.created_at,
                )
                .where(CostDecision.org_id == org_id)
                .where(CostDecision.mesh_hash == part_key if part_key is not None else true())
                .where(CostDecision.ulid < before if before is not None else true())
                .order_by(CostDecision.ulid.desc())
                .limit(page)
            )
        ).all()
        if not rows:
            break
        current = await catalog_inputs.current_flags(session, [(r.id, r.ulid) for r in rows])
        out.extend(r for r in rows if current.get((r.id, r.ulid)))
        if len(rows) < page:
            break
        before = rows[-1].ulid
    return out[:limit]


async def _fold_org_parts(
    session: AsyncSession, org_id: str, *, part_key: Optional[str] = None
) -> tuple[list[tuple[str, Optional[SourceRef], Optional[SourceRef]]], bool]:
    """The org-scoped fetch + latest-per-part fold shared by the catalog grid and
    the portfolio roll-up. Returns ``([(mesh, analysis_ref, cost_ref), ...],
    truncated)`` — one entry per distinct part (mesh_hash) in the org, each
    hydrated into DB-free ``SourceRef``s. A single bounded, ulid-desc scan per
    source table (cap+1 so truncation is honest without a second COUNT). An
    exact part key instead selects only its newest artifact from each table.

    The scans list rows without ``result_json`` and the fold keeps the newest per
    part; only the kept rows' result inputs are then read, slimmed to what the
    derivation uses (``catalog_inputs``: once per record per process, then from
    memory). Page cost no longer grows with the size of every saved result, nor
    with re-checks of the same part (capacity report C6)."""
    from src.services import catalog_inputs

    # One bounded, ulid-desc query per source table (newest first). Fetch cap+1
    # so we can honestly report truncation without a second COUNT round-trip.
    limit = 1 if part_key is not None else CATALOG_SCAN_CAP + 1
    an_rows = (
        await session.execute(
            select(
                Analysis.id, Analysis.ulid, Analysis.mesh_hash,
                Analysis.filename, Analysis.file_type, Analysis.created_at,
            )
            .where(Analysis.org_id == org_id)
            .where(Analysis.mesh_hash == part_key if part_key is not None else true())
            .order_by(Analysis.ulid.desc())
            .limit(limit)
        )
    ).all()
    # A what-if re-cost never becomes the part's price on the parts list (ce-17).
    cost_rows = await _current_cost_rows(session, org_id, part_key=part_key, limit=limit)
    truncated = len(an_rows) > CATALOG_SCAN_CAP or len(cost_rows) > CATALOG_SCAN_CAP
    an_rows = an_rows[:CATALOG_SCAN_CAP]
    cost_rows = cost_rows[:CATALOG_SCAN_CAP]

    an_by_mesh = _fold_latest_by_mesh(an_rows)
    cost_by_mesh = _fold_latest_by_mesh(cost_rows)
    an_inputs = await catalog_inputs.analysis_inputs(
        session, [(a.id, a.ulid) for a in an_by_mesh.values()]
    )
    cost_inputs = await catalog_inputs.cost_inputs(
        session, [(c.id, c.ulid) for c in cost_by_mesh.values()]
    )

    parts: list[tuple[str, Optional[SourceRef], Optional[SourceRef]]] = []
    # Sorted, so parts that tie on every later sort key (records saved in one
    # transaction share created_at) keep one order in every process: a page
    # boundary falls in the same place whichever API instance answers.
    for mesh in sorted(set(an_by_mesh) | set(cost_by_mesh)):
        a = an_by_mesh.get(mesh)
        c = cost_by_mesh.get(mesh)
        # A record deleted between the two reads is treated as gone.
        if a is not None and (a.id, a.ulid) not in an_inputs:
            a = None
        if c is not None and (c.id, c.ulid) not in cost_inputs:
            c = None
        if a is None and c is None:
            continue
        analysis_ref = (
            SourceRef(
                id=a.ulid,
                filename=a.filename,
                file_type=a.file_type,
                created_at=a.created_at,
                result_json=an_inputs[(a.id, a.ulid)] or {},
            )
            if a is not None
            else None
        )
        cost_ref = (
            SourceRef(
                id=c.ulid,
                filename=c.filename,
                file_type=c.file_type,
                created_at=c.created_at,
                result_json=cost_inputs[(c.id, c.ulid)] or {},
            )
            if c is not None
            else None
        )
        parts.append((mesh, analysis_ref, cost_ref))
    return parts, truncated


async def build_catalog(
    session: AsyncSession, org_id: Optional[str], *, part_key: Optional[str] = None
) -> dict:
    """Build the full org-scoped catalog: one derived row per part.

    Returns ``{"rows": [...], "truncated": bool}`` — the caller applies facet
    filters + pagination on top. ``org_id`` None (a caller with no membership —
    e.g. a mocked session) yields an empty catalog, never a cross-org read.
    An exact part lookup reads only its latest analysis and cost, without the
    full-catalog scan cap or substituting another part when it is absent.
    """
    if not org_id:
        return {"rows": [], "truncated": False}

    parts, truncated = await _fold_org_parts(session, org_id, part_key=part_key)
    declared = {c.mesh_hash: getattr(c, "annual_volume", None) for c in await pcsvc.list_contexts(session, org_id)}
    rows = [
        derive_row(part_key=mesh, analysis=analysis_ref, cost=cost_ref, declared_qty=declared.get(mesh))
        for (mesh, analysis_ref, cost_ref) in parts
    ]

    # Most-recent activity first (the grid's default order). ``updated_at`` is a
    # real timestamp on every row.
    rows.sort(key=lambda r: r["updated_at"], reverse=True)
    return {"rows": rows, "truncated": truncated}


# ---------------------------------------------------------------------------
# Portfolio roll-up (W3) — savings ranking over the org's COSTED parts
# ---------------------------------------------------------------------------


def derive_savings(cost_result_json: dict) -> Optional[dict]:
    """The single, honest savings signal for a costed part — or None.

    SAVINGS HONESTY (the crux of W3): every number here is one the engine already
    computed and PERSISTED in ``result_json``. The signal is the engine's own
    ``if_redesigned`` alternative being cheaper than the recommended make-as-is at
    a quoted quantity — a per-unit delta of two persisted engine unit costs:

        ``decision.recommendation[q].unit_cost_usd``  (tier-1 make-as-is, the
            make-now baseline — coherence invariant pins it to make_now_process)
      − ``decision.if_redesigned[q].unit_cost_usd``   (tier-2 cheaper-if-redesigned)

    Mirrors the frontend ``lib/portfolio.ts::bestRedesignSaving`` field-for-field
    (make-now / redesigned unit + qty + pct + the engine's own caveat, verbatim):
    it scans every quoted qty, keeps only qtys where the redesign is genuinely
    cheaper, and picks the DEEPEST ``save_pct`` (ties → larger qty, where a
    redesign matters most to a portfolio owner). JSONB stringifies the int qty
    keys on round-trip, so the recommendation lookup is string-key tolerant. No
    cheaper redesign at any qty → None (never a fabricated saving).
    """
    priced = priced_result(cost_result_json)
    decision = priced.get("decision") or {}
    rec = decision.get("recommendation") or {}
    alt = decision.get("if_redesigned") or {}
    if not isinstance(rec, dict) or not isinstance(alt, dict):
        return None

    best: Optional[dict] = None
    for q_key, alt_at_q in alt.items():
        if not isinstance(alt_at_q, dict):
            continue
        rec_at_q = _lookup_by_qty(rec, q_key)
        if not isinstance(rec_at_q, dict):
            continue
        basis = _rate_at_quantity(priced, q_key, rec_at_q)
        redesigned_usd = alt_at_q.get("unit_cost_usd")
        if not basis or not positive_price(redesigned_usd):
            continue
        make_now_usd = basis["usd"]
        save_unit_usd = price_difference(make_now_usd, redesigned_usd)
        if save_unit_usd <= 0:
            continue  # redesign not cheaper — no saving to claim
        save_pct = round(save_unit_usd / make_now_usd, 4)
        qty = basis["qty"]
        candidate = {
            # basis: the exact engine field this delta was read from, so the
            # number is always traceable to persisted engine output.
            "basis": "decision.if_redesigned",
            "qty": qty,
            "make_now_unit_usd": make_now_usd,
            "redesigned_unit_usd": redesigned_usd,
            "save_unit_usd": save_unit_usd,
            "save_pct": save_pct,
            "redesigned_process": alt_at_q.get("process"),
            # the engine's OWN caveat (why the cheaper option is not the make-as-
            # is pick) — rendered verbatim, never softened.
            "caveat": alt_at_q.get("caveat") or None,
        }
        if (
            best is None
            or save_pct > best["save_pct"]
            or (save_pct == best["save_pct"] and _qty_num(qty) > _qty_num(best["qty"]))
        ):
            best = candidate
    return best


def _lookup_by_qty(rec: dict, q_key) -> Optional[dict]:
    """String-key tolerant lookup (JSONB turns int qty keys into strings), so a
    saved decision re-derives identically to a live one."""
    if q_key in rec:
        return rec.get(q_key)
    s = str(q_key)
    if s in rec:
        return rec.get(s)
    for k in rec:
        if str(k) == s:
            return rec.get(k)
    return None


def _qty_num(q) -> float:
    try:
        return float(q)
    except (TypeError, ValueError):
        return float("-inf")


def _empty_posture_agg() -> dict:
    return {
        "measured": 0, "shop": 0, "user": 0, "default": 0,
        "total": 0, "grounded": 0, "grounded_pct": 0.0,
    }


# The honest reason an annualized $/year is withheld: the user never declared an
# annual_volume, and we NEVER fabricate a demand quantity to invent one.
_NO_VOLUME_REASON = (
    "no declared annual_volume; annualized $/year withheld (never fabricated)"
)


def _ready_price(row: dict, quantity) -> bool:
    return (positive_price(row.get("unit_cost_usd"))
            and str(row.get("quantity", quantity)) == str(quantity)
            and row.get("dfm_ready") is not False and row.get("dfm_verdict") != "fail")


def _matches_shop_price(decision: dict, quantity, pick: dict) -> bool:
    """A shop running the buyer's process has its own price in options, outside the estimate grid."""
    if pick.get("in_house") is True or not _ready_price(pick, quantity):
        return False
    options = _lookup_by_qty(decision.get("options") or {}, quantity)
    if options is None:
        # Older or filtered records can retain only the independent recommendation.
        return True
    shop = options.get("outside") if isinstance(options, dict) else None
    return (
        isinstance(shop, dict)
        and options.get("pick") == "outside"
        and shop.get("same_process") is True
        and _ready_price(shop, quantity)
        and shop.get("process") == pick.get("process")
        and shop.get("material") == pick.get("material")
        and shop["unit_cost_usd"] == pick.get("unit_cost_usd")
    )


def _rate_at_quantity(priced: dict, quantity, pick: dict) -> Optional[dict]:
    """A missing historical estimate supplies no confidence. Conflicting estimates supply no price."""
    if not str(quantity).isdecimal() or int(quantity) <= 0 or not _ready_price(pick, quantity):
        return None
    process, material = pick.get("process"), pick.get("material")
    if pick.get("same_process_outside") is True:
        if not _matches_shop_price(priced["decision"], quantity, pick):
            return None
        estimate: dict = {}
    else:
        rows = [e for e in priced.get("estimates") or [] if isinstance(e, dict)
                and e.get("process") == process and str(e.get("quantity")) == str(quantity)]
        if material and rows:
            rows = [e for e in rows if e.get("material") == material] or [e for e in rows if not e.get("material")]
            if not rows:
                return None
        if len(rows) > 1:
            return None
        estimate = rows[0] if rows else {}
        if estimate and (
            not _ready_price(estimate, quantity) or estimate["unit_cost_usd"] != pick["unit_cost_usd"]
        ):
            return None
    confidence = estimate.get("confidence") or {}
    return {
        "usd": pick["unit_cost_usd"],
        "qty": int(quantity),
        "currency": "USD",
        "process": process.strip() if isinstance(process, str) else process,
        "material": material or estimate.get("material"),
        "validated": isinstance(confidence, dict) and confidence.get("validated") is True,
        "basis": "decision.recommendation",
    }


def recommendation_basis_at_quantity(
    cost_result_json: dict, quantity: Optional[int]
) -> Optional[dict]:
    """The engine's exact recommended unit cost at ``quantity``.

    Annual exposure must never reuse the catalog's quantity-one headline price.
    This selector accepts only an exact persisted recommendation point and carries
    its process, material, and confidence through as the traceable pricing basis.
    Missing/blocked points return ``None`` so callers withhold instead of
    interpolating or silently substituting another quantity.
    """
    if quantity is None:
        return None
    priced = priced_result(cost_result_json)
    decision = priced.get("decision") or {}
    at_qty = _lookup_by_qty(decision.get("recommendation") or {}, quantity)
    if not isinstance(at_qty, dict):
        return None
    process = at_qty.get("process")
    if not isinstance(process, str) or not process.strip():
        return None
    return _rate_at_quantity(priced, quantity, at_qty)


def savings_at_quantity(
    cost_result_json: dict, quantity: Optional[int]
) -> Optional[dict]:
    """Exact engine redesign saving at ``quantity``; never borrowed from another point."""
    basis = recommendation_basis_at_quantity(cost_result_json, quantity)
    if basis is None or quantity is None:
        return None
    decision = display_decision(cost_result_json) or {}
    alternative = _lookup_by_qty(decision.get("if_redesigned") or {}, quantity)
    if not isinstance(alternative, dict):
        return None
    redesigned = alternative.get("unit_cost_usd")
    if not positive_price(redesigned):
        return None
    save_unit = price_difference(basis["usd"], redesigned)
    if save_unit <= 0:
        return None
    return {
        "qty": int(quantity),
        "make_now_unit_usd": basis["usd"],
        "redesigned_unit_usd": redesigned,
        "save_unit_usd": save_unit,
        "redesigned_process": alternative.get("process"),
        "basis": "decision.if_redesigned",
    }


def annualization_at_quantity(
    cost_result_json: dict, annual_volume: Optional[int]
) -> dict:
    """Exact quantity-matched annualization, or an explicit withheld reason."""
    if annual_volume is None:
        return {
            "annualized_unit_cost": None,
            "annualized_cost_usd": None,
            "annualized_savings_usd": None,
            "annualized_reason": _NO_VOLUME_REASON,
        }
    basis = recommendation_basis_at_quantity(cost_result_json, annual_volume)
    if basis is None:
        recommendations = (display_decision(cost_result_json) or {}).get("recommendation") or {}
        available = sorted(int(q) for q, pick in recommendations.items() if pick and str(q).isdigit())
        available_text = ", ".join(str(q) for q in available) or "none"
        return {
            "annualized_unit_cost": None,
            "annualized_cost_usd": None,
            "annualized_savings_usd": None,
            "annualized_reason": (
                f"no engine-computed recommendation at annual_volume {annual_volume}; "
                f"available quantities: {available_text}. Re-verify this CAD after "
                "declaring the volume to compute that exact point"
            ),
        }
    saving = savings_at_quantity(cost_result_json, annual_volume)
    annual_cost = pcsvc.annualized_cost(basis["usd"], annual_volume)
    redesign_cost = pcsvc.annualized_cost((saving or {}).get("redesigned_unit_usd"), annual_volume)
    # Savings must reconcile with the two independently rounded orders.
    return {
        "annualized_unit_cost": basis,
        "annualized_cost_usd": annual_cost,
        "annualized_savings_usd": (
            price_difference(annual_cost, redesign_cost)
            if annual_cost is not None and redesign_cost is not None else None
        ),
        "annualized_reason": None,
    }


def _group_by_program(rows: list[dict]) -> list[dict]:
    """Per-program roll-up over enriched portfolio rows (pure).

    Groups the costed rows that carry a declared ``program`` and sums their
    annualized figures. A row's ``$/year`` contributes ONLY when it is a real
    number (flat declared or BOM-derived demand); rows without one are counted
    (``parts``) but never fabricate a total. Returns [] when no row has a
    program. Sorted by program name for a stable, deterministic response.
    """
    groups: dict[str, dict] = {}
    for r in rows:
        ctx = r.get("context") or {}
        program = ctx.get("program")
        if not program:
            continue
        g = groups.setdefault(
            program,
            {
                "program": program,
                "parts": 0,
                "annualized_cost_usd": None,
                "annualized_savings_usd": None,
                "declared_volume_parts": 0,
                "exposed_parts": 0,
            },
        )
        g["parts"] += 1
        if r.get("resolved_annual_volume", ctx.get("annual_volume")) is not None:
            g["declared_volume_parts"] += 1
        if r.get("annualized_cost_usd") is not None:
            g["exposed_parts"] += 1
        for key in ("annualized_cost_usd", "annualized_savings_usd"):
            val = r.get(key)
            if val is not None:
                g[key] = round((g[key] or 0.0) + val, 2)
    return [groups[p] for p in sorted(groups)]


def _context_block(ctx_row: Any) -> Optional[dict]:
    """The USER-DECLARED context block for a portfolio row, or None when the part
    has no declared context. Every field is a user assertion (``provenance:
    'user'``), never inferred from the mesh."""
    if ctx_row is None:
        return None
    return {
        "program": getattr(ctx_row, "program", None),
        "parent_assembly": getattr(ctx_row, "parent_assembly", None),
        "units_per_parent": getattr(ctx_row, "units_per_parent", None),
        "annual_volume": getattr(ctx_row, "annual_volume", None),
        "service_environment": getattr(ctx_row, "service_environment", None),
        "provenance": "user",
    }


async def build_portfolio(session: AsyncSession, org_id: Optional[str]) -> dict:
    """The org-scoped portfolio roll-up: costed parts ranked by redesign savings.

    A SECOND derivation pass over the same org fold the catalog uses (no new
    tables, no SQL GROUP BY). Each costed part becomes a row carrying its make-now
    route, withheld-aware unit cost, quantities, validated flag, provenance
    posture, crossover, and the honest savings signal (or ``savings: null`` +
    reason). Rows rank by ``save_pct`` descending (ties → larger qty), matching
    the frontend savings queue. Parts with NO cost decision are excluded from the
    ranking and counted in ``excluded_no_cost_count`` — you can't rank a savings
    on a part that was never costed.

    ``org_id`` None → an empty roll-up, never a cross-org read. ``truncated`` is
    carried through: when true the roll-up is over a CAPPED scan (older parts
    omitted), and the response says so.
    """
    if not org_id:
        return {
            "summary": {
                "parts": 0, "costed": 0, "drafted": 0,
                "excluded_no_cost_count": 0, "truncated": False,
                "posture": _empty_posture_agg(),
            },
            "rows": [],
        }

    parts, truncated = await _fold_org_parts(session, org_id)

    # W3.5 rung-1: join each part to its optional USER-DECLARED context. This is
    # PURELY ADDITIVE — when the org has declared NO contexts, ``ctx_by_mesh`` is
    # empty, ``has_any_context`` is False, and every roll-up field below is left
    # exactly as it was before this table existed (byte-identical output). No
    # part is ever enriched with an inferred/fabricated context.
    contexts = await pcsvc.list_contexts(session, org_id)
    ctx_by_mesh = {c.mesh_hash: c for c in contexts}
    has_any_context = bool(ctx_by_mesh)

    # Slice 3: the org's persisted BOM/assembly trees, loaded ONCE. This too is
    # PURELY ADDITIVE — an org with NO edges leaves ``has_any_bom`` False and the
    # annual-volume input below is exactly the flat declared value. When a tree
    # DOES exist, a part whose context names
    # it (bom_assembly_key + bom_child_ref + bom_roots_per_year) gets its annual
    # volume ROLLED UP from the real hierarchy, labelled ``annual_volume_basis``.
    from src.services import bom_service as bomsvc

    org_trees = await bomsvc.load_org_trees(session, org_id) if has_any_context else {}
    has_any_bom = bool(org_trees)

    rows: list[dict] = []
    drafted_count = 0
    agg = _empty_posture_agg()

    for mesh, analysis_ref, cost_ref in parts:
        if cost_ref is None:
            # Drafted-only (analysis, no cost) — can't derive savings; excluded.
            drafted_count += 1
            continue

        base = derive_row(part_key=mesh, analysis=analysis_ref, cost=cost_ref)
        cost_json = cost_ref.result_json or {}
        decision = display_decision(cost_json) or {}
        unit_cost = base.get("unit_cost")
        pp = base.get("provenance_posture")

        # Posture aggregate across costed parts (driver provenance mix).
        if pp:
            for k in ("measured", "shop", "user", "default"):
                agg[k] += pp.get(k, 0)

        savings = derive_savings(cost_json)
        row = {
            "part_key": mesh,
            "filename": base["filename"],
            "lifecycle_state": base["lifecycle_state"],
            "make_now_process": (base.get("recommended_route") or {}).get("process"),
            # withheld-aware unit cost dict (same rule as catalog rows).
            "unit_cost": unit_cost,
            "quantities": cost_json.get("quantities") or [],
            # copied from the engine's confidence band — NEVER computed here.
            "validated": (unit_cost or {}).get("validated") if unit_cost else None,
            "posture": pp,
            # the engine's authoritative make-vs-buy crossover (or null).
            "crossover_qty": decision.get("crossover_qty"),
            "cost_decision": base.get("cost_decision"),
            "savings": savings,
        }
        if savings is None:
            row["reason"] = "no engine-computed cheaper alternative among comparable finished parts"

        # Additive declared-context enrichment (only when the org has declared
        # at least one context — otherwise the row is byte-identical to today).
        if has_any_context:
            ctx_row = ctx_by_mesh.get(mesh)
            row["context"] = _context_block(ctx_row)
            # Slice 3: WHICH volume feeds the annualization. When the org has a BOM
            # tree AND this part's context names it, prefer the rolled-up multiplier
            # x root assemblies/year (basis 'bom_rollup'); else the flat declared
            # annual_volume ('declared'); else none ('default'). NEVER a fabricated
            # rollup. When the org has NO tree at all, this branch is skipped and the
            # value is the flat declared volume.
            if has_any_bom:
                _ak = getattr(ctx_row, "bom_assembly_key", None) if ctx_row else None
                _cr = getattr(ctx_row, "bom_child_ref", None) if ctx_row else None
                _rpy = getattr(ctx_row, "bom_roots_per_year", None) if ctx_row else None
                _mult = (
                    bomsvc.rolled_up_multiplier(org_trees[_ak], _cr)
                    if _ak and _cr and _ak in org_trees
                    else None
                )
                _resolved = bomsvc.resolve_annual_volume(
                    getattr(ctx_row, "annual_volume", None) if ctx_row else None,
                    _mult,
                    _rpy,
                )
                annual_volume = _resolved["annual_volume"]
                row["annual_volume_basis"] = _resolved["annual_volume_basis"]
            else:
                annual_volume = (
                    getattr(ctx_row, "annual_volume", None) if ctx_row else None
                )
                row["annual_volume_basis"] = "declared" if annual_volume is not None else "default"
            # Demand exists independently of an exact-quantity price. Keep the
            # original flat declaration in context as the editable fallback.
            row["resolved_annual_volume"] = annual_volume
            # $/year uses the engine recommendation at the EXACT resolved annual
            # volume. Never reuse qty-one, interpolate, or silently substitute a
            # different quote point. A missing point is explicitly withheld; the
            # next verification automatically includes the declared volume.
            annualized = annualization_at_quantity(cost_json, annual_volume)
            row["annualized_unit_cost"] = annualized["annualized_unit_cost"]
            row["annualized_cost_usd"] = annualized["annualized_cost_usd"]
            row["annualized_savings_usd"] = annualized["annualized_savings_usd"]
            if annualized["annualized_reason"]:
                row["annualized_reason"] = annualized["annualized_reason"]

        rows.append(row)

    # Rank by savings descending: parts WITH a signal first (deepest save_pct;
    # ties → larger qty), null-savings parts last (stable among themselves).
    rows.sort(
        key=lambda r: (
            1 if r["savings"] else 0,
            (r["savings"] or {}).get("save_pct", 0.0),
            _qty_num((r["savings"] or {}).get("qty", 0)),
        ),
        reverse=True,
    )

    grounded = agg["measured"] + agg["shop"] + agg["user"]
    total = grounded + agg["default"]
    agg["total"] = total
    agg["grounded"] = grounded
    agg["grounded_pct"] = round(grounded / total, 4) if total > 0 else 0.0

    summary = {
        "parts": len(rows) + drafted_count,
        "costed": len(rows),
        "drafted": drafted_count,
        # parts excluded from the ranking because they have no cost decision.
        "excluded_no_cost_count": drafted_count,
        "truncated": truncated,
        "posture": agg,
    }

    # Per-program roll-up — ADDITIVE, and only when at least one costed part
    # carries a declared ``program``. Sums are honest: a part's $/year only
    # contributes when declared or BOM-derived demand has an exact price (else omitted,
    # never fabricated). Absent any declared program, ``summary`` is byte-identical.
    if has_any_context:
        programs = _group_by_program(rows)
        if programs:
            summary["programs"] = programs

    return {"summary": summary, "rows": rows}


async def portfolio_delta(
    session: AsyncSession, org_id: Optional[str], mesh_hash: str
) -> dict:
    """The minimal portfolio slice a client needs to PATCH its in-memory
    portfolio after a single part-context write, instead of refetching the whole
    (rate-limited) ``GET /portfolio`` on every mutation (Wave-B W6-1).

    Deliberately computed via the SAME ``build_portfolio`` path the read endpoint
    uses, then narrowed — so the returned figures are byte-identical to what a full
    refetch would show (the honesty invariant: the displayed rollup NEVER drifts
    from the engine's). Returns:

    * ``row`` — the recomputed portfolio row for ``mesh_hash`` (its context +
      annualized ``$/year``), or ``None`` when the part is not a costed portfolio
      row (e.g. drafted-only, or never costed).
    * ``programs`` — the full recomputed per-program rollup (``summary.programs``,
      or ``[]`` when no declared program remains). The client replaces its rollup
      with this verbatim, so a program that emptied out disappears exactly as a
      refetch would show.
    """
    built = await build_portfolio(session, org_id)
    row = next(
        (r for r in built["rows"] if r.get("part_key") == mesh_hash), None
    )
    programs = built["summary"].get("programs", [])
    return {"row": row, "programs": programs}


# ---------------------------------------------------------------------------
# Makeability triage roll-up (W1 value-prop 1) — "can we make it, and how?" at
# portfolio scale. A THIRD pure aggregation over the SAME catalog rows: it turns
# a pile of legacy parts into an actionable summary — of N parts, how many are
# routable to each process, and how many are makeable / need review / unknown.
# No shop, no cost validation: this is the DFM-makeability lens only.
# ---------------------------------------------------------------------------


# Human labels for every real engine process id come from one table shared with the
# v4 screens (src/analysis/process_names.py, mirroring process-names.ts): plain words
# first, then the acronym engineers search for ("Filament printing (FDM/FFF)",
# "3-axis milling"). Buckets key off the engine's own category; the label is a
# display string only, and an unrecognized id falls back to a titleized form.

# The three makeability postures. Every part lands in EXACTLY one (see
# ``triage_bucket``); they are mutually exclusive and sum to ``total``.
TRIAGE_BUCKETS = ("makeable", "needs_review", "unknown")


def process_label(process_id: Optional[str]) -> str:
    """Human label for an engine process id (display only, never a category)."""
    if not process_id:
        return "Unrouted"
    if process_id in PROCESS_NAME:
        return shared_process_label(process_id)
    return process_id.replace("_", " ").title()


def triage_bucket(row: dict) -> str:
    """Classify one derived catalog row into a makeability posture.

    Mutually exclusive, evaluated in order — every row lands in exactly one, and
    every branch keys off a REAL engine-derived field on the row:

    * ``needs_review`` — the part IS routed to a process, but the engine flagged a
      blocking/critical DFM problem on that route: either a cost-side DFM blocker
      (``route_blocker_count > 0``, the same signal that withholds the price) or a
      route-scoped critical DFM finding (``findings.critical > 0``). A concrete,
      engine-computed reason it can't be made as-designed.
    * ``makeable`` — routed AND a DFM analysis actually ran on the route
      (``findings`` present) AND that analysis has zero critical findings. We only
      call a part makeable once the DFM engine has CONFIRMED the route is clean —
      never on a cost decision alone.
    * ``unknown`` — everything else: no recommended route at all, OR routed but
      never DFM-analyzed (a cost decision does not embed the DFM Issue array). We
      do not KNOW it's makeable, so we never assume it. Honest by construction.
    """
    route = (row.get("recommended_route") or {}).get("process")
    findings = row.get("findings")
    if route:
        if (row.get("route_blocker_count") or 0) > 0:
            return "needs_review"
        if findings and (findings.get("critical") or 0) > 0:
            return "needs_review"
        # Makeable only when a DFM analysis actually ran and found nothing
        # blocking — a route without an analysis is unknown, never makeable.
        if findings is not None:
            return "makeable"
    return "unknown"


def _empty_triage_summary() -> dict:
    return {
        "total": 0,
        "analyzed": 0,
        "makeable": 0,
        "needs_review": 0,
        "unknown": 0,
        "truncated": False,
    }


def triage_rollup(
    rows: list[dict],
    *,
    truncated: bool = False,
    programs: Optional[dict[str, str]] = None,
) -> dict:
    """Pure makeability roll-up over derived catalog rows (no DB, no I/O).

    Aggregates the exact rows ``build_catalog`` produced — it never re-derives or
    re-queries. Returns:

    * ``summary`` — ``total`` parts; ``analyzed`` (= makeable + needs_review, the
      parts carrying a real DFM makeability signal); the three posture counts; and
      ``truncated`` passed straight through (true ⇒ the scan was capped and older
      parts were NOT counted — stated, never implied away).
    * ``by_process`` — for each process any part is routed to, the count of parts
      on that route with the engine process id + a human label. Sorted by count
      desc then id, so it's deterministic. Only routed parts appear (an unrouted
      ``unknown`` part contributes to no process).
    * ``programs`` (optional) — the same posture counts grouped by USER-DECLARED
      ``program``, present ONLY when at least one part carries one. Additive; the
      response is byte-identical without it.

    Honesty: every count is a tally of a real engine-derived field. A part with no
    analysis is ``unknown`` (never assumed makeable); a % is only ever count/total,
    computed by the caller if at all — none is fabricated here.
    """
    summary = _empty_triage_summary()
    summary["truncated"] = bool(truncated)
    by_process: dict[str, int] = {}
    prog_groups: dict[str, dict] = {}

    for r in rows:
        summary["total"] += 1
        bucket = triage_bucket(r)
        summary[bucket] += 1

        proc = (r.get("recommended_route") or {}).get("process")
        if proc:
            by_process[proc] = by_process.get(proc, 0) + 1

        if programs:
            part_key = r.get("part_key")
            program = programs.get(part_key) if part_key is not None else None
            if program:
                g = prog_groups.setdefault(
                    program,
                    {"program": program, "total": 0,
                     "makeable": 0, "needs_review": 0, "unknown": 0},
                )
                g["total"] += 1
                g[bucket] += 1

    summary["analyzed"] = summary["makeable"] + summary["needs_review"]

    by_process_list = [
        {"process": p, "label": process_label(p), "count": c}
        for p, c in by_process.items()
    ]
    by_process_list.sort(key=lambda x: (-x["count"], x["process"]))

    out: dict = {"summary": summary, "by_process": by_process_list}
    if prog_groups:
        out["programs"] = [prog_groups[p] for p in sorted(prog_groups)]
    return out


async def build_triage(session: AsyncSession, org_id: Optional[str]) -> dict:
    """The org-scoped makeability triage roll-up.

    Reuses ``build_catalog``'s derived rows verbatim (no new tables, no raw
    re-query) and folds them into a portfolio-scale "can we make it, and how?"
    summary. ``org_id`` None → a zeroed summary (never a cross-org read), matching
    the empty-org contract of the catalog/portfolio surfaces.

    Program grouping is additive: when the org has declared at least one part
    ``program``, the roll-up carries a per-program posture breakdown; otherwise the
    response is byte-identical without it. Truncation is carried through honestly.
    """
    if not org_id:
        return {"summary": _empty_triage_summary(), "by_process": []}

    built = await build_catalog(session, org_id)
    rows = built["rows"]

    # Optional declared-program grouping — same source the portfolio join uses.
    contexts = await pcsvc.list_contexts(session, org_id)
    prog_by_mesh = {
        c.mesh_hash: c.program
        for c in contexts
        if getattr(c, "program", None)
    }

    return triage_rollup(
        rows,
        truncated=built["truncated"],
        programs=prog_by_mesh or None,
    )


# ===========================================================================
# SCALE PATH (Aramco GAP 2) — summary-backed reads over ``part_summaries``.
#
# These ADD alongside build_triage / build_catalog (which stay UNTOUCHED as the
# byte-identity oracle). They compute the whole-inventory triage COUNT with a SQL
# GROUP BY (O(buckets), scales to millions) and paginate the grid by keyset —
# never scanning + folding raw rows in Python, never capped. Proven byte-identical
# to the legacy output on identical data: the summary rows carry the exact
# ``derive_row`` dict + the exact ``triage_bucket`` classification.
# ===========================================================================


async def build_triage_scaled(session: AsyncSession, org_id: Optional[str]) -> dict:
    """Whole-inventory makeability triage — the SCALE version of ``build_triage``.

    SAME OUTPUT SHAPE as ``build_triage`` (``summary`` + ``by_process`` + optional
    ``programs``), but computed by SQL aggregation over ``part_summaries`` instead
    of folding the 2000 newest raw rows in Python:

    * ``summary`` — ``GROUP BY triage_bucket`` gives the three posture counts; the
      derived ``total`` and ``analyzed`` (= makeable + needs_review) follow. This
      counts the ENTIRE inventory, so ``truncated`` is ALWAYS False — there is no
      cap to exceed.
    * ``by_process`` — ``GROUP BY route_process`` (routed parts only) → the per-
      process counts, labeled + sorted by (count desc, id) exactly as the legacy
      rollup.
    * ``programs`` (optional) — a bounded JOIN to ``part_contexts`` grouped by the
      USER-DECLARED program × bucket; present ONLY when a part carries a program,
      byte-identical without it (programs are few, so the join is cheap).

    Byte-identical to ``build_triage`` for any org whose parts fit under the legacy
    cap (the byte-identity test asserts this). ``org_id`` None → the same zeroed
    ``_empty_triage_summary()`` + ``[]`` contract.
    """
    if not org_id:
        return {"summary": _empty_triage_summary(), "by_process": []}

    # --- posture counts (GROUP BY triage_bucket) ---------------------------
    bucket_rows = (
        await session.execute(
            select(PartSummary.triage_bucket, func.count())
            .where(PartSummary.org_id == org_id)
            .group_by(PartSummary.triage_bucket)
        )
    ).all()
    summary = _empty_triage_summary()
    for bucket, cnt in bucket_rows:
        summary["total"] += cnt
        if bucket in TRIAGE_BUCKETS:
            summary[bucket] += cnt
    summary["analyzed"] = summary["makeable"] + summary["needs_review"]
    # Whole inventory is counted — never truncated (no cap on a SQL COUNT).
    summary["truncated"] = False

    # --- by_process (GROUP BY route_process, routed parts only) ------------
    proc_rows = (
        await session.execute(
            select(PartSummary.route_process, func.count())
            .where(
                PartSummary.org_id == org_id,
                PartSummary.route_process.isnot(None),
            )
            .group_by(PartSummary.route_process)
        )
    ).all()
    by_process_list = [
        {"process": p, "label": process_label(p), "count": c}
        for p, c in proc_rows
    ]
    by_process_list.sort(key=lambda x: (-x["count"], x["process"]))

    # --- programs (bounded JOIN to declared contexts) ----------------------
    prog_rows = (
        await session.execute(
            select(PartContext.program, PartSummary.triage_bucket, func.count())
            .select_from(PartSummary)
            .join(
                PartContext,
                and_(
                    PartContext.org_id == PartSummary.org_id,
                    PartContext.mesh_hash == PartSummary.mesh_hash,
                ),
            )
            .where(
                PartSummary.org_id == org_id,
                PartContext.program.isnot(None),
            )
            .group_by(PartContext.program, PartSummary.triage_bucket)
        )
    ).all()
    prog_groups: dict[str, dict] = {}
    for program, bucket, cnt in prog_rows:
        g = prog_groups.setdefault(
            program,
            {"program": program, "total": 0,
             "makeable": 0, "needs_review": 0, "unknown": 0},
        )
        g["total"] += cnt
        if bucket in TRIAGE_BUCKETS:
            g[bucket] += cnt

    out: dict = {"summary": summary, "by_process": by_process_list}
    if prog_groups:
        out["programs"] = [prog_groups[p] for p in sorted(prog_groups)]
    return out


# ---------------------------------------------------------------------------
# Keyset-paginated catalog grid (scale) — one page of derived rows at a time
# ---------------------------------------------------------------------------

# Opaque cursor cap — bound a single page so a caller cannot force an unbounded
# hydrate; mirrors the spirit of CATALOG_SCAN_CAP for the scale path.
CATALOG_PAGE_MAX = 500


def _encode_page_cursor(updated_at_iso: str, mesh_hash: str) -> str:
    """Opaque forward cursor = base64("updated_at_iso|mesh_hash"). Encodes the
    LAST row of the page on the ``(updated_at DESC, mesh_hash DESC)`` sort key."""
    raw = f"{updated_at_iso}|{mesh_hash}".encode()
    return base64.urlsafe_b64encode(raw).decode()


class InvalidCursorError(ValueError):
    """A client-supplied keyset cursor that cannot be decoded/parsed. Raised by
    ``_decode_page_cursor`` so the route boundary can answer 400 (never let a
    malformed cursor become an unhandled 500)."""


def _decode_page_cursor(cursor: str) -> tuple[datetime, str]:
    """Decode a cursor into ``(updated_at datetime, mesh_hash)``. The datetime is
    parsed from the exact ISO string the row's ``row_json['updated_at']`` carried,
    so it compares equal to the stored ``updated_at`` timestamptz column.

    A malformed cursor (bad base64, missing ``|`` separator, or a non-ISO
    timestamp) raises :class:`InvalidCursorError` rather than a raw
    ``binascii.Error`` / ``ValueError`` — the client sent the cursor, so this is a
    400, not a 500."""
    try:
        raw = base64.urlsafe_b64decode(cursor.encode()).decode()
        ts_str, mesh = raw.split("|", 1)
        return datetime.fromisoformat(ts_str), mesh
    except (ValueError, TypeError, UnicodeDecodeError) as exc:
        # binascii.Error (bad base64) subclasses ValueError; unpack failure on a
        # missing '|' and a non-ISO fromisoformat also raise ValueError.
        raise InvalidCursorError("invalid cursor") from exc


async def build_catalog_page(
    session: AsyncSession,
    org_id: Optional[str],
    *,
    cursor: Optional[str] = None,
    limit: int = 100,
) -> dict:
    """One keyset-paginated page of the org catalog grid (the SCALE version of
    ``build_catalog``'s row list).

    Orders by ``(updated_at DESC, mesh_hash DESC)`` — the same most-recent-first
    order the legacy grid sorts on, with ``mesh_hash`` as a deterministic
    tie-break so pages never overlap or skip. Hydrates ONLY the current page's
    ``row_json`` (each is the exact ``derive_row`` dict). Returns
    ``{"rows": [...], "next_cursor": str | None}``; ``next_cursor`` is None only on
    the final page. ``cursor`` opaquely encodes the previous page's last row;
    ``limit`` is bounded at ``CATALOG_PAGE_MAX``. ``org_id`` None → an empty page.
    """
    if not org_id:
        return {"rows": [], "next_cursor": None}

    limit = max(1, min(int(limit), CATALOG_PAGE_MAX))

    q = select(
        PartSummary.updated_at, PartSummary.mesh_hash, PartSummary.row_json
    ).where(PartSummary.org_id == org_id)
    if cursor:
        cur_ts, cur_mesh = _decode_page_cursor(cursor)
        q = q.where(
            tuple_(PartSummary.updated_at, PartSummary.mesh_hash)
            < tuple_(literal(cur_ts), literal(cur_mesh))
        )
    # Fetch limit+1 so we know whether a further page exists without a COUNT.
    q = q.order_by(
        PartSummary.updated_at.desc(), PartSummary.mesh_hash.desc()
    ).limit(limit + 1)

    fetched = (await session.execute(q)).all()
    has_more = len(fetched) > limit
    page = fetched[:limit]
    rows = [r.row_json for r in page]

    next_cursor: Optional[str] = None
    if has_more and page:
        last = page[-1]
        next_cursor = _encode_page_cursor(last.row_json["updated_at"], last.mesh_hash)
    return {"rows": rows, "next_cursor": next_cursor}


# ===========================================================================
# PHASE D — machine-inventory makeability at triage scale (spec §10 Phase D)
#
# A SECOND scaled lens over ``part_summaries``, alongside the DFM triage above:
#   D3 — the in-house makeability BUCKET breakdown over the projection (SQL
#        GROUP BY, org-scoped, keyset drill-down per bucket).
#   D4 — the CAPABILITY-INVESTMENT ranking: "which ONE machine acquisition
#        unlocks the most parts", computed ONLY from stored real gap data.
#
# HONESTY: buckets/verdicts are projections of the Phase-C verification block the
# cost path already computed (never re-invented); staleness (inventory changed
# since a verdict was computed) is carried as a visible flag + count, never
# silently served as fresh; no dollar figure is fabricated for an acquisition.
# ===========================================================================


def _is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


# The six D3 makeability buckets — mutually exclusive, every part lands in one.
MAKEABILITY_BUCKETS = (
    "makeable_in_house",   # an owned machine fits (incl. an in-house secondary op)
    "makeable_outside",    # a valid route exists but the org owns none of the family
    "needs_capability",    # owns the family but no machine fits → a concrete gap
    "not_makeable",        # no valid route / env-excluded or DFM-blocked on every route
    "unknown",             # no verdict (no inventory declared, or not costed)
    "geometry_invalid",    # the geometry itself is invalid (can't be made by any)
)


def makeability_bucket(verdict: Optional[str], status: Optional[str] = None) -> str:
    """Map a §0 lattice verdict (+ the cost report ``status``) to a D3 bucket.

    TOTAL over the lattice — every verdict value (and ``None``) maps to exactly one
    bucket, so the scaled rollup can GROUP BY the stored bucket. ``status ==
    'GEOMETRY_INVALID'`` (the engine's own authoritative geometry signal) wins over
    the verdict: a part with invalid geometry is not makeable by anything. A
    ``None`` verdict (part costed with no declared inventory/env, or not costed) is
    honestly ``unknown`` — never fabricated makeable.
    """
    if status == "GEOMETRY_INVALID":
        return "geometry_invalid"
    if verdict in ("makeable_in_house", "makeable_with_secondary_op"):
        return "makeable_in_house"
    if verdict == "makeable_outsource_only":
        return "makeable_outside"
    if verdict == "makeable_not_on_owned":
        return "needs_capability"
    if verdict in ("environment_excluded", "not_makeable"):
        return "not_makeable"
    return "unknown"


# The provenance line every capability-investment entry carries.
_ACQ_BASIS = (
    "grouped from stored per-part makeability gaps (the §0 verdict + its binding "
    "FitFailure), derived at projection time from the Phase-C verification block; "
    "parts_unlocked is the legacy field for the count of parts to review, grouped "
    "by one recorded binding constraint. Verify a proposed machine against each "
    "part before treating that constraint as closed. No acquisition dollar cost is shown (none is available "
    "from engine data — never fabricated)."
)


def _acq_spec(gate: Optional[str], need_min, need_max, labels) -> dict:
    """The human acquisition spec for one (process, gate) group, aggregated from
    the group's REAL stored needs. Envelope bounds require a full XYZ setup;
    other numeric gates take the MAX need (the machine
    must clear the largest blocked part), tolerance takes the MIN IT grade
    (tighter), material unions the required material set. No fabricated figure."""
    labels = sorted({str(x) for x in (labels or []) if x})
    if gate is None:
        return {"requirement": "process capability not currently owned"}
    if gate == "envelope":
        return {
            "gate": "envelope",
            "work_envelope_mm_min": None,
            "summary": "an XYZ work envelope, verified against each part and its planned setup",
            "recorded_bounds": labels,
        }
    if gate == "mass":
        return {
            "gate": "mass",
            "max_workpiece_kg_min": need_max,
            "summary": (
                f"handles ≥{need_max:g} kg workpieces"
                if _is_num(need_max) else "a higher workpiece-mass limit"
            ),
        }
    if gate == "tolerance":
        return {
            "gate": "tolerance",
            "achievable_it_grade_max": need_min,
            "summary": (
                f"holds ≤ IT{int(need_min)}"
                if _is_num(need_min) else "a tighter tolerance grade"
            ),
        }
    if gate == "axes":
        return {
            "gate": "axes",
            "axes_min": int(need_max) if _is_num(need_max) else None,
            "summary": (
                f"≥{int(need_max)}-axis"
                if _is_num(need_max) else "more axes"
            ),
        }
    if gate == "material":
        return {
            "gate": "material",
            "qualify_materials": labels,
            "summary": (
                "qualified for " + ", ".join(labels)
                if labels else "material qualification"
            ),
        }
    # thickness / force / min_feature / secondary_op — generic numeric or label.
    spec: dict = {"gate": gate}
    if _is_num(need_max):
        spec["need_max"] = need_max
        spec["summary"] = f"meets {gate} ≥ {need_max:g}"
    elif labels:
        spec["labels"] = labels
        spec["summary"] = f"{gate}: " + ", ".join(labels)
    else:
        spec["summary"] = f"closes the {gate} gap"
    return spec


def rank_acquisitions(groups: list[dict]) -> list[dict]:
    """Rank capability acquisitions by parts unlocked (PURE — no DB, no I/O).

    ``groups`` is one entry per (unlock_process, unlock_gate) with the aggregated
    ``count`` (parts unlocked), ``need_min`` / ``need_max`` / ``labels`` (the
    acquisition spec inputs), and ``stale_count`` / ``any_stale``. Sorted by
    parts_unlocked DESC, ties broken deterministically by (process, gate) so the
    ranking is stable. Empty input → empty ranking. Every entry names its basis;
    a stale group carries ``stale: true`` + a count so a verdict computed before a
    recent machine change is never presented as fresh.
    """
    entries: list[dict] = []
    for g in groups:
        gate = g.get("gate")
        proc = g.get("process")
        entries.append({
            "acquisition": {
                "kind": "acquire" if gate is None else "upgrade",
                "process": proc,
                "process_label": process_label(proc),
                "gate": gate,
                "spec": _acq_spec(gate, g.get("need_min"), g.get("need_max"),
                                  g.get("labels")),
            },
            "parts_unlocked": g.get("count", 0),
            "stale": bool(g.get("any_stale")),
            "stale_parts": g.get("stale_count", 0),
            "basis": _ACQ_BASIS,
        })
    entries.sort(key=lambda e: (
        -e["parts_unlocked"],
        e["acquisition"]["process"] or "",
        e["acquisition"]["gate"] or "",
    ))
    return entries


def _empty_makeability_rollup() -> dict:
    summary = {b: 0 for b in MAKEABILITY_BUCKETS}
    summary.update({"total": 0, "stale_count": 0, "stale": False,
                    "truncated": False})
    return {"summary": summary}


async def build_makeability_rollup(session: AsyncSession, org_id: Optional[str]) -> dict:
    """The org-scoped in-house makeability bucket breakdown (D3) — SQL GROUP BY over
    the ``part_summaries`` projection (O(buckets), whole inventory, never capped).

    ``summary`` carries the six bucket counts + ``total`` + the staleness honesty
    (``stale`` flag + ``stale_count``: parts whose stored verdict predates a machine
    change and has not been re-costed). ``truncated`` is always False (a SQL COUNT
    over the whole projection has no cap). ``org_id`` None → a zeroed rollup, never
    a cross-org read.
    """
    if not org_id:
        return _empty_makeability_rollup()

    rows = (
        await session.execute(
            select(
                PartSummary.makeability_bucket,
                func.count(),
                func.count().filter(PartSummary.makeability_stale.is_(True)),
            )
            .where(PartSummary.org_id == org_id)
            .group_by(PartSummary.makeability_bucket)
        )
    ).all()

    summary = {b: 0 for b in MAKEABILITY_BUCKETS}
    total = 0
    stale_total = 0
    for bucket, cnt, stale_cnt in rows:
        total += cnt
        stale_total += stale_cnt or 0
        if bucket in summary:
            summary[bucket] += cnt
        else:  # defensive: an unexpected bucket value folds into unknown, honestly
            summary["unknown"] += cnt
    summary["total"] = total
    summary["stale_count"] = stale_total
    summary["stale"] = stale_total > 0
    summary["truncated"] = False
    return {"summary": summary}


async def build_makeability_bucket_page(
    session: AsyncSession,
    org_id: Optional[str],
    bucket: str,
    *,
    cursor: Optional[str] = None,
    limit: int = 100,
) -> dict:
    """One keyset page of the parts in a single D3 makeability bucket.

    Orders by ``(updated_at DESC, mesh_hash DESC)`` (the projection's keyset axis,
    same tie-break the catalog grid uses). Each row is the exact ``derive_row``
    dict PLUS a ``makeability`` block ({verdict, stale, gap}) so the drill-down can
    show WHY. ``{"rows", "next_cursor"}``; ``org_id`` None → empty page.
    """
    if not org_id:
        return {"rows": [], "next_cursor": None}
    limit = max(1, min(int(limit), CATALOG_PAGE_MAX))

    q = select(
        PartSummary.updated_at, PartSummary.mesh_hash, PartSummary.row_json,
        PartSummary.makeability_verdict, PartSummary.makeability_stale,
        PartSummary.makeability_gap,
    ).where(
        PartSummary.org_id == org_id,
        PartSummary.makeability_bucket == bucket,
    )
    if cursor:
        cur_ts, cur_mesh = _decode_page_cursor(cursor)
        q = q.where(
            tuple_(PartSummary.updated_at, PartSummary.mesh_hash)
            < tuple_(literal(cur_ts), literal(cur_mesh))
        )
    q = q.order_by(
        PartSummary.updated_at.desc(), PartSummary.mesh_hash.desc()
    ).limit(limit + 1)

    fetched = (await session.execute(q)).all()
    has_more = len(fetched) > limit
    page = fetched[:limit]
    at_qty = await _routes_at_quantity(session, org_id, page)
    rows = [
        {**r.row_json, "makeability": {
            "verdict": r.makeability_verdict,
            "stale": r.makeability_stale,
            "gap": r.makeability_gap,
        }, "at_quantity": at_qty.get(r.mesh_hash)}
        for r in page
    ]
    next_cursor: Optional[str] = None
    if has_more and page:
        last = page[-1]
        next_cursor = _encode_page_cursor(
            last.row_json["updated_at"], last.mesh_hash
        )
    return {"rows": rows, "next_cursor": next_cursor}


def route_at_quantity(result_json: dict, annual_volume: Optional[int],
                      buy_price: Optional[dict] = None) -> Optional[dict]:
    """The part's route and price at its own quantity, from its saved decision.

    The quantity is the part's declared yearly volume when the record priced it
    (a catalog run prices each part at its listed quantity and declares it),
    else the record's smallest quantity above one. On a machine of yours when the
    engine's own comparison keeps it in-house there, naming that machine (never
    the make-now route, which may be a process you don't own); else the engine's
    pick. Engine numbers only; None when the record has no recommendation.
    """
    decision = display_decision(result_json or {}) or {}
    rec = decision.get("recommendation") or {}
    if not isinstance(rec, dict) or not rec:
        return None
    qs = sorted(int(k) for k in rec if str(k).isdigit())
    if not qs:
        return None
    q = annual_volume if annual_volume in qs else next((x for x in qs if x > 1), qs[0])
    r = _lookup_by_qty(rec, q)
    if not r or (r.get("same_process_outside") is True and not _matches_shop_price(decision, q, r)):
        return None
    opt = _lookup_by_qty(decision.get("options") or {}, q) or {}
    inside = opt.get("in_house") or {}
    if not inside.get("process"):
        # No in-house side priced at this quantity: the machine the fit chose, unpriced.
        res = ((result_json or {}).get("verification") or {}).get("resource") or {}
        if isinstance(res, dict) and res.get("process"):
            inside = {"process": res.get("process"), "machine": res.get("machine"), "material": None,
                      "unit_cost_usd": None}
    out = {"qty": q, "basis": "declared" if q == annual_volume else "record", "in_house": bool(r.get("in_house"))}
    if inside.get("process"):
        out["owned"] = {"process": inside.get("process"), "machine": inside.get("machine"),
                        "material": inside.get("material"), "usd": inside.get("unit_cost_usd")}
    out.update(process=r.get("process"), material=r.get("material"), usd=r.get("unit_cost_usd"),
               machine=r.get("machine"), dfm_ready=r.get("dfm_ready", True))
    each = (buy_price or {}).get("usd_each") if isinstance(buy_price, dict) else None
    if isinstance(each, (int, float)) and not isinstance(each, bool) and each > 0 and \
            isinstance(inside.get("unit_cost_usd"), (int, float)):
        # What you pay today decides, as on a catalog run (a current price never
        # changes the engine's figures, only make against buy).
        from src.costing.decision import prefer_in_house

        low = inside.get("low_usd") if isinstance(inside.get("low_usd"), (int, float)) else inside["unit_cost_usd"]
        pick, _basis = prefer_in_house({"unit_cost_usd": inside["unit_cost_usd"], "low_usd": low, "lead_low_days": None},
                                       {"unit_cost_usd": float(each), "lead_high_days": None})
        # A tie with what you pay today stays bought: either way, no saving (op-07).
        out["in_house"] = pick == "in_house" and _basis != "tie"
        out["tie"] = _basis == "tie"
        out["buy_price"] = {"usd_each": float(each), "source": (buy_price or {}).get("source")}
    return out


async def _routes_at_quantity(session: AsyncSession, org_id: str, page) -> dict:
    """``{mesh_hash: route_at_quantity}`` for a page of makeability rows.

    Each priced part's decision slice comes from its record's cached slim
    inputs (``catalog_inputs``): listing the page's records reads no saved
    result, where the slice taken in SQL unpacked every record's whole result
    once per key on every request (0.3 s for a 90-part page, capacity report C6)."""
    from src.services import catalog_inputs

    ids = {r.mesh_hash: ((r.row_json or {}).get("cost_decision") or {}).get("id") for r in page}
    ulids = [u for u in ids.values() if u]
    if not ulids:
        return {}
    try:
        keys = (await session.execute(
            select(CostDecision.id, CostDecision.ulid)
            .where(CostDecision.org_id == org_id, CostDecision.ulid.in_(ulids)))).all()
        inputs = await catalog_inputs.cost_inputs(session, [(i, u) for i, u in keys])
        decisions = {u: catalog_inputs.route_slice(inputs[(i, u)]) for i, u in keys if (i, u) in inputs}
        contexts = {h: (v, p) for h, v, p in (await session.execute(
            select(PartContext.mesh_hash, PartContext.annual_volume, PartContext.buy_price)
            .where(PartContext.org_id == org_id, PartContext.mesh_hash.in_(list(ids))))).all()}
    except Exception:
        logger.warning("routes at quantity unavailable for org %s", org_id, exc_info=True)
        return {}
    return {h: route_at_quantity(decisions.get(u) or {}, *(contexts.get(h) or (None, None)))
            for h, u in ids.items() if u in decisions}


async def build_capability_investment(
    session: AsyncSession, org_id: Optional[str]
) -> dict:
    """The org-scoped capability-investment ranking (D4): which ONE machine
    acquisition unlocks the most currently-blocked parts.

    Computed ENTIRELY from stored real gap data: one SQL GROUP BY over the
    ``(unlock_process, unlock_gate)`` the projection denormalized from each part's
    binding FitFailure, aggregating the count + the acquisition spec (max envelope /
    mass, min IT grade, material set) + the staleness. Parts blocked by MULTIPLE
    constraints (no single acquisition unlocks them) are honestly reported in
    ``summary.blocked_by_multiple_constraints`` — never folded into a ranking entry.
    No acquisition dollar cost is invented. ``org_id`` None → an empty ranking.
    """
    if not org_id:
        return {
            "ranking": [],
            "summary": {
                "acquisitions": 0,
                "parts_unlockable_by_one_acquisition": 0,
                "blocked_by_multiple_constraints": 0,
                "total_blocked": 0,
                "stale": False,
                "truncated": False,
            },
        }

    rows = (
        await session.execute(
            select(
                PartSummary.unlock_process,
                PartSummary.unlock_gate,
                func.count(),
                func.min(PartSummary.unlock_need_num),
                func.max(PartSummary.unlock_need_num),
                func.array_agg(func.distinct(PartSummary.unlock_need_label))
                    .filter(PartSummary.unlock_need_label.isnot(None)),
                func.count().filter(PartSummary.makeability_stale.is_(True)),
                func.bool_or(PartSummary.makeability_stale),
            )
            .where(
                PartSummary.org_id == org_id,
                PartSummary.unlock_single.is_(True),
                PartSummary.unlock_process.isnot(None),
            )
            .group_by(PartSummary.unlock_process, PartSummary.unlock_gate)
        )
    ).all()

    groups = [
        {
            "process": p, "gate": g, "count": c,
            "need_min": nmin, "need_max": nmax,
            "labels": list(labels or []),
            "stale_count": sc or 0, "any_stale": bool(anys),
        }
        for (p, g, c, nmin, nmax, labels, sc, anys) in rows
    ]
    ranking = rank_acquisitions(groups)

    multi = (
        await session.execute(
            select(func.count()).where(
                PartSummary.org_id == org_id,
                PartSummary.unlock_single.is_(False),
            )
        )
    ).scalar() or 0

    unlockable = sum(g["count"] for g in groups)
    return {
        "ranking": ranking,
        "summary": {
            "acquisitions": len(ranking),
            "parts_unlockable_by_one_acquisition": unlockable,
            "blocked_by_multiple_constraints": int(multi),
            "total_blocked": unlockable + int(multi),
            "stale": any(e["stale"] for e in ranking),
            "truncated": False,
        },
    }


async def build_capability_investment_page(
    session: AsyncSession,
    org_id: Optional[str],
    process: str,
    gate: Optional[str],
    *,
    cursor: Optional[str] = None,
    limit: int = 100,
) -> dict:
    """One keyset page of the parts unlocked by a single acquisition (D4
    drill-down): those whose primary acquisition is (``process``, ``gate``) and
    which a single acquisition unlocks. ``gate`` None selects the pure-acquire
    group (owns none of the family). Each row is the ``derive_row`` dict + a
    ``makeability`` block. ``org_id`` None → empty page.
    """
    if not org_id:
        return {"rows": [], "next_cursor": None}
    limit = max(1, min(int(limit), CATALOG_PAGE_MAX))

    q = select(
        PartSummary.updated_at, PartSummary.mesh_hash, PartSummary.row_json,
        PartSummary.makeability_verdict, PartSummary.makeability_stale,
        PartSummary.makeability_gap,
    ).where(
        PartSummary.org_id == org_id,
        PartSummary.unlock_single.is_(True),
        PartSummary.unlock_process == process,
        PartSummary.unlock_gate.is_(None) if gate is None
        else PartSummary.unlock_gate == gate,
    )
    if cursor:
        cur_ts, cur_mesh = _decode_page_cursor(cursor)
        q = q.where(
            tuple_(PartSummary.updated_at, PartSummary.mesh_hash)
            < tuple_(literal(cur_ts), literal(cur_mesh))
        )
    q = q.order_by(
        PartSummary.updated_at.desc(), PartSummary.mesh_hash.desc()
    ).limit(limit + 1)

    fetched = (await session.execute(q)).all()
    has_more = len(fetched) > limit
    page = fetched[:limit]
    at_qty = await _routes_at_quantity(session, org_id, page)
    rows = [
        {**r.row_json, "makeability": {
            "verdict": r.makeability_verdict,
            "stale": r.makeability_stale,
            "gap": r.makeability_gap,
        }, "at_quantity": at_qty.get(r.mesh_hash)}
        for r in page
    ]
    next_cursor: Optional[str] = None
    if has_more and page:
        last = page[-1]
        next_cursor = _encode_page_cursor(
            last.row_json["updated_at"], last.mesh_hash
        )
    return {"rows": rows, "next_cursor": next_cursor}
