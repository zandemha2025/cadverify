"""Bind fictional extracts and lot observations to one noncritical occurrence."""

from .common import digest

USE_ID = ("org", "part", "revision", "site", "program", "equipment", "occurrence", "variant")


def fingerprints(case):
    scope = case.get("scope", {})
    targets = [
        {key: use.get(key) for key in (*USE_ID, "geometry", "duty", "criticality")}
        for use in case["usages"]
        if use["duty"] == scope.get("duty")
        and use["criticality"] == "noncritical"
        and use.get("match") == "id"
        and use["revision"] == case.get("baseline", {}).get("drawing")
    ]
    target = targets[0] if len(targets) == 1 else None
    use = digest(target) if target else None
    baseline = digest(
        {
            "use": use,
            "scope": scope,
            "requirements": case.get("baseline"),
            "plant_requirements": {
                key: case.get(key) for key in ("commodity", "item", "operation", "material", "size_mm")
            },
        }
    )
    return target, use, baseline


def pin_sample(case):
    """Called only while building invented examples. Editing or importing never reissues these records."""
    _, use, baseline = fingerprints(case)
    case["source"]["use_sha256"] = use
    if case.get("evidence"):
        case["evidence"]["baseline_sha256"] = baseline


def source_issues(case, inventory, use, require_match):
    source = case.get("source", {})
    if source is None:
        return ["No independent source record supplied."]
    cost = case.get("cost", {})
    wrong = []
    # The basic starter compares assumptions only. A site-scoped reconciliation
    # needs independent control totals even if a column disappears in a new extract.
    fields = ("total_cents",) if "total_cents" in source else ()
    if require_match and (case.get("evidence") or case.get("item") or case.get("baseline", {}).get("checks")):
        fields = ("opening_units", "closing_units", "movement_count", "currency", "total_cents")
    missing = [k.replace("_", " ") for k in fields if source.get(k) is None]
    if missing:
        wrong.append("The source is missing " + ", ".join(missing) + ".")
    if require_match and (not use or source.get("use_sha256") != use):
        wrong.append(
            "The source cannot be tied to this exact use. Check the equipment, occurrence and revision."
        )
    if source.get("revision") != case.get("baseline", {}).get("drawing"):
        wrong.append("The source drawing revision differs.")
    if source.get("unit") != "each" or source.get("quantity") != cost.get("quantity"):
        wrong.append("The source unit or quantity differs.")
    if source.get("currency", cost.get("currency")) != cost.get("currency"):
        wrong.append("The source currency differs.")
    if source.get("total_cents") is not None and source["total_cents"] != cost.get("baseline_cents"):
        wrong.append("The source lot total differs from the baseline.")
    for field, observed, label in [
        ("movement_count", "movement_count", "Movement count"),
        ("opening_units", "opening", "Opening pieces"),
        ("closing_units", "end_balance", "Closing pieces"),
    ]:
        if field in source and source[field] != inventory[observed]:
            wrong.append(f"{label} mismatch against the source extract.")
    return wrong


def lot_issues(case, candidates, observations, baseline, in_scope):
    evidence = case.get("evidence") or {}
    required = case.get("baseline", {})
    if not evidence:
        return ["No lot certificate supplied."]
    errors = []
    required_fields = (
        "tolerance_um", "inspection", "lot", "prepared_by", "grade", "form",
        "instructions", "specification", "bom",
    )
    if any(required.get(field) is None for field in required_fields):
        errors.append("The drawing baseline is incomplete.")
    if not in_scope:
        errors.append("The intended use is outside the exercise.")
    if evidence.get("baseline_sha256") != baseline:
        errors.append("The certificate belongs to a different use or drawing baseline.")
    if not observations:
        errors.append("The drawing has no inspection criteria.")
    if not evidence.get("accepted") or evidence.get("reviewer") == required.get("prepared_by"):
        errors.append("An independent lot review is missing.")
    if not evidence.get("issuer") or evidence.get("site") not in {
        row["site"] for row in case["plants"] if row["name"] in candidates
    }:
        errors.append("The issuer or facility is outside the selected scope.")
    if evidence.get("expires", -1) < (case.get("release_day") or case["review_day"]):
        errors.append("The certificate expires before the decision date.")
    for key in ("lot", "inspection", "grade", "form", "specification", "heat_treatment", "tests"):
        if evidence.get(key) != required.get(key):
            errors.append("Certificate mismatch in " + key.replace("_", " ") + ".")
    unexpected = {r["id"] for r in evidence.get("checks", [])} - {r["id"] for r in observations}
    for key in sorted(unexpected):
        errors.append("Unmapped inspection result for " + key + ".")
    if any(row["status"] != "matched" for row in observations):
        errors.append("One or more required measurements do not match.")
    return errors
