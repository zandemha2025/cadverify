"""Match synthetic family demand to paired uses and independently check the weekly ramp."""

from collections import Counter, defaultdict

from .common import unique


def demand(case):
    due = Counter()
    if not case.get("demand"):
        return {"demand_by_size": {}, "demand_conflicts": []}, due
    uses, conflicts = unique(case["uses"])
    rows, duplicates = unique(case.get("demand", ()))
    invalid = set(conflicts + duplicates)
    pairs = Counter()
    pieces = defaultdict(Counter)
    for rid, row in rows.items():
        use = uses.get(row["use_id"])
        if (
            not use
            or row["use_id"] in conflicts
            or row["site"] != case["facility"]["site"]
            or row["unit"] != use["unit"]
            or rid in invalid
        ):
            invalid.add(rid)
            continue
        if row["unit"] == "pair":
            pairs[use["size"]] += row["quantity"]
            due[row["week"]] += row["quantity"]
        elif use.get("pieces_per_pair") != 2:
            invalid.add(rid)
        else:
            key = tuple(
                use.get(k)
                for k in (
                    "size",
                    "size_system",
                    "style",
                    "season",
                    "width",
                    "market",
                    "colorway",
                    "component",
                    "fixture",
                    "fixture_revision",
                    "revision",
                    "intent",
                )
            )
            pieces[(*key, row["week"])][use["side"]] += row["quantity"]
    for identity, sides in pieces.items():
        if sides["L"] != sides["R"]:
            invalid.add("unmatched pieces")
        matched = min(sides["L"], sides["R"])
        pairs[identity[0]] += matched
        due[identity[-1]] += matched
    if rows and dict(pairs) != case["accepted_pairs"]:
        invalid.add("demand differs from paired order")
    return {"demand_by_size": dict(pairs), "demand_conflicts": sorted(invalid)}, due


def _first_gap(outputs, due):
    accepted = required = 0
    completed = {row["week"]: row["accepted"] for row in outputs}
    for week in sorted(completed.keys() | due.keys()):
        accepted += completed.get(week, 0)
        required += due.get(week, 0)
        if accepted < required:
            return {"week": week, "due": required, "accepted": accepted, "short": required - accepted}
    return None


def ramp(weeks, target, due):
    if not weeks and not due:
        return None
    records, conflicts = unique(weeks, "week")
    outputs = []
    accepted = planned = 0
    for week, item in sorted(records.items()):
        starts = item["starts"]
        capacity = item["available_minutes"] * item["starts_per_hour"] // 60
        first = starts * item["first_pass_bps"] // 10000
        if first + item["scrap"] + item["rework"] != starts or item["recovered"] > item["rework"]:
            raise ValueError("Reconcile first-pass pairs, rework and scrap for each week.")
        good = min(first + item["recovered"], item["left"], item["right"])
        planned += starts
        accepted += good
        outputs.append(
            {
                "week": week,
                "capacity": capacity,
                "first_pass": first,
                "accepted": good,
                "short_starts": max(0, starts - capacity),
                "scrap": item["scrap"],
                "rework": item["rework"],
            }
        )
    gap = _first_gap(outputs, due)
    return {
        "weeks": outputs,
        "accepted_pairs": accepted,
        "planned_starts": planned,
        "conflicts": conflicts,
        **({"first_gap": gap} if gap else {}),
        **({"missing_demand": True} if not due else {}),
        "hold": bool(not due or gap or conflicts or accepted < target or any(r["short_starts"] for r in outputs)),
    }


def process_gaps(case):
    trial = case.get("process_trial")
    if not trial:
        return ["Independent process study missing."]
    low, high = trial["density_range"]
    checks = {
        "Material density outside proposed range.": not low <= trial["density_kg_m3"] <= high,
        "Site lacks supporting trials.": trial["site"] != case["facility"]["site"] or not trial["supporting_runs"],
        "Inspection missing or failed.": trial.get("inspection") != "pass",
        "Processing steps incomplete.": not trial["stages_min"] or not trial.get("conditioning"),
    }
    return [msg for msg, missing in checks.items() if missing] + ["Independent blind engineering review required."]
