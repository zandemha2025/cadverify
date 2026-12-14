"""Capacity, concentration and financial comparisons. No commitments or postings."""

from collections import Counter, defaultdict
from decimal import Decimal
from graphlib import CycleError, TopologicalSorter

from .common import unique
from .finance import cash_hold, finance, spend_basis
from .ledger import ledger
from .schedule import simulate


def _dated_flow_gap(cash, assigned):
    """A single dated total cannot be prorated across a different set of jobs."""
    if not cash.get("flows"):
        return None
    covered = set(cash.get("flow_orders") or cash.get("annual_benefit_cents", {}))
    funded = set(assigned)
    if covered == funded:
        return None
    return {"unassigned": sorted(covered - funded), "uncovered": sorted(funded - covered)}


def _dated_candidate_gap(cash, count, *, candidate=None, allocations=()):
    """Alternatives can cover identical orders while requiring different operating costs."""
    expected = cash.get("flow_candidate")
    if not cash.get("flows") or (expected is None and (not cash.get("selected") or count < 2)):
        return None
    actual = candidate or cash.get("selected")
    if actual is None:
        # Without a selection the portfolio pools orders across qualifying candidates.
        funded = [row["id"] for row in allocations if row["orders"] or count == 1]
        actual = funded[0] if len(funded) == 1 else None
    if actual != expected:
        return {"expected": expected, "actual": actual}
    return None


def _cash_result(cash, assigned, conflicts, option=None, *, hold=None, candidate_gap=None):
    orders = cash.get("annual_benefit_cents", {})
    costs = [cash.get("annual_costs_cents"), *cash.get("annual_extras", {}).values()]
    initial = [cash.get("capital_cents"), *cash.get("initial_extras", {}).values()]
    if option:
        annual = option.get("annual_extras", {})
        fixed = option.get("initial_extras", {})
        costs.extend(annual.values())
        initial.extend(fixed.values())
        if {"maintenance", "staffing", "energy", "ramp", "floor", "lost_use"} - annual.keys():
            costs.append(None)
        if {"installation", "training", "working_capital", "purchase"} - fixed.keys():
            initial.append(None)
    unknown = sorted(key for key in assigned if orders.get(key) is None)
    gross = None if hold or unknown or conflicts else sum(orders[key] for key in assigned)
    annual_cost = None if hold or None in costs else sum(costs)
    net = None if gross is None or annual_cost is None else gross - annual_cost
    investment = None if hold or None in initial else sum(initial)
    payback = investment / net if investment is not None and net is not None and net > 0 else None
    if payback is not None and payback.is_integer():
        payback = int(payback)
    rate = cash.get("discount_bps")
    flows = cash.get("flows", [])
    years = cash.get("horizon_years")
    if years and flows:
        raise ValueError("Choose either annual or dated cash flows.")
    if years and net is not None:
        flows = [{"day": 365 * year, "cents": net} for year in range(1, years + 1)]
    gap = _dated_flow_gap(cash, assigned)
    npv = None
    covered = bool(assigned and not candidate_gap and flows and not gap)
    if covered and rate is not None and investment is not None and net is not None:
        npv = round(
            sum(
                Decimal(flow["cents"]) / (1 + Decimal(rate) / 10000) ** (Decimal(flow["day"]) / 365)
                for flow in flows
            )
            - investment
        )
    return {
        "unassigned_orders": sorted(set(orders) - set(assigned)),
        "annual_gross_cents": gross,
        "annual_outlay_cents": annual_cost,
        "annual_net_cents": net,
        "initial_cents": investment,
        "payback_years": payback,
        "npv_cents": npv,
        "discounted_schedule": flows if npv is not None else [],
        **({"dated_flow_gap": gap} if gap else {}),
        **({"dated_candidate_gap": candidate_gap} if candidate_gap else {}),
        "missing_orders": unknown,
        "payback_status": "unknown"
        if investment is None or net is None
        else "none"
        if net <= 0
        else "scenario",
    }


def _capital(case, schedule_result, require_booking):
    cash = case.get("cash") or {}
    hold = cash_hold(case)
    candidates, conflicts = unique(cash.get("candidates", []))
    selected = cash.get("selected")
    if selected and selected not in candidates:
        raise ValueError("Choose a listed capital alternative.")
    if any(c.get("kind") for c in candidates.values()) and (
        not selected or any(not c.get("kind") for c in candidates.values())
    ):
        raise ValueError("Specify a route type for each cash case and select one alternative.")
    booked = set(schedule_result["sequence"])
    blocked = {r["id"] for r in schedule_result["unbooked"]}
    issues = conflicts or schedule_result["conflicts"]
    assigned = set()
    offers = []
    options = []
    funded = set()
    for key, machine in sorted(candidates.items(), key=lambda kv: (kv[1].get("priority", 0), kv[0])):
        qualified = machine.get("qualified", not require_booking) and machine.get("ready_day", 0) <= cash.get(
            "start_day", 0
        )
        picked = []
        jobs = set() if selected else funded
        for order in sorted(set(machine["orders"])):
            required = machine.get("requires", {}).get(order, order)
            if not qualified or issues or required in blocked:
                continue
            if (require_booking or order in machine.get("requires", {})) and required not in booked:
                continue
            if (selected or order not in assigned) and required not in jobs:
                jobs.add(required)
                picked.append(order)
        active = not selected or selected == key
        if selected:
            options.append(
                {
                    "id": key,
                    "kind": machine.get("kind"),
                    "selected": active,
                    "orders": picked,
                    "qualified_in_scenario": qualified,
                    **_cash_result(
                        cash, picked, issues, machine if machine.get("kind") else None, hold=hold,
                        candidate_gap=_dated_candidate_gap(cash, len(candidates), candidate=key),
                    ),
                }
            )
        if active:
            assigned.update(picked)
        offers.append({"id": key, "orders": picked if active else [], "qualified_in_scenario": qualified})
    choice = candidates.get(selected, {})
    return {
        "allocations": offers,
        "capital_options": options,
        "conflicting_candidates": conflicts,
        **({"cash_hold": hold} if hold else {}),
        **_cash_result(
            cash, assigned, issues, choice if choice.get("kind") else None, hold=hold,
            candidate_gap=_dated_candidate_gap(cash, len(candidates), allocations=offers),
        ),
    }


def _concentration(rows, field, amount):
    grouped = Counter()
    missing = unknown_amounts = unattributed = 0
    # Without a subcontractor field there is no declared subcontracting scope.
    declared = field != "subcontractor" or any(field in row for row in rows)
    for row in rows:
        value = row.get(amount)
        if value is None:
            missing += 1
            unknown_amounts += 1
        elif not row.get(field):
            missing += 1
            if declared:
                unattributed += value
        else:
            grouped[row[field]] += value
    total = sum(grouped.values()) + unattributed
    fractions = {k: v / total for k, v in sorted(grouped.items())} if total else {}
    return {
        "denominator": total,
        "unknown_rows": missing,
        "shares": fractions,
        **({"unattributed": unattributed} if unattributed else {}),
        **({"unknown_amounts": unknown_amounts} if unknown_amounts else {}),
        "top": max(fractions.values(), default=None) if not missing else None,
        "hhi": round(sum(f * f for f in fractions.values()), 8) if total and not missing else None,
    }


def _dependencies(row):
    keys = {(k, row[k]) for k in ("resource", "subcontractor") if row.get(k)}
    return keys or {("site", row["site"])}


def _sourcing(case):
    suppliers, disputes = unique(case.get("suppliers", []))
    rows = list(suppliers.values())
    outage = case.get("outage_site")
    if outage and not any(row["site"] == outage for row in rows):
        raise ValueError("Choose a supplier site from this scenario or clear the outage.")
    review_day = case.get("review_day", 0)
    lost = {k for s in rows if outage and s["site"] == outage for k in _dependencies(s)}
    demand = Counter()
    capacities = defaultdict(list)
    missing = 0
    holds = {}
    for row in rows:
        op = row["operation"]
        if row.get("demand") is None or row["id"] in disputes:
            missing += 1
        else:
            demand[op] += row["demand"]
        key = row["id"]
        if key in disputes:
            holds[key] = "conflicting records"
        elif row["site"] == outage:
            holds[key] = "facility outage"
        elif _dependencies(row) & lost:
            holds[key] = "shared outage"
        elif row.get("status") != "active" or row.get("expires") is None:
            holds[key] = "qualification missing"
        elif row["expires"] < review_day:
            holds[key] = "expired"
        elif row.get("recovery_days") is None:
            holds[key] = "recovery time unknown"
        elif row["expires"] < review_day + row["recovery_days"]:
            holds[key] = "expires before recovery"
        elif not row.get("capacity"):
            holds[key] = "no confirmed capacity"
        else:
            capacities[op].append(row)
    uncovered = {}
    allocated = {}
    held = set()
    occupied_sites = set()
    site_totals = set()
    dates = []
    eligible = []
    idle = []

    def claim(row):
        resources = _dependencies(row)
        site = row["site"]
        # An unnamed machine may represent the entire facility, including identified machines.
        if resources & held or site in site_totals or (not row.get("resource") and site in occupied_sites):
            holds[row["id"]] = "shared capacity"
            return False
        occupied_sites.add(site)
        if not row.get("resource"):
            site_totals.add(site)
        held.update(resources)
        eligible.append(row)
        return True

    for op in sorted(demand.keys() | capacities.keys()):
        left = demand[op]
        for row in sorted(capacities[op], key=lambda r: (r.get("recovery_days", 10**9), r["id"])):
            if not left:
                idle.append(row)
                continue
            if not claim(row):
                continue
            take = min(left, row["capacity"])
            dates.append(row.get("recovery_days"))
            allocated[row["id"]] = take
            left -= take
        uncovered[op] = left
    for row in idle:
        claim(row)
    currency, repeated = spend_basis(rows, case.get("finance_currency"))
    suppress = bool(rows) and (not currency or bool(repeated))
    exposure = {
        field: {
            m: {
                "denominator": None,
                "unknown_rows": len(rows),
                "shares": {},
                "top": None,
                "hhi": None,
            }
            if disputes or (m == "spend" and suppress)
            else _concentration(eligible if m == "capacity" else rows, field, m)
            for m in ("capacity", "spend", "demand")
        }
        for field in ("parent", "site", "region", "operation", "subcontractor")
    }
    return {
        "exposure": exposure,
        "parent_hhi": exposure["parent"]["spend"]["hhi"],
        "supplier_conflicts": disputes,
        **({"spend_conflicts": sorted(repeated)} if repeated else {}),
        "supplier_holds": holds,
        "eligible_suppliers": [r["id"] for r in eligible],
        "uncovered": uncovered,
        "allocation": allocated,
        "unknown_demand": missing,
        "recovery_days": None if missing or any(uncovered.values()) or None in dates else max(dates, default=None),
    }


def needs_recalculation(inputs, report):
    """Older decisions may have counted expired capacity, incomplete matches or obsolete forecasts."""
    result = report["portfolio"]
    cash = inputs["portfolio"].get("cash") or {}
    if cash_hold(inputs["portfolio"]) and not result.get("cash_hold"):
        return True
    if cash.get("flows"):
        count = len({row["id"] for row in cash["candidates"]})
        allocations = result.get("allocations", [])
        funded = {order for row in allocations for order in row["orders"]}
        for row in [result, *result.get("capital_options", [])]:
            gap = _dated_flow_gap(cash, row.get("orders", funded))
            route = _dated_candidate_gap(cash, count, candidate=row.get("id"), allocations=allocations)
            if gap != row.get("dated_flow_gap") or route != row.get("dated_candidate_gap"):
                return True
            if (gap or route) and (row.get("npv_cents") is not None or row.get("discounted_schedule")):
                return True
    if result.get("reviewable_family") and result.get("missing_fields"):
        return True
    try:
        risk = _sourcing(inputs["portfolio"])
    except ValueError:
        return True
    if any(result.get(key) != value for key, value in risk.items()):
        return True
    if "spares" not in inputs:
        return False
    inventory = report["sector"]
    if inventory.get("carrying_cents") is not None and inventory.get("carrying_basis") != "owned-stock-v1":
        return True
    if inventory["reconciled"] and any(
        movement.get("location") != inputs["spares"]["stock"].get("location")
        for movement in inputs["spares"].get("movements", [])
    ):
        return True
    if not inventory["reconciled"] and any(
        value is not None
        for value in (
            inventory.get("carrying_cents"),
            inventory.get("downtime_cents"),
            (inventory.get("finance") or {}).get("inventory_exposure_cents"),
        )
    ):
        return True
    if inventory.get("downtime_cents") is not None:
        hours = inputs["spares"]["stock"].get("lost_hours")
        if hours is not None and hours > 24 * inventory["shortage_days"]:
            return True
    return any("balance_at_receipt" not in row for row in inventory.get("replenishment_scenarios", []))


def _family(parts, occurrences, economics, anchor):
    members, conflicts = unique(parts)
    links, duplicates = unique(occurrences)
    parts = list(members.values())
    grouped = defaultdict(list)
    for row in parts:
        if row.get("dimensions"):
            grouped[(row["geometry"], row["dimensions"])].append(row["id"])
    if anchor:
        if anchor not in members or not members[anchor].get("dimensions"):
            raise ValueError("Select a part with dimensions to discover a family.")
        target = members[anchor]
        parts = [members[key] for key in grouped[(target["geometry"], target["dimensions"])]]
    chosen = {p["id"] for p in parts}
    occurrences = list(links.values())
    conflicts.extend(duplicates)
    keys = (
        "geometry",
        "dimensions",
        "material",
        "hand",
        "revision",
        "interface",
        "fit",
        "function",
        "finish",
        "tolerance",
        "duty",
        "certification",
        "maintenance",
        "interchangeability",
    )
    differences = [k for k in keys if len({p.get(k) for p in parts}) > 1]
    unknown = [k for k in keys if any(not p.get(k) for p in parts)]
    comparable = len(chosen) > 1 and not differences and not unknown
    affected = set(chosen)
    parents = defaultdict(list)
    for item in occurrences:
        parents[item["child"]].append(item["parent"])

    try:
        TopologicalSorter(parents).prepare()
    except CycleError as exc:
        conflicts.extend(exc.args[1])
    comparable = comparable and not conflicts
    queue = list(affected)
    while queue:
        for parent in parents[queue.pop()]:
            if parent not in affected:
                affected.add(parent)
                queue.append(parent)
    costs = [economics.get(k) for k in ("qualification", "inventory", "scrap", "commitments", "retooling")]
    gross = economics.get("gross")
    return {
        "bom_conflicts": sorted(set(conflicts)),
        "reviewable_family": comparable,
        "family_members": sorted(chosen),
        "unmatched_members": sorted(members.keys() - chosen),
        "discovered_families": [
            {"geometry": a, "dimensions": b, "members": sorted(values)}
            for (a, b), values in sorted(grouped.items())
            if len(values) > 1
        ],
        "differences": differences,
        "missing_fields": unknown,
        "automatic_substitution": False,
        "affected": sorted(affected),
        "affected_occurrences": [x["id"] for x in occurrences if x["child"] in affected],
        "net_cents": gross - sum(costs)
        if comparable and not unknown and gross is not None and None not in costs
        else None,
    }


def portfolio(case, *, require_booking=True):
    plan = simulate(case)
    risk = _sourcing(case)
    capital = _capital(case, plan, require_booking)
    facts = (
        finance(case, plan, capital)
        if case.get("finance_currency") or case.get("suppliers") or case.get("cash")
        else None
    )
    family = _family(
        case.get("parts", []),
        case.get("occurrences", []),
        case.get("family_cost", {}),
        case.get("family_anchor"),
    )
    exception = case.get("exception")
    return {
        **plan,
        **capital,
        **({"finance": facts} if facts else {}),
        **risk,
        **family,
        **ledger(case.get("ledger") or {}, require_baseline=require_booking),
        "stale_exception": bool(exception and exception["version"] != exception["apply_to"]),
        "overdue_exception": bool(
            exception
            and exception.get("state") == "open"
            and exception.get("due_day", 0) < case.get("review_day", 0)
        ),
    }
