"""Expose a part estimate only with the route and lot that produced it."""

from __future__ import annotations

import math
import re
from collections import Counter

from src.analysis.models import AnalysisResult, Issue, Severity
from src.analysis.serialization import serialize_issue
from src.costing.route_scope import omissions

_COLUMNS = (
    "process",
    "material",
    "quantity",
    "unit_cost_usd",
    "fixed_cost_usd",
    "variable_cost_usd",
    "est_error_band_pct",
    "dfm_verdict",
    "lead_time",
)
_SCOPE = (
    "grade",
    "material_class",
    "tolerance_class",
    "machine_envelope",
    "included",
    "required",
    "rate_sha256",
    "uncertainty_pct",
)


def _finding(issue: Issue) -> dict:
    # A design can occur at several positions. Only portable measurements belong
    # on it. Mesh indices and coordinates belong to the representative instance.
    value = serialize_issue(issue, max_faces=0)
    return {
        key: value[key]
        for key in (
            "code",
            "message",
            "severity",
            "fix_suggestion",
            "measured_value",
            "required_value",
            "measurement_unit",
            "citation",
        )
        if key in value
    }


def findings(issues: list[Issue]) -> dict:
    rank = {Severity.ERROR: 0, Severity.WARNING: 1, Severity.INFO: 2}
    ordered = sorted(issues, key=lambda issue: rank.get(issue.severity, 3))
    return {"issue_count": len(ordered), "top_issues": [_finding(issue) for issue in ordered[:5]]}


def priced_routes(report: dict, result: AnalysisResult, quantity: int, material: str, *, declared: bool) -> dict:
    """Keep the engine's choice. An excluded first choice requires a new decision."""
    decision = report.get("decision") or {}
    chosen = decision.get("make_now_process")
    scores = {entry.process.value: entry for entry in result.process_scores}
    part_blocked = any(issue.severity == Severity.ERROR for issue in result.universal_issues)
    withheld = []
    estimates = []
    review = None
    rows = report.get("estimates") or []
    by_process = Counter(row["process"] for row in rows)
    for row in rows:
        process = row["process"]
        score = scores.get(process)
        scope = row.get("operation_scope") or {}
        reasons = omissions(row)
        if not isinstance(scope, dict) or not scope:
            reasons.append("operation_scope")
        else:
            if not isinstance(scope.get("sources"), dict) or not scope.get("included"):
                reasons.append("operation_scope")
            if scope.get("material_class") != material:
                reasons.append("material")
            if not scope.get("grade") or scope["grade"] != row.get("material"):
                reasons.append("grade")
            if not re.fullmatch(r"[0-9a-f]{64}", str(scope.get("rate_sha256"))):
                reasons.append("rate_card")
        if process == chosen and row.get("material") != decision.get("make_now_material"):
            reasons.append("grade")
        if by_process[process] > 1:
            reasons.append("duplicate")
        if row.get("quantity") != quantity:
            reasons.append("quantity")
        if (
            part_blocked
            or score is None
            or score.verdict not in ("pass", "issues")
            or any(issue.severity == Severity.ERROR for issue in score.issues)
            or row.get("dfm_ready") is not True
            or row.get("dfm_verdict") not in ("pass", "issues")
        ):
            reasons.append("dfm")
        if row.get("spec_excluded"):
            reasons.append("specification")
        if row.get("environment_excluded"):
            reasons.append("environment")
        unit = row.get("unit_cost_usd")
        if type(unit) not in (int, float) or not math.isfinite(unit) or unit <= 0:
            reasons.append("price")
        if reasons or score is None:
            withheld.append({"process": process, "reasons": list(dict.fromkeys(reasons))})
            continue
        estimates.append({key: row.get(key) for key in _COLUMNS})
        if process == chosen:
            issues = [*result.universal_issues, *score.issues]
            clean = score.verdict == row.get("dfm_verdict") == "pass"
            review = {
                **{key: scope.get(key) for key in _SCOPE},
                "process": process,
                "sources": {**scope["sources"], "material_class": "declared" if declared else "default"},
                "verdict": "pass"
                if clean and not any(i.severity == Severity.WARNING for i in issues)
                else "issues",
                **findings(issues),
            }

    summary = {"cost_quantity": quantity, "estimates": estimates, "withheld_routes": withheld}
    if review is None or report.get("status") != "OK":
        return {
            **summary,
            "status": "ROUTE_WITHHELD",
            "reason": "No selected route has a complete estimate for this material and lot. Review the excluded routes.",
        }
    allowed = {row["process"]: row for row in estimates}
    tooling = decision.get("tooling_process")
    recommendation = {
        q: pick
        for q, pick in (decision.get("recommendation") or {}).items()
        if str(q) == str(quantity)
        and (row := allowed.get(pick.get("process")))
        and row["material"] == pick.get("material")
        and row["unit_cost_usd"] == pick.get("unit_cost_usd")
    }
    return {
        **summary,
        "status": "OK",
        "route_review": review,
        "make_now_process": chosen,
        "make_now_material": decision.get("make_now_material"),
        "tooling_process": tooling if tooling in allowed else None,
        "crossover_qty": decision.get("crossover_qty") if tooling in allowed else None,
        "recommendation": recommendation,
    }
