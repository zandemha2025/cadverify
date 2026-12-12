"""Manufacturing operations that must be priced before comparing finished parts."""
from __future__ import annotations

import hashlib
import json
import math


_BASE = ("material", "amortized_fixed", "machine", "labor")
_POWDER = ("plate_removal", "support_removal", "stress_relief")
_NEAR_NET = ("tooling", "finish_machining")
EXTRA = {
    "fdm": (), "sla": (), "dlp": (), "sls": (), "mjf": (), "sheet_metal": (),
    "cnc_3axis": (), "cnc_5axis": (), "cnc_turning": (), "wire_edm": (),
    "injection_molding": ("tooling",), "die_casting": ("tooling",),
    "dmls": _POWDER, "slm": _POWDER, "ebm": _POWDER, "binder_jetting": ("sinter",),
    "ded": ("finish_machining",), "waam": ("finish_machining",),
    "investment_casting": _NEAR_NET, "sand_casting": _NEAR_NET,
    "forging": _NEAR_NET,
}


def process_family(process: str) -> str | None:
    if process in ("cnc_3axis", "cnc_5axis", "cnc_turning"):
        return "cnc"
    if process in {"sls", "fdm", "sla", "dlp", "mjf", "dmls", "slm", "ebm", "binder_jetting", "ded", "waam"}:
        return "additive"
    return process if process == "injection_molding" else None


def missing_operations(scope: dict, lines: dict) -> list[str]:
    return [name for name in scope["required"] if (
        type(lines.get(name)) not in (int, float) or not math.isfinite(lines[name]) or lines[name] < 0)]


def mark(estimate, extras=()):
    scope = estimate.operation_scope
    scope["required"] = list(dict.fromkeys([*scope["required"], *extras]))
    scope["included"] = sorted(estimate.line_items)
    estimate.missing_operations = missing_operations(scope, estimate.line_items)
    estimate.route_complete = not estimate.missing_operations


def bind(estimate, rates, process, drivers, material_class, tolerance, machine, observed, *, setup=None):
    try:
        envelope = (machine or {}).get("build_env_mm") or rates.build_env(process)
    except KeyError:
        envelope = None
    card = json.dumps(rates.data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    estimate.operation_scope = {
        "output": "near_net_blank" if estimate.finish_excluded else "finished_part",
        "required": [*_BASE, *EXTRA[estimate.process]],
        "feature": {"bbox_mm": list(drivers.bbox_mm), "area_cm2": drivers.surface_area_cm2,
                    "volume_cm3": drivers.volume_cm3, "face_count": drivers.face_count},
        "material_class": material_class, "grade": estimate.material, "tolerance_class": tolerance,
        "machine_envelope": " × ".join(f"{v:g}" for v in envelope) + " mm" if envelope else "missing",
        "rate_sha256": hashlib.sha256(card).hexdigest(),
        "uncertainty_pct": estimate.est_error_band_pct,
        "sources": {"feature": "measured", "material_class": "reference", "grade": "reference",
                    "tolerance_class": "measured" if observed else "reference",
                    "machine_envelope": "declared" if machine and machine.get("build_env_mm")
                    else "reference" if envelope else "missing",
                    "rate": "declared" if rates.user_keys or rates.shop_keys else "reference",
                    "uncertainty": "inferred"},
    }
    if setup is not None:
        estimate.operation_scope["setup"] = setup
        sources = estimate.operation_scope["sources"]
        sources["setup_count"] = "inferred"
        for key in ("setup_hr", "nre_hr", "fai_hr"):
            dotted = f"{key}.{process.name}"
            sources[key] = ("missing" if setup[key] is None else
                            "declared" if dotted in rates.user_keys or dotted in rates.shop_keys else "reference")
    # Keep the configured operations in the register even if a saved price
    # subsequently loses a line. A disabled option adds no requirement.
    configured = ("nre", "inspection", "consumables", "finishing", "blank_outside", "tolerance")
    mark(estimate, (key for key in configured if key in estimate.line_items))


def omissions(row: dict) -> list[str]:
    declared = row.get("missing_operations") or []
    if not isinstance(declared, list) or not all(isinstance(name, str) for name in declared):
        return ["operation_scope"]
    missing: list[str] = list(declared)
    scope = row.get("operation_scope")
    if "operation_scope" in row:
        required = scope.get("required") if isinstance(scope, dict) else None
        if (not isinstance(scope, dict) or not isinstance(required, list) or not required
                or not all(isinstance(name, str) for name in required)
                or not isinstance(row.get("line_items"), dict)):
            missing.append("operation_scope")
        else:
            # Modern records must still cover the process if both a line and
            # the corresponding entry in the stored operation list disappeared.
            process = row.get("process")
            if "output" in scope or "rate_sha256" in scope:
                if not isinstance(process, str) or process not in EXTRA:
                    missing.append("operation_scope")
                else:
                    required = [*required, *_BASE, *EXTRA[process]]
                if scope.get("output") != "finished_part":
                    missing.append("finish_machining" if scope.get("output") == "near_net_blank" else "operation_scope")
            missing.extend(missing_operations({"required": required}, row["line_items"]))
    if row.get("finish_machining_excluded"):
        missing.append("finish_machining")
    if not missing and row.get("route_complete", True) is not True:
        missing.append("unspecified")
    return list(dict.fromkeys(missing))


def complete(row) -> bool:
    """Legacy rows can lack an operation register. Honor every explicit exclusion."""
    if isinstance(row, dict):
        return not omissions(row)
    return (getattr(row, "route_complete", True) is True and not getattr(row, "missing_operations", None)
            and not getattr(row, "finish_excluded", None))


def eligible_pick(result: dict, pick: dict, quantity) -> bool:
    def eligible(row):
        return complete(row) and not row.get("spec_excluded") and not row.get("environment_excluded")

    if not eligible(pick):
        return False
    return all(eligible(row) for row in result.get("estimates") or []
               if row.get("process") == pick.get("process") and row.get("quantity") == quantity)


def exportable(result):
    """Preserve incomplete routes as exclusions, never a finished-price total."""
    rows = result.get("estimates") or []
    excluded = [e for e in rows if not complete(e)]
    if not excluded:
        return result
    copy = {**result, "estimates": [e for e in rows if complete(e)], "incomplete_routes": [
        {"process": e.get("process"), "quantity": e.get("quantity"),
         "missing_operations": omissions(e)} for e in excluded]}
    dec = result.get("decision") or {}
    if any(not str(q).isdigit() or not eligible_pick(result, pick, int(q))
           for q, pick in (dec.get("recommendation") or {}).items()):
        copy["decision"] = None
    return copy
