"""Sane routing — kills G2 (Inconel-for-plastic, turning-for-brackets).

The engine's score_process picks materials[0] positionally and never checks
rotational fit. The decision layer NEVER reuses recommended_material; it
re-derives a sane material per class and a sane process shortlist.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field, is_dataclass
from math import prod
from typing import TYPE_CHECKING, Optional, cast

from src.analysis.models import ProcessType
from src.analysis.features.base import turning_dimensions
from src.analysis.process_names import process_label, process_phrase
from src.costing.makeability import environment_gate
from src.profiles.database import get_materials_for_process
from src.costing.rates import (
    COSTED_PROCESSES,
    MATERIAL_FAMILY,
    RateCard,
    build_rate_card,
    process_family,
)

if TYPE_CHECKING:
    from _typeshed import DataclassInstance

PT = ProcessType

DIE_CAST_CLASSES = {"aluminum", "steel", "stainless"}
SHEET_METAL_CLASSES = {"aluminum", "steel", "stainless", "copper"}
MAKE_NOW_FAMILIES = {"additive", "subtractive", "fabrication"}


# Inertia-eigenvalue tolerance for the rotational test. MUST match the CNC-turning
# DFM gate — cnc_turning.py calls check_rotational_symmetry(tolerance=0.15) — so
# routing and DFM share ONE definition of "rotational" and can never contradict
# each other (F2: a square lid that scored 0.97 bbox-"roundness" was headlined
# "turnable" while the engine's own DFM hard-failed it for lacking rotational
# symmetry; both now read the same eigenvalues).
ROTATIONAL_INERTIA_TOL = 0.15


def _inertia_axisymmetric(mesh, tolerance: float = ROTATIONAL_INERTIA_TOL) -> bool:
    """Authoritative axisymmetry test — IDENTICAL to the DFM gate
    (checks.check_rotational_symmetry): a part is rotationally symmetric when two
    of its three principal moments of inertia are approximately equal. Routing
    and DFM therefore agree by construction. Returns False (no positive
    rotational evidence) when the mesh / inertia tensor is unavailable, so a part
    is never *claimed* turnable without measured support.
    """
    if mesh is None:
        return False
    try:
        import numpy as np

        eig = np.sort(np.linalg.eigvalsh(mesh.moment_inertia))
        if eig[0] <= 0:
            return False
        ratio_01 = eig[0] / eig[1] if eig[1] > 0 else 0.0
        ratio_12 = eig[1] / eig[2] if eig[2] > 0 else 0.0
        return bool(
            abs(1.0 - ratio_01) < tolerance or abs(1.0 - ratio_12) < tolerance
        )
    except Exception:
        return False


def is_rotational(geometry, mesh=None, features=None):
    """Rotational predicate (spec §5.1) — CONSISTENT with the DFM gate by design.

    A part is routed to turning only when all three signals agree:

      1. cross-section roundness + a turnable aspect ratio in the measured
         part axis (the geometry IS a round, lathe-friendly profile — this
         correctly separates a round
         ring from a flat bracket, which the inertia ratio alone does NOT: a flat
         bracket reads *more* axisymmetric than a ring under the loose eigenvalue
         tolerance), AND
      2. inertia-eigenvalue axisymmetry (`_inertia_axisymmetric`) — the SAME test
         `checks.check_rotational_symmetry` runs for CNC turning, at the SAME 0.15
         tolerance, AND
      3. measured outer cylindrical/conical surfaces covering at least 5% of the
         part's surface area, or a verified curved revolution profile. This rejects boxy
         L brackets and open enclosures whose similar extents and inertia
         moments otherwise mimic a round part.

    Requiring (2) makes `rotational ⟹ the engine's rotational-symmetry DFM check
    passes`, so routing can NEVER headline "turnable" on a part the DFM hard-fails
    for lacking rotational symmetry. That is the F2 fix: an 85×88mm lid scored
    0.97 bbox-roundness (so the old predicate called it rotational) while its DFM
    flagged FAIL on the inertia test — now (2) vetoes it and both agree.

    Returns (rotational: bool, axis_len_mm: float, cross_dia_mm: float).
    """
    d = sorted(geometry.bounding_box.dimensions)          # [d0 <= d1 <= d2]
    candidates = [
        (d[0], d[1], d[2]),   # axis = d0 -> cross (d1, d2)
        (d[1], d[0], d[2]),   # axis = d1 -> cross (d0, d2)
        (d[2], d[0], d[1]),   # axis = d2 -> cross (d0, d1)
    ]
    best = None
    for axis_len, c1, c2 in candidates:
        hi = max(c1, c2)
        roundness = (min(c1, c2) / hi) if hi > 0 else 0.0
        cross_dia = 0.5 * (c1 + c2)
        if best is None or roundness > best[0]:
            best = (roundness, axis_len, cross_dia)
    if best is None:  # three candidates: the first always sets it
        raise RuntimeError("no turning axis candidate")
    roundness, axis_len, cross_dia = best
    measured = turning_dimensions(mesh, features) if mesh is not None else None
    if measured is not None:
        axis_len, cross_dia, roundness = measured
    ld = (axis_len / cross_dia) if cross_dia > 0 else 0.0
    rotational = (
        (roundness >= 0.80)
        and _inertia_axisymmetric(mesh)
        and measured is not None
        and (cross_dia >= 5.0)
        and (0.25 <= ld <= 8.0)
    )
    return rotational, axis_len, cross_dia


def is_long_prismatic_bar(drivers, material_class: str) -> bool:
    """Bar-like proportions suggest stock and a starting route, not tool access."""
    if material_class == "polymer":
        return False
    d = getattr(drivers, "billet_bbox_mm", None) or drivers.bbox_mm
    box_volume = prod(d) / 1000
    if box_volume <= 0 or d[1] <= 0:
        return False
    solidity = drivers.volume_cm3 / box_volume
    tol = max(1e-9, getattr(drivers, "sheet_tolerance_mm", 0.0))
    # Numerical transform noise only; these are heuristic shape thresholds.
    return solidity >= 0.6 - 1e-9 and d[2] + 5 * tol >= 4 * d[1] and d[1] <= 60 + tol


def material_family(material_name: str) -> Optional[str]:
    return MATERIAL_FAMILY.get(material_name)


# DED/WAAM feedstock is the same family of metal alloys as powder-bed AM, but no
# MaterialProfile row lists DED/WAAM in its process_types — so borrow the metal-AM
# powder-bed / binder-jet pool for the class. This lets DED/WAAM leave feasibility-
# only with a real material $/kg; it is a routing convenience, not a claim that the
# exact alloy row is DED-qualified.
_DED_FEEDSTOCK_PROCS = (PT.DMLS, PT.SLM, PT.EBM, PT.BINDER_JET)


def _material_props(material) -> dict:
    if is_dataclass(material):
        return asdict(cast("DataclassInstance", material))
    return {
        "name": getattr(material, "name", str(material)),
        "density": getattr(material, "density", None),
    }


def _env_preferred_materials(process: ProcessType, mats: list, env: dict | None) -> list:
    """Return the environment-valid subset when one exists.

    If the declared environment excludes every candidate, keep the original
    candidate pool so the downstream verification block can still cite exactly
    why the chosen route/material is invalid instead of hiding the route.
    """
    if not env or not mats:
        return mats
    props = {m.name: _material_props(m) for m in mats}
    valid, _ = environment_gate([process.value], [m.name for m in mats], env, props)
    valid_names = set(valid.get("materials") or [])
    if not valid_names:
        return mats
    return [m for m in mats if m.name in valid_names]


def _item_env_valid(item: dict, env: dict | None) -> bool:
    if not env:
        return True
    process = item["process"]
    mat = item["material"]
    props = {mat.name: _material_props(mat)}
    valid, _ = environment_gate([process.value], [mat.name], env, props)
    return (
        process.value in set(valid.get("routes") or [])
        and mat.name in set(valid.get("materials") or [])
    )


def _named_grade(mats: list, material_class: str, prefer: Optional[str]):
    """``(exact, allowed)`` for a route given the grade a parts list names.

    ``exact``: the route's materials that are that grade (any form). ``allowed``:
    whether the route may still be priced in another grade of the class when it
    has none (metals yes, plastics no; ``material_grades.substitutes_allowed``).
    No grade named: ``([], True)``, the class rule unchanged.
    """
    if not prefer:
        return [], True
    from src.costing.material_grades import same_grade, substitutes_allowed

    exact = [m for m in mats if same_grade(m.name, prefer)]
    return exact, substitutes_allowed(material_class)


def select_material(process: ProcessType, material_class: str, rates: RateCard,
                    env: dict | None = None, prefer: Optional[str] = None):
    """Cheapest material compatible with (process, material_class) — the sane
    default pick. No positional materials[0]; no superalloy on a polymer part.
    Returns a MaterialProfile or None (process not eligible for this class).

    ``prefer``: a grade a parts list names ("4140", "Delrin"). The route is
    priced in that grade when it runs it; a metal route that doesn't is priced
    in the cheapest grade of the same metal (the estimate names it), a plastic
    route that doesn't isn't priced (None).
    """
    mats = [
        m for m in get_materials_for_process(process)
        if MATERIAL_FAMILY.get(m.name) == material_class
        and m.density and m.cost_per_kg
    ]
    if not mats and process in (PT.DED, PT.WAAM):
        # no material row declares DED/WAAM — fall back to the metal-AM alloy pool
        # for this class (dedup by name) so the deposition route can be costed.
        seen: set = set()
        for p in _DED_FEEDSTOCK_PROCS:
            for m in get_materials_for_process(p):
                if (m.name not in seen and MATERIAL_FAMILY.get(m.name) == material_class
                        and m.density and m.cost_per_kg):
                    seen.add(m.name)
                    mats.append(m)
    if not mats:
        return None
    exact, allowed = _named_grade(mats, material_class, prefer)
    if exact:
        mats = exact
    elif not allowed:
        return None
    mats = _env_preferred_materials(process, mats, env)
    return min(mats, key=lambda m: m.cost_per_kg)


def _sheet_stock(material_class: str) -> tuple[list, list]:
    """(every priced sheet stock, the ones in ``material_class``)."""
    mats = [m for m in get_materials_for_process(PT.SHEET_METAL)
            if m.density and m.cost_per_kg]
    return mats, [m for m in mats if MATERIAL_FAMILY.get(m.name) == material_class]


def select_sheet_material(material_class: str, rates: RateCard,
                          env: dict | None = None, prefer: Optional[str] = None):
    """Sheet stock for the sheet-metal route, cheapest blank (density × $/kg).

    Estimation resolves an unanswered sheet material to aluminum before
    routing. A remaining polymer class is a real constraint from the caller
    or the CAD file. Only stock in the resolved material class is eligible.
    """
    if material_class == "polymer":
        return None
    _, in_class = _sheet_stock(material_class)
    if not in_class:
        return None
    exact, allowed = _named_grade(in_class, material_class, prefer)
    if exact:
        pool = exact
    elif prefer and not allowed:
        return None
    else:
        pool = in_class
    pool = _env_preferred_materials(PT.SHEET_METAL, pool, env)
    return min(pool, key=lambda m: m.density * m.cost_per_kg)


def sheet_stock_gap(material_class: str) -> Optional[str]:
    """The plain reason a sheet part isn't priced as sheet metal in this class."""
    if material_class == "polymer":
        return "The part calls for plastic. The sheet metal process requires metal stock."
    mats, in_class = _sheet_stock(material_class)
    if in_class or not mats:
        return None
    return (f"No {material_class} sheet stock is on file, so this part isn't priced as "
            f"sheet metal in {material_class}.")


def _routing_sane(process: ProcessType, material_class: str, drivers) -> bool:
    if process == PT.CNC_TURNING:
        return bool(drivers.rotational)
    if process == PT.INJECTION_MOLDING:
        return material_class == "polymer"
    if process == PT.DIE_CASTING:
        return material_class in DIE_CAST_CLASSES
    if process == PT.SHEET_METAL:
        # only a genuine constant-gauge flat sheet (geometry-gated), never a box
        # or a rotational solid — this is the structural fix for the panel route
        return bool(getattr(drivers, "sheet_like", False))
    return True


def eligible_processes(result, drivers, material_class: str, rates: RateCard,
                       strict_dfm: bool = False, env: dict | None = None,
                       prefer: Optional[str] = None):
    """Return the costable shortlist as a list of dicts:

        {process, material, score(ProcessScore)}

    A process is included when it is (a) in COSTED_PROCESSES, (b) routing-sane,
    and (c) material-compatible for the class. DFM verdict is attached but, by
    default, a "fail" verdict does NOT drop the process — it is costed and
    flagged dfm_ready=False with the engine's blocker messages (see note).

    Why relaxed-by-default: the real automotive parts here were modeled for 3D
    printing (no mold draft), so injection molding / die casting hard-fail DFM
    on every part. Dropping them (strict spec §5.3 rule #1) would mean the
    make-vs-buy / tooling-crossover wedge — the whole point of the layer —
    could never be shown on real geometry. Instead we cost the tooling route
    and clearly label it "requires design-for-molding". Set strict_dfm=True to
    get the literal spec §5.3 behavior (drop verdict=='fail').

    Routing-sanity (turning only when rotational; no superalloy on polymer) is
    enforced regardless of strict_dfm — gate G2 holds in both modes.
    """
    by_proc = {ps.process: ps for ps in result.process_scores}

    def build(env_for_materials: dict | None) -> list:
        out = []
        for process in sorted(COSTED_PROCESSES, key=lambda process: process.value):
            ps = by_proc.get(process)
            if ps is None:
                continue
            if not _routing_sane(process, material_class, drivers):
                continue
            if process == PT.SHEET_METAL:
                mat = select_sheet_material(material_class, rates,
                                            env=env_for_materials, prefer=prefer)
            else:
                mat = select_material(process, material_class, rates,
                                      env=env_for_materials, prefer=prefer)
            if mat is None:
                continue
            if strict_dfm and (ps.verdict == "fail" or ps.score <= 0):
                continue
            out.append({"process": process, "material": mat, "score": ps})
        return out

    legacy = build(None)
    if not env:
        return legacy

    # Preserve the legacy shortlist when it already contains at least one valid
    # make-as-is route. That keeps excluded alternatives visible and cited. If the
    # legacy cheapest-by-class picks would leave the user with no environment-valid
    # make route (the sour-service stainless failure), re-rank materials within
    # each process against the declared environment.
    has_env_valid_make = any(
        process_family(item["process"]) in MAKE_NOW_FAMILIES
        and _item_env_valid(item, env)
        for item in legacy
    )
    if has_env_valid_make:
        return legacy
    # Re-ranked against the environment: a route whose class pick the environment
    # rules out (Mild Steel in sour service) is priced in a grade it allows, and says
    # which grade it replaced, so the exclusion is still cited (estimate.py).
    legacy_by_proc = {item["process"]: item for item in legacy}
    ranked = build(env)
    for item in ranked:
        old = legacy_by_proc.get(item["process"])
        if old is not None and old["material"].name != item["material"].name and not _item_env_valid(old, env):
            item["env_replaced"] = old["material"]
    return ranked


# ──────────────────────────────────────────────────────────────────────────
# POSITIVE geometric routing — archetype recognition with surfaced reasoning.
#
# The DFM `score_process` ranks by ABSENCE of violations, so on a benign part
# every process ties at ~1.0 and the "best" process is noise (a 2mm flat panel
# reads as wire_edm / binder_jetting). This classifier instead asks the positive
# question a manufacturing engineer asks — "what SHAPE is this?" — and names the
# process that shape implies, with the measured drivers that decided it. It is
# advisory (surfaced as reasoning); the dollar make-vs-buy still ranks by cost.
# ──────────────────────────────────────────────────────────────────────────
@dataclass
class RoutingRecommendation:
    archetype: str             # sheet_panel | rotational | long_prismatic_bar |
                               # prismatic_block | thin_wall_enclosure | bulk_solid
    process: str               # primary recommended ProcessType.value
    eval_family: str           # sheet_metal | subtractive | additive | injection_molding
    material_hint: str         # suggested material class for this archetype
    confidence: float          # 0..1, geometry-evidence strength
    reasoning: str             # the measured drivers + the rule that fired
    alternatives: list = field(default_factory=list)   # other plausible processes


# process.value -> evaluation family (for the routing card metadata when the
# headline is demoted to a DFM-clean alternative — see _avoid_dfm_failed_headline).
_EVAL_FAMILY = {
    PT.SHEET_METAL.value: "sheet_metal",
    PT.CNC_TURNING.value: "subtractive",
    PT.CNC_3AXIS.value: "subtractive",
    PT.CNC_5AXIS.value: "subtractive",
    PT.WIRE_EDM.value: "subtractive",
    PT.INJECTION_MOLDING.value: "injection_molding",
    PT.DIE_CASTING.value: "casting",
    PT.SAND_CASTING.value: "casting",
    PT.INVESTMENT_CASTING.value: "casting",
    PT.FORGING.value: "forging",
}


def _family_of(proc_value: str) -> str:
    return _EVAL_FAMILY.get(proc_value, "additive")


def _avoid_dfm_failed_headline(rec: "RoutingRecommendation", dfm_failed,
                               dfm_clean, available) -> Optional[RoutingRecommendation]:
    """Choose only a material/geometry-compatible, evaluated, DFM-ready route.

    Cost ranking and tooling crossovers are independent; this helper cannot
    claim that a demoted geometry suggestion is the actual crossover.
    """
    failed = {p.value for p in (dfm_failed or set())}
    rec.alternatives = [p for p in rec.alternatives if p in available and p != rec.process]
    if rec.process in available and rec.process not in failed:
        return rec
    replacement = next((p for p in [*rec.alternatives, *(dfm_clean or [])]
                        if p in available and p not in failed), None)
    if replacement is None:
        return None
    demoted = rec.process
    new_alts = ([demoted] if demoted in available else []) + [
        a for a in rec.alternatives if a != replacement]
    reason = ("can't make it as drawn" if demoted in failed
              else "isn't available in the declared material or service conditions")
    note = (f" {process_label(demoted)}, which the shape suggests, {reason}; "
            f"{process_phrase(replacement)} can. Check its findings and price before choosing it.")
    return RoutingRecommendation(
        archetype=rec.archetype,
        process=replacement,
        eval_family=_family_of(replacement),
        material_hint=rec.material_hint,
        confidence=rec.confidence,
        reasoning=rec.reasoning + note,
        alternatives=new_alts,
    )


def recommend_routing(drivers, material_class: str | None = None,
                      dfm_failed=None, dfm_clean=None,
                      available_processes=None) -> Optional[RoutingRecommendation]:
    """Classify the part's manufacturing archetype, then guarantee the headline
    is never a process the engine's own DFM hard-fails (F2).

    `dfm_failed` is the set of ProcessTypes the engine's DFM hard-fails (verdict
    == "fail", an ERROR-level blocker) on THIS part; `dfm_clean` is the ordered
    (costed-first) list of DFM-clean process values used as the last-resort
    headline when the engine hard-fails every offered alternative too.
    `available_processes` restricts reports to evaluated routes surviving their
    material, geometry and environment gates. Without it, use the same material
    and geometry selectors for a standalone suggestion. No ready route => None.
    `_classify_archetype` names the shape-implied process; then
    `_avoid_dfm_failed_headline` demotes that headline to a DFM-clean process if
    the engine's own DFM fails it, so the routing card and the DFM matrix in the
    same panel can never contradict each other.
    """
    if material_class is None:
        material_class = "aluminum" if drivers.sheet_like else "polymer"
    rec = _classify_archetype(drivers, material_class)
    if available_processes is None:
        rates = build_rate_card()
        available = {
            p.value for p in PT
            if _routing_sane(p, material_class, drivers)
            and (select_sheet_material(material_class, rates) if p == PT.SHEET_METAL
                 else select_material(p, material_class, rates)) is not None
        }
    else:
        available = set(available_processes)
    if material_class == "polymer":
        available.discard(PT.SHEET_METAL.value)
    return _avoid_dfm_failed_headline(rec, dfm_failed, dfm_clean, available)


def _classify_archetype(drivers, material_class: str = "polymer") -> RoutingRecommendation:
    """Pure geometry classifier (no DFM coupling). Priority mirrors how a process
    engineer eliminates options:
      1. constant-gauge flat sheet  -> sheet metal / stamping
      2. axisymmetric (turnable)    -> CNC turning
      3. thin-wall non-flat shell   -> injection molding (vol) / AM (proto)
      4. slender prismatic bar      -> saw-to-length + turn / 3-axis mill (F4)
      5. compact prismatic block    -> CNC milling
      6. bulky / freeform solid     -> AM or CNC by size
    """
    # Shape descriptors use the enclosing oriented candidate, not file axes.
    # This is a routing heuristic, not proof of tool access or machine fit.
    d = getattr(drivers, "billet_bbox_mm", None) or drivers.bbox_mm
    gauge = drivers.sheet_gauge_mm
    wall = drivers.nominal_wall_mm
    aspect = drivers.planar_aspect

    # 1) SHEET PANEL ----------------------------------------------------------
    if drivers.sheet_like:
        if material_class == "polymer":
            return RoutingRecommendation(
                archetype="sheet_panel",
                process=PT.CNC_3AXIS.value,
                eval_family="subtractive",
                material_hint=material_class,
                confidence=0.6,
                reasoning=(f"This {gauge:g} mm panel calls for plastic. Compare machining and printing "
                           "in plastic. The sheet metal process requires metal stock."),
                alternatives=[PT.MJF.value, PT.SLS.value, PT.FDM.value],
            )
        d = drivers.sheet_blank_mm or d
        bends = drivers.bend_count
        op = ("a flat laser or punch blank" if bends == 0
              else f"a blank and {bends} press-brake bend{'s' if bends != 1 else ''}")
        return RoutingRecommendation(
            archetype="sheet_panel",
            process=PT.SHEET_METAL.value,
            eval_family="sheet_metal",
            material_hint=(material_class if material_class in SHEET_METAL_CLASSES else "aluminum"),
            confidence=0.85,
            reasoning=(
                (f"A flat sheet: constant {gauge:g} mm thick over a {d[1]:.0f} × {d[2]:.0f} mm "
                 f"blank ({aspect:.0f} times wider than thick). " if bends == 0 else
                 f"A bent sheet: constant {gauge:g} mm thick, a {d[1]:.0f} × {d[2]:.0f} mm flat "
                 f"blank bent {'once' if bends == 1 else f'{bends} times'} along parallel lines. ")
                + f"Cut it from sheet: {op}, {drivers.outline_perimeter_mm:.0f} mm of cutting. "
                f"Printing it suits prototypes, not production."),
            alternatives=[PT.CNC_3AXIS.value, PT.MJF.value],
        )

    # 2) ROTATIONAL -----------------------------------------------------------
    if drivers.rotational:
        return RoutingRecommendation(
            archetype="rotational",
            process=PT.CNC_TURNING.value,
            eval_family="subtractive",
            material_hint=(material_class if material_class != "polymer" else "aluminum"),
            confidence=0.8,
            reasoning=(
                f"A round part, {drivers.rot_axis_len_mm:.0f} mm long and "
                f"Ø{drivers.rot_cross_dia_mm:.0f} mm: turn it on a lathe or mill-turn. "
                f"A round metal part is rarely printed at production volume."),
            alternatives=[PT.CNC_5AXIS.value, PT.MJF.value],
        )

    # bulk / wall / shape descriptors for the remaining classes
    box_volume = prod(d) / 1000
    solidity = drivers.volume_cm3 / box_volume if box_volume else 0.0
    block_aspect = d[2] / d[0] if d[0] > 0 else 0.0
    tol = max(1e-9, getattr(drivers, "sheet_tolerance_mm", 0.0))

    # 3) THIN-WALL ENCLOSURE (hollow box / cover with depth, NOT a flat sheet) -
    if wall <= 3.5 + tol and solidity < 0.45 - 1e-9 and d[0] > 8.0 + tol:
        if material_class == "polymer":
            return RoutingRecommendation(
                archetype="thin_wall_enclosure",
                process=PT.INJECTION_MOLDING.value,
                eval_family="injection_molding",
                material_hint="polymer",
                confidence=0.6,
                reasoning=(
                    f"Thin walls (about {wall:.1f} mm; the part fills {solidity*100:.0f}% of "
                    f"its enclosing box, {d[0]:.0f} mm deep): a shell, cover or bracket, not "
                    f"a flat sheet. In volume that is injection molding; for prototypes, "
                    f"nylon powder printing."),
                alternatives=[PT.MJF.value, PT.SLS.value],
            )
        return RoutingRecommendation(
            archetype="thin_wall_enclosure",
            process=PT.DMLS.value, eval_family="additive", material_hint=material_class,
            confidence=0.5,
            reasoning=(
                f"Thin walls in metal (about {wall:.1f} mm; the part fills "
                f"{solidity*100:.0f}% of its enclosing box): bent sheet, machining or "
                f"metal printing, depending on the shape and quantity."),
            alternatives=[PT.SHEET_METAL.value, PT.CNC_3AXIS.value],
        )

    # 4) LONG PRISMATIC BAR. Shape alone cannot exclude multi-axis machining.
    if is_long_prismatic_bar(drivers, material_class):
        return RoutingRecommendation(
            archetype="long_prismatic_bar",
            process=PT.CNC_3AXIS.value, eval_family="subtractive",
            material_hint=material_class, confidence=0.7,
            reasoning=(
                f"A slender bar ({d[2]:.0f} mm long, {d[1]:.0f} × {d[0]:.0f} mm across): "
                f"cut from bar stock and mill it on a 3-axis machine. Confirm the setups "
                f"and tool reach; some features may need 5-axis."),
            alternatives=[PT.CNC_5AXIS.value],
        )

    # 5) PRISMATIC BLOCK (compact, machinable from billet) --------------------
    # Plastic too: a solid block of plastic is milled from plastic stock as
    # readily as metal (M22: a 100%-filled plastic cube read as "no prismatic
    # signature"); printing stays the alternative.
    if solidity >= 0.5 - 1e-9 and d[2] <= 4 * d[0] + 5 * tol:
        plastic = material_class == "polymer"
        return RoutingRecommendation(
            archetype="prismatic_block",
            process=PT.CNC_3AXIS.value, eval_family="subtractive",
            material_hint=material_class, confidence=0.6,
            reasoning=(
                f"A compact solid block (it fills {solidity*100:.0f}% of its enclosing box, "
                f"{block_aspect:.1f}:1): mill it from {'plastic' if plastic else 'metal'} "
                f"stock on a 3-axis or 5-axis machine"
                + (", or print it." if plastic else ".")),
            alternatives=([PT.CNC_5AXIS.value, PT.MJF.value, PT.SLS.value] if plastic
                          else [PT.CNC_5AXIS.value]),
        )

    # 6) BULK / FREEFORM default ---------------------------------------------
    return RoutingRecommendation(
        archetype="bulk_solid",
        process=PT.MJF.value if material_class == "polymer" else PT.CNC_3AXIS.value,
        eval_family="additive" if material_class == "polymer" else "subtractive",
        material_hint=material_class, confidence=0.4,
        reasoning=(
            f"A general solid (it fills {solidity*100:.0f}% of its enclosing box, walls "
            f"about {wall:.1f} mm): not a sheet, a round part or a compact block. "
            + ("Print it in nylon powder for a plastic part." if material_class == "polymer"
               else "Machine it for a metal part.")),
        alternatives=([PT.SLS.value, PT.CNC_3AXIS.value] if material_class == "polymer"
                      else [PT.CNC_5AXIS.value, PT.DMLS.value]),
    )
