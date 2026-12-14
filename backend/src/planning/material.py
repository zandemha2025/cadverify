"""Review coverage for each independent list on the planned run day, using invented data only."""

from .common import unique


def _assess(row, site, scope, uses, scoped):
    """Return the decision reason, covered IDs and any unresolved finding."""
    if row["site"] != site["site"]:
        return "Different facility", set(), False
    for field in ("lot", "edition", "formulation", "colorant", "operation"):
        if row.get(field) != scope.get(field):
            return "Different " + field, set(), False
    if scope.get("market") and row.get("market") != scope["market"]:
        return "Different market", set(), False
    if row.get("market") and row["market"] not in uses.values():
        return "Different market", set(), False
    # A pass under a new reference cannot adjudicate an existing adverse finding.
    if row.get("result") == "fail":
        return "Unresolved failure", set(), True
    if row.get("review_day", 0) > site["run_day"]:
        return "Review after run", set(), False
    if row["expires"] < site["run_day"]:
        return "Expired before run", set(), False
    if not row.get("reviewed") or row.get("result") != "pass":
        return "No reviewed pass", set(), False
    if not scoped:
        return "Illustrative lot only", set(), False
    for field in ("issuer", "method", "reviewer", "review_day", "applies_to"):
        if field not in row or row[field] in (None, "", []):
            return "Missing " + field.replace("_", " "), set(), False
    targets = set(row["applies_to"])
    if not targets.issubset(uses):
        return "Unknown use", set(), False
    covered = {key for key in targets if not row.get("market") or uses[key] == row["market"]}
    if not covered:
        return "Different market", set(), False
    return "Counted for review", covered, False


def material_review(case, site):
    scope = case["applicability"]
    reports = case["evidence"]
    required = set(scope["required"])
    uses = {row["id"]: row["market"] for row in case["uses"]}
    _, conflicts = unique(reports, "reference")
    disputed = set(conflicts)
    summaries = {}
    findings: list[dict] = [{} for _ in reports]
    missing = []
    for name in ("MRSL", "RSL"):
        rows = [(i, row) for i, row in enumerate(reports) if row["list"] == name]
        scoped = any(scope.get(k) for k in ("formulation", "colorant", "operation", "market")) or any(
            "applies_to" in row or row.get("market") for _, row in rows
        )
        covered = set()
        adverse = False
        illustrated = False
        for index, row in rows:
            reason, ids, failed = _assess(row, site, scope, uses, scoped)
            if row["reference"] in disputed:
                reason, ids, failed = "Conflicting reference", set(), True
            covered.update(ids)
            adverse |= failed
            illustrated |= reason == "Illustrative lot only"
            findings[index] = {"reason": reason, "uses": len(ids)}
        exemption = (scope.get("exemptions", {}).get(name) or {}) if name not in required else {}
        exempt = bool(exemption.get("reason") and exemption.get("reviewer"))
        uncovered = sorted(uses.keys() - covered) if scoped and not exempt else []
        hold = (
            scope.get("lot") is None
            or scope.get("edition") is None
            or adverse
            or not exempt
            and (name not in required or bool(uncovered) or not (illustrated or covered))
        )
        if hold:
            missing.append(name)
        summaries[name] = {
            "hold": hold,
            "required": len(uses) if scoped and not exempt else None,
            "covered": len(covered) if scoped and not exempt else None,
            "uncovered": uncovered,
            "exemption": exemption,
            "adverse": adverse,
        }
    return missing, summaries, findings
