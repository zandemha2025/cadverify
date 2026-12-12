"""Response → palette view model: what the task pane shows, in plain words.

Pure; unit-tested in CI. Mirrors the backend response contract
(/api/v1/validate + /validate/cost) and never invents a field the response
did not carry.
"""

from __future__ import annotations

import math
import re

_SEVERITY_ORDER = {"ERROR": 0, "WARNING": 1, "INFO": 2}


def _errors(issues):
    return any(str(issue.get("severity")).upper() == "ERROR" for issue in issues or [])


def _whole_part_blocked(validation):
    return validation.get("overall_verdict") == "fail" or _errors(validation.get("universal_issues"))


def _blocked(score):
    return score.get("verdict") == "fail" or _errors(score.get("issues"))


def verdict_line(validation: dict) -> str:
    if _whole_part_blocked(validation):
        return "Issues to fix before comparing prices. Review the whole part."
    scores = validation.get("process_scores") or []
    blocked = sum(_blocked(score) for score in scores)
    if blocked:
        return f"Blocking findings for {blocked} of {len(scores)} processes. Review the remaining routes separately."
    return "Review the manufacturing checks for each process."


def _comparable(validation):
    if _whole_part_blocked(validation):
        return set()
    checked, blocked = set(), set()
    for score in validation.get("process_scores") or []:
        name = score.get("process")
        if not name:
            continue
        if score.get("verdict") in ("pass", "issues") and not _blocked(score):
            checked.add(name)
        else:
            blocked.add(name)
    return checked - blocked


def _process_words(process: str) -> str:
    return (process or "").replace("_", " ").strip()


def top_issues(validation: dict, limit: int = 8) -> list[dict]:
    """Universal + per-process issues, most severe first, plain-words rows."""
    rows: list[dict] = []
    for issue in (validation or {}).get("universal_issues") or []:
        rows.append(_issue_row(issue, scope="whole part"))
    for score in (validation or {}).get("process_scores") or []:
        for issue in score.get("issues") or []:
            rows.append(_issue_row(issue, scope=_process_words(score.get("process"))))
    rows.sort(key=lambda r: (_SEVERITY_ORDER.get(r["severity"], 9), r["where"]))
    return rows[:limit]


def _issue_row(issue: dict, scope: str) -> dict:
    return {
        "severity": (issue.get("severity") or "INFO").upper(),
        "where": scope,
        "code": issue.get("code") or "",
        "message": issue.get("message") or "",
        "fix": issue.get("fix_suggestion") or "",
    }


def cost_rows(cost: dict, validation: dict | None = None) -> list[dict]:
    """One row per process×quantity, cheapest first, with the honesty band."""
    rows = []
    checked = _comparable(validation) if validation is not None else None
    for est in (cost or {}).get("estimates") or []:
        amount = est.get("unit_cost_usd")
        if type(amount) not in (int, float) or not math.isfinite(amount) or amount < 0:
            continue
        if checked is not None and (
            est.get("process") not in checked
            or est.get("dfm_ready") is not True
            or est.get("dfm_verdict") not in ("pass", "issues")
            or est.get("dfm_blockers")
            or est.get("dfm_blocker_details")
        ):
            continue
        if (
            est.get("route_complete", True) is not True
            or est.get("missing_operations")
            or est.get("finish_machining_excluded")
            or est.get("spec_excluded")
            or est.get("environment_excluded")
        ):
            continue
        confidence = est.get("confidence") or {}
        rows.append(
            {
                "process": _process_words(est.get("process")),
                "qty": est.get("quantity"),
                "unit_cost_usd": est.get("unit_cost_usd"),
                "band_low": confidence.get("low_usd"),
                "band_high": confidence.get("high_usd"),
                "validated": confidence.get("validated") is True,
                "lead_time": est.get("lead_time"),
            }
        )
    rows.sort(key=lambda r: (r.get("unit_cost_usd") is None, r.get("unit_cost_usd") or 0.0))
    return rows


def recommendation(cost: dict) -> str | None:
    d = (cost or {}).get("decision") or {}
    summary = d.get("summary")
    return summary if isinstance(summary, str) else None


def deep_link(web_origin: str, cost: dict) -> str | None:
    record = ((cost or {}).get("saved") or {}).get("id")
    if not isinstance(record, str) or not re.fullmatch(r"[0-9A-HJKMNP-TV-Z]{26}", record):
        return None
    return web_origin.rstrip("/") + "/app/parts/records/" + record


def geometry_line(validation: dict) -> str:
    g = (validation or {}).get("geometry") or {}
    bbox = g.get("bounding_box_mm") or []
    if len(bbox) == 3:
        return f"{bbox[0]:.1f} × {bbox[1]:.1f} × {bbox[2]:.1f} mm envelope · {g.get('faces', 0):,} faces"
    return ""


def build(origin: str, validation: dict, cost: dict) -> dict:
    """The whole palette payload."""
    rows = cost_rows(cost, validation)
    withheld = len(cost.get("estimates") or []) - len(rows)
    return {
        "verdict": verdict_line(validation),
        "geometry": geometry_line(validation),
        "issues": top_issues(validation),
        "costs": rows,
        "withheld": withheld,
        "recommendation": recommendation(cost) if rows and not withheld else None,
        "deep_link": deep_link(origin, cost),
    }
