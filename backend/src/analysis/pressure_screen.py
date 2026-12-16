"""Collect geometry for a specialist. Every case remains unreviewed.

The arithmetic helpers reproduce archived research fixtures only. Neither
upload nor stored-file trials have independently reviewed design evidence.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import numpy as np

from src.analysis.features.base import FeatureKind
from src.analysis.models import Issue, Severity
from src.analysis.serialization import serialize_issue

# Historical arithmetic fixture only. The trial assumes no joining method.
JOINT_EFFICIENCY_ASSUMED = 0.70

# Axis-alignment tolerance for calling a bore coaxial with the verified
# revolution axis: within 10 degrees (|cos| >= cos(10°) = 0.9848).
_COAXIAL_MIN_ABS_COS = 0.9848

# Section II-D basis as arithmetic: S = min(2/3 * yield, ultimate / 3.5).
_BASIS_TWO_THIRDS_YIELD = 2.0 / 3.0
_BASIS_UTS_OVER = 3.5


@dataclass(frozen=True)
class PressureScreenInput:
    """Caller declarations and optional profile values, never verified material evidence."""

    rated_pressure_bar: float          # caller-declared design pressure
    material_grade: str                # caller-declared grade, e.g. "316L"
    yield_mpa: Optional[float]         # material file's declared room-temp yield
    tensile_mpa: Optional[float]       # material file's declared room-temp UTS


def allowable_stress_mpa(yield_mpa: Optional[float], tensile_mpa: Optional[float]):
    """S on the Section II-D basis from declared room-temperature properties.

    Returns ``(S, basis_words)``; ``(None, why)`` when neither property is on
    file. This is the stated basis, not a Section II-D table value: no
    temperature derating, no product form credit.
    """
    candidates = []
    if yield_mpa is not None and yield_mpa > 0:
        candidates.append((_BASIS_TWO_THIRDS_YIELD * yield_mpa, "2/3·Sy"))
    if tensile_mpa is not None and tensile_mpa > 0:
        candidates.append((tensile_mpa / _BASIS_UTS_OVER, "Su/3.5"))
    if not candidates:
        return None, "no declared yield or tensile strength on file"
    s, basis = min(candidates, key=lambda c: c[0])
    words = "lesser of " + " and ".join(f"{b} = {v:.1f} MPa" for v, b in candidates)
    words += " (ASME Section II Part D basis, computed from declared room-temperature properties; not a table lookup; no temperature derating)"
    return s, words


def ug27_required_thickness_mm(p_mpa: float, r_inside_mm: float, s_mpa: float, e: float):
    """(t_circumferential, t_longitudinal) per UG-27(c)(1) and (c)(2), MPa/mm.

    UG-27(c)(1): t = P·R / (S·E − 0.6·P)   — circumferential (hoop) stress,
    longitudinal joints; valid for t <= 0.5R or P <= 0.385·S·E.
    UG-27(c)(2): t = P·R / (2·S·E + 0.4·P) — longitudinal stress,
    circumferential joints; valid for t <= 0.5R or P <= 1.25·S·E.
    """
    t_circ = p_mpa * r_inside_mm / (s_mpa * e - 0.6 * p_mpa)
    t_long = p_mpa * r_inside_mm / (2.0 * s_mpa * e + 0.4 * p_mpa)
    return t_circ, t_long


def _bore_radius_mm(ctx) -> tuple[Optional[float], Optional[object]]:
    """Largest CYLINDER_HOLE coaxial with the part's verified revolution axis.

    The bore radius is what UG-27's R means (inside radius), so a bore found
    off-axis is ignored rather than averaged in.
    """
    axis = _verified_axis(ctx)
    if axis is None:
        return None, None
    best = None
    for f in ctx.features:
        if getattr(f, "kind", None) != FeatureKind.CYLINDER_HOLE:
            continue
        radius = getattr(f, "radius", None)
        f_axis = getattr(f, "axis", None)
        if not radius or f_axis is None:
            continue
        cos = abs(float(np.dot(np.asarray(f_axis, dtype=float), axis)))
        if cos < _COAXIAL_MIN_ABS_COS:
            continue
        if best is None or radius > best.radius:
            best = f
    return (float(best.radius) if best else None), best


def _verified_axis(ctx):
    """The axis the turning measurements use, so bore and outer diameter are
    read along ONE axis (roundness-verified, not an inertia guess)."""
    try:
        from src.analysis.features.base import verified_revolution_axis

        return verified_revolution_axis(ctx.mesh, ctx.features)
    except Exception:
        return None


def _outer_diameter_mm(ctx) -> Optional[float]:
    try:
        from src.analysis.features.base import turning_dimensions

        dims = turning_dimensions(ctx.mesh, ctx.features)
        if dims is None:
            return None
        _length, diameter, _roundness = dims
        return float(diameter) if diameter and diameter > 0 else None
    except Exception:
        return None


def _straight_tube(ctx, od: float, bore_r: float) -> bool:
    """Reject partial, offset, stepped, joined or decimated geometry.

    Parallel directions alone cannot establish coaxiality. Check both radii
    about one axis through the center of mass. Every face must be part of
    either cylindrical surface or a flat end. Uncertain profiles decline.
    """
    mesh = ctx.mesh
    axis = _verified_axis(ctx)
    if (axis is None or ctx.metadata.get("decimation") or mesh.body_count != 1
            or not mesh.is_volume or not np.isfinite(mesh.vertices).all()):
        return False
    offset = np.asarray(mesh.vertices) - mesh.center_mass
    axial = offset @ axis
    radial = np.linalg.norm(np.cross(offset, axis), axis=1)
    # Numerical fit allowance only, never a manufacturing tolerance.
    eps = od * 1e-6
    low, high = np.min(axial), np.max(axial)
    faces = np.asarray(mesh.faces)
    ends = ((axial[faces] <= low + eps).all(axis=1)
            | (axial[faces] >= high - eps).all(axis=1))
    covered = ends.copy()
    for kind, radius in ((FeatureKind.CYLINDER_HOLE, bore_r), (FeatureKind.CYLINDER_BOSS, od / 2)):
        features = [f for f in ctx.features if f.kind == kind]
        if len(features) != 1:
            return False
        indices = features[0].face_indices
        if not np.all(np.abs(radial[faces[indices]] - radius) <= eps):
            return False
        covered[indices] = True
    return bool(covered.all())


def _measured_min_wall_mm(ctx) -> tuple[Optional[float], Optional[float]]:
    """(measured minimum finite wall, its proved upper bound) in mm.

    The upper bound is the honest companion: the true wall at the thinnest
    spot is at most this, even under source-coordinate error.
    """
    wt = getattr(ctx, "wall_thickness", None)
    if wt is None:
        return None, None
    finite = np.isfinite(wt)
    if not finite.any():
        return None, None
    upper = getattr(ctx, "wall_thickness_upper", None)
    upper_min = float(np.min(upper[finite])) if upper is not None else None
    return float(np.min(wt[finite])), upper_min


_REVIEW_GAPS = (
    "duty", "verified_material_grade", "applicable_edition", "design_limits",
    "temperature", "corrosion", "joining", "inspection", "independent_review",
)


def _refer(reason: str, *, measured=None, breakdown=None) -> Issue:
    return Issue(
        code="PRESSURE_SCREEN_UNAVAILABLE", severity=Severity.WARNING, process=None,
        message=(f"{reason}. This trial is unreviewed. A qualified pressure specialist must review "
                 "the duty, material evidence, applicable edition, design limits, temperature, corrosion, "
                 "joining and inspection. No service limit or approval is available."),
        measured_value=measured, measurement_unit="mm" if measured is not None else None,
        breakdown=breakdown,
    )


def run_pressure_screen(ctx, screen_in: PressureScreenInput) -> list[Issue]:
    """Return only observed dimensions on a supported, intact geometry."""
    od = _outer_diameter_mm(ctx)
    if od is None or not np.isfinite(od):
        return [_refer("No verified revolution axis")]
    bore_r, _ = _bore_radius_mm(ctx)
    if not bore_r or not np.isfinite(bore_r) or not 0 < 2 * bore_r < od:
        return [_refer("No verified coaxial bore")]
    if not _straight_tube(ctx, od, bore_r):
        return [_refer("The mesh does not establish one straight, concentric cylindrical tube")]
    wall, upper = _measured_min_wall_mm(ctx)
    if (wall is None or not np.isfinite(wall) or wall <= 0 or upper is None
            or not np.isfinite(upper) or upper < wall):
        return [_refer("Wall measurement or precision is unavailable")]
    data = screen_in
    if not np.isfinite(data.rated_pressure_bar) or not 0 < data.rated_pressure_bar <= 1000:
        return [_refer("The pressure declaration is outside this trial")]
    if not data.material_grade.strip() or any(x is None or not np.isfinite(x) or x <= 0
                                             for x in (data.yield_mpa, data.tensile_mpa)):
        reason = "The declared grade has no unambiguous material profile with both strengths"
    else:
        reason = "The measured geometry and declared grade do not establish the service conditions"
    return [_refer(reason, measured=wall, breakdown=[
        {"label": "bore_radius_mm", "value": bore_r},
        {"label": "outer_diameter_mm", "value": od},
        {"label": "measured_min_wall_mm", "value": wall},
        {"label": "measured_min_wall_upper_bound_mm", "value": upper},
    ])]


def pressure_trial(ctx, inputs: PressureScreenInput) -> dict:
    try:
        issue, = run_pressure_screen(ctx, inputs)
    except Exception:
        issue = _refer("Geometry measurement is unavailable")
    record = serialize_issue(issue)
    record.pop("fix_suggestion", None)
    gaps: list[str] = list(_REVIEW_GAPS)
    if issue.measured_value is None:
        gaps.insert(0, "geometry")
    return {"review_status": "unreviewed", "referral_required": True,
            "review_gaps": gaps, "issue": record}
