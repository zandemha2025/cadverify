"""Read-only connected-body measurements. Arithmetic replay needs only Python's standard library."""
from __future__ import annotations

import hashlib
import json
from decimal import Decimal, InvalidOperation

VERSION = "source-axis-span/v1"
LIMITATIONS = ("Connected triangle shells in file orientation. Bounds are rounded to nine decimal places in mm "
               "for arithmetic, with no claim of measurement accuracy. The envelope and uncertainty are supplied by the "
               "reviewer. Tessellation error, rotation, clearance, assembly fit and process qualification remain "
               "unverified. This check cannot approve a release.")


def compact(value: Decimal) -> str:
    return format(value.normalize(), 'f') if value else "0"


def calculate(rule: dict, body: dict) -> dict:
    axis = "XYZ".index(rule["axis"])
    if rule["unit"] not in ("mm", "inch"):
        raise ValueError("Unknown unit")
    factor = Decimal("25.4") if rule["unit"] == "inch" else Decimal("1")
    limit = Decimal(rule["limit"]) * factor
    error = Decimal(rule["uncertainty"]) * factor
    lower, upper = (Decimal(x[axis]) for x in body["bounds_mm"])
    if lower >= upper or error <= 0 or limit <= 0:
        raise ValueError("Invalid measurement")
    span = upper - lower
    result = "exceeds" if span - error > limit else "below" if span + error < limit else "uncertain"
    return {"span_mm": compact(span), "limit_mm": compact(limit), "uncertainty_mm": compact(error),
            "difference_mm": compact(span - limit), "outcome": result}


def verdict(bodies: list[dict]) -> str:
    return next((state for state in ("exceeds", "uncertain", "below")
                 if any(b["outcome"] == state for b in bodies)), "unsupported")


def replay(snapshot: dict, sha256: str) -> bool:
    """Verify the supplied digest and repeat the comparison from frozen Cartesian bounds."""
    try:
        data = json.dumps(snapshot, allow_nan=False, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        if snapshot["method"] != VERSION or hashlib.sha256(data.encode()).hexdigest() != sha256:
            return False
        bodies = snapshot["bodies"]
        if not bodies or snapshot["verdict"] != verdict(bodies):
            return False
        return all(calculate(snapshot["rule"], b).items() <= b.items() for b in bodies)
    except (InvalidOperation, TypeError, ValueError, IndexError, KeyError):
        return False


def unsupported(reason: str):
    return {"verdict": "unsupported", "reason": reason, "bodies": []}, None


def _measure(mesh, rule, isolate):
    import numpy as np

    from src.analysis.context import _max_analysis_faces, analysis_mesh_hash
    from src.api.routes import _build_preview_glb

    if not len(mesh.faces) or len(mesh.faces) > min(250_000, _max_analysis_faces()):
        return unsupported("The file is empty or too large for exact face highlighting.")
    if not np.isfinite(mesh.vertices).all() or not mesh.is_watertight or not mesh.is_winding_consistent:
        return unsupported("Each body must be a closed, consistently oriented shell with finite coordinates.")
    if mesh.body_count > 48:
        return unsupported("This view supports up to 48 separate closed bodies.")
    parts = mesh.split(only_watertight=False, repair=False)
    if not len(parts) or len(parts) > 48 or sum(len(part.faces) for part in parts) != len(mesh.faces):
        return unsupported("The body separation could not be verified.")
    axis = "XYZ".index(rule["axis"])
    bodies = []
    geometry = None
    for part in parts:
        if not part.is_volume or not np.isfinite(part.volume) or np.any(part.extents <= 0):
            return unsupported("Every body must enclose a positive volume.")
        bounds = part.bounds
        coords = part.triangles[:, :, axis]
        samples = []
        for end in bounds[:, axis]:
            touching = coords == end
            planar = np.flatnonzero(touching.all(axis=1))
            indices = planar if len(planar) else np.flatnonzero(touching.any(axis=1))
            samples.append(indices[:256])
        chosen = np.unique(np.concatenate(samples))
        identity = analysis_mesh_hash(part)
        body = {"id": identity, "bounds_mm": [[format(x, ".9f") for x in xyz] for xyz in bounds],
                "face_count": len(part.faces), "faces": chosen.tolist(),
                "region": part.triangles_center[chosen[-1]].tolist()}
        body.update(calculate(rule, body))
        bodies.append(body)
        if identity == isolate:
            geometry, _, _, decimated, digest = _build_preview_glb(part, "body.stl", for_analysis=True)
            if decimated or digest != identity:
                return unsupported("This preview no longer matches the recorded faces.")
    bodies.sort(key=lambda b: (tuple(map(float, b["bounds_mm"][0])), b["id"]))
    if len(set(b["id"] for b in bodies)) != len(bodies):
        return unsupported("Duplicate bodies prevent unique identification.")
    return {"verdict": verdict(bodies), "reason": None, "bodies": bodies}, geometry


async def inspect_geometry(data, suffix, units, rule, *, isolate=None):
    from fastapi import HTTPException

    from src.api.routes import _parse_mesh_async, refuse_over_memory_budget
    from src.costing.units import mesh_source_units, scale_mesh_to_mm
    from src.services import compute_budget

    name = "source" + suffix
    if suffix.lower() not in (".stl", ".obj", ".step", ".stp"):
        return unsupported("Use a STEP solid or closed STL or OBJ shells for this measurement.")
    refuse_over_memory_budget(data, name)
    try:
        async with compute_budget.hold_for_data(data, name, label="engineering check"):
            mesh, _ = await _parse_mesh_async(data, name)
            converted = scale_mesh_to_mm(mesh, mesh_source_units(name, units))
            return await compute_budget.run_within_budget(
                _measure, converted, rule, isolate, label="engineering body limits")
    except HTTPException as exc:
        if exc.status_code not in (400, 415, 422):
            raise
        return unsupported("The parser could not establish reliable closed geometry from this representation.")
    except (ValueError, InvalidOperation, IndexError):
        return unsupported("The source lacks reliable bounds for one or more bodies.")


if __name__ == "__main__":
    import argparse
    from pathlib import Path

    parser = argparse.ArgumentParser(description="Recalculate saved dimensions without loading CAD or calling a service.")
    parser.add_argument("file", type=Path)
    parser.add_argument("--sha256", required=True, help="Digest from the source record")
    args = parser.parse_args()
    try:
        receipt = json.loads(args.file.read_text(encoding="utf-8"))
        snapshot = receipt["snapshot"]
        verified = receipt["sha256"] == args.sha256 and replay(snapshot, args.sha256)
    except (KeyError, TypeError, OSError, ValueError):
        raise SystemExit("The calculation file is unavailable or has an invalid format.") from None
    if not verified:
        parser.exit(1, "No matching, supported calculation could be reproduced.\n")
    print("Arithmetic reproduced from recorded bounds only.", len(snapshot["bodies"]), "bodies.", snapshot["verdict"])
