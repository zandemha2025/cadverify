"""Price projections for saved reports. The archived engine result stays intact."""
from __future__ import annotations


def omissions(row: dict) -> list[str]:
    """Older engine records mark blanks directly, before an operation register."""
    declared = row.get("missing_operations") or []
    if not isinstance(declared, list) or not all(isinstance(key, str) for key in declared):
        return ["operation_scope"]
    missing = list(declared)
    scope = row.get("operation_scope")
    blank = isinstance(scope, dict) and scope.get("output") == "near_net_blank"
    if (blank or row.get("finish_machining_excluded")) and "finish_machining" not in missing:
        missing.append("finish_machining")
    if not missing and row.get("route_complete", True) is not True:
        missing.append("unspecified")
    return missing


def excluded_from_price(row: dict) -> list[str]:
    reasons = omissions(row)
    if row.get("spec_excluded"):
        reasons.append("specification")
    if row.get("environment_excluded"):
        reasons.append("environment")
    return reasons


def eligible(row: dict) -> bool:
    """Only scope eligibility. Numerical checks and design readiness are separate."""
    return isinstance(row, dict) and not excluded_from_price(row)


def is_outside_twin(price: dict) -> bool:
    # make_vs_buy keeps one owned-machine estimate. The job shop's price
    # for that same process exists only in options and the selected pick.
    return price.get("same_process") is True or price.get("same_process_outside") is True


def _applies(row: dict, pick: dict, quantity) -> bool:
    return (is_outside_twin(row) == is_outside_twin(pick)
            and row.get("process") == pick.get("process")
            and str(row.get("quantity")) == str(quantity)
            and (not pick.get("material") or not row.get("material")
                 or row["material"] == pick["material"]))


def _denied_selections(decision):
    """A saved report may carry a restriction only on its selected price."""
    def mapping(name):
        rows = decision.get(name)
        return {str(q): row for q, row in rows.items() if isinstance(row, dict)} if isinstance(rows, dict) else {}

    picks = mapping("recommendation")
    for group in (picks, mapping("if_redesigned")):
        for q, pick in group.items():
            if not eligible(pick):
                yield q, pick
    for q, pair in mapping("options").items():
        for key in ("in_house", "outside"):
            option = pair.get(key)
            if isinstance(option, dict) and not eligible(option):
                yield q, option


def scoped_estimates(result: dict) -> list[dict]:
    """Carry conflicting flags onto matching estimates without changing the archive."""
    rows = [e for e in result.get("estimates") or [] if isinstance(e, dict)]
    decision = result.get("decision")
    if not isinstance(decision, dict):
        return rows
    for q, pick in _denied_selections(decision):
        for i, row in enumerate(rows):
            if not _applies(row, pick, q):
                continue
            flagged = dict(row)
            for key in ("spec_excluded", "environment_excluded", "finish_machining_excluded"):
                if pick.get(key):
                    flagged[key] = pick[key]
            if missing := omissions(pick):
                flagged.update(route_complete=False, missing_operations=list(dict.fromkeys([*omissions(row), *missing])))
            rows[i] = flagged
    return rows


def _blocked_prices(result: dict) -> list[dict]:
    blocked = [e for e in scoped_estimates(result) if not eligible(e)]
    # A rejected side might have no estimate, especially the job shop's
    # offer for a process priced on the buyer's own machine.
    decision = result.get("decision")
    if isinstance(decision, dict):
        blocked.extend({**pick, "quantity": q} for q, pick in _denied_selections(decision))
    return blocked


def _supported(pick, quantity, blocked) -> bool:
    return eligible(pick) and not any(_applies(e, pick, quantity) for e in blocked)


def eligible_pick(result: dict, pick: dict, quantity) -> bool:
    """Apply exclusions to one side at the exact lot. Check its amount separately."""
    return _supported(pick, quantity, _blocked_prices(result))


def display_decision(result: dict) -> dict | None:
    """Keep supported lots and withhold conclusions that used an excluded route."""
    dec = result.get("decision")
    if not isinstance(dec, dict):
        return None
    blocked = _blocked_prices(result)
    if any(dec.get(key) and not isinstance(dec[key], dict) for key in ("recommendation", "if_redesigned", "options")):
        return None
    recommendations = dec.get("recommendation") or {}
    alternatives = dec.get("if_redesigned") or {}
    options = dec.get("options") or {}

    def supported(pick, quantity):
        return _supported(pick, quantity, blocked)

    invalid = {q for q, pick in recommendations.items() if pick and not supported(pick, q)}
    if invalid and not any(pick for q, pick in recommendations.items() if q not in invalid):
        return None
    held = {str(q) for q in invalid}
    bad_alts = {q for q, pick in alternatives.items()
                if pick and (str(q) in held or not supported(pick, q))}
    bad_options = {q for q, pair in options.items() if pair and (
        not isinstance(pair, dict) or str(q) in held or any(pair.get(key) and not supported(pair[key], q) for key in ("in_house", "outside")))}
    first = min((int(q) for q in recommendations if str(q).isdigit()), default=None)
    make = dec.get("make_now_process")
    tool = dec.get("tooling_process")
    make_held = str(first) in held or bool(make and any(
        e.get("process") == make and (first is None or str(e.get("quantity")) == str(first))
        and (not dec.get("make_now_material") or not e.get("material")
             or e["material"] == dec["make_now_material"]) for e in blocked))
    tool_held = bool(tool and (any(e.get("process") == tool for e in blocked)
                               or any(isinstance(alternatives[q], dict) and alternatives[q].get("process") == tool
                                      for q in bad_alts)))
    if not (make_held or tool_held or invalid or bad_alts or bad_options):
        return dec
    out = {**dec, "note": None, "crossover_qty": None}
    if make_held:
        out.update(make_now_process=None, make_now_material=None)
    if tool_held:
        out.update(tooling_process=None, tooling_dfm_ready=False)
    for name, items, unsafe in (("recommendation", recommendations, invalid),
                                ("if_redesigned", alternatives, bad_alts), ("options", options, bad_options)):
        if unsafe:
            out[name] = {q: None if q in unsafe else value for q, value in items.items()}
    return out


def saved_detail(result: dict) -> dict:
    """Keep private diagnostics, with the same price holds as the comparison."""
    view = dict(result)
    if "decision" in result:
        view["decision"] = display_decision(result)
    if isinstance(result.get("estimates"), list):
        rows = scoped_estimates(result)
        for i, row in enumerate(rows):
            if missing := omissions(row):
                rows[i] = {**row, "route_complete": False, "missing_operations": missing}
        view["estimates"] = rows
    return view


def priced_result(result: dict) -> dict:
    """Keep exclusion reasons alongside the remaining comparable prices."""
    rows = scoped_estimates(result)
    blocked = [e for e in rows if not eligible(e)]
    decision = display_decision(result)
    if not blocked and decision is result.get("decision"):
        return result
    out = {**result, "decision": decision}
    if blocked:
        out["estimates"] = [e for e in rows if eligible(e)]
        out["incomplete_routes"] = [
            {"process": e.get("process"), "quantity": e.get("quantity"),
             "missing_operations": omissions(e), "exclusions": excluded_from_price(e)}
            for e in blocked
        ]
    return out
