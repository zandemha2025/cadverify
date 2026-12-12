"""Capacity, concentration and financial comparisons. No commitments or postings."""

from collections import Counter, defaultdict
from decimal import Decimal
from graphlib import CycleError, TopologicalSorter

from .common import allocate, unique
from .finance import finance, spend_currency
from .schedule import simulate


def _capital(cash, schedule_result, require_booking):
    candidates, conflicts = unique(cash.get("candidates", []))
    booked = set(schedule_result["sequence"])
    blocked = {r["id"] for r in schedule_result["unbooked"]}
    orders = cash.get("annual_benefit_cents", {})
    ownership = {}
    offers = []
    funded = set()
    for key, machine in sorted(candidates.items(), key=lambda kv: (kv[1].get("priority", 0), kv[0])):
        qualified = machine.get("qualified", True) and machine.get("ready_day", 0) <= cash.get("start_day", 0)
        picked = []
        for order in sorted(set(machine["orders"])):
            required = machine.get("requires", {}).get(order, order)
            if not qualified or key in conflicts or required in blocked:
                continue
            if (require_booking or order in machine.get("requires", {})) and required not in booked:
                continue
            if order not in ownership and required not in funded:
                funded.add(required)
                picked.append(order)
                ownership[order] = key
        offers.append({"id": key, "orders": picked, "qualified_in_scenario": qualified})
    costs = [cash.get("annual_costs_cents"), *cash.get("annual_extras", {}).values()]
    initial = [cash.get("capital_cents"), *cash.get("initial_extras", {}).values()]
    annual = [orders.get(key) for key in ownership]
    unknown = [key for key in ownership if orders.get(key) is None]
    net = (
        None
        if None in annual + costs or conflicts or schedule_result["conflicts"]
        else sum(annual) - sum(costs)
    )
    investment = None if None in initial else sum(initial)
    payback = investment / net if investment is not None and net is not None and net > 0 else None
    if payback is not None and payback.is_integer():
        payback = int(payback)
    rate = cash.get("discount_bps")
    npv = None
    if rate is not None and investment is not None and cash.get("flows"):
        npv = round(
            sum(
                Decimal(flow["cents"]) / (1 + Decimal(rate) / 10000) ** (Decimal(flow["day"]) / 365)
                for flow in cash["flows"]
            )
            - investment
        )
    return {
        "allocations": offers,
        "unassigned_orders": sorted(set(orders) - ownership.keys()),
        "annual_net_cents": net,
        "initial_cents": investment,
        "payback_years": payback,
        "npv_cents": npv,
        "missing_orders": unknown,
        "conflicting_candidates": conflicts,
        "payback_status": "unknown" if investment is None or net is None else "none" if net <= 0 else "scenario",
    }


def _concentration(rows, field, amount):
    grouped = Counter()
    missing = 0
    for row in rows:
        value = row.get(amount)
        if value is None or not row.get(field):
            missing += 1
        else:
            grouped[row[field]] += value
    total = sum(grouped.values())
    fractions = {k: v / total for k, v in sorted(grouped.items())} if total else {}
    return {
        "denominator": total,
        "unknown_rows": missing,
        "shares": fractions,
        "top": max(fractions.values(), default=None),
        "hhi": round(sum(f * f for f in fractions.values()), 8) if total and not missing else None,
    }


def _sourcing(case):
    suppliers, disputes = unique(case.get("suppliers", []))
    rows = list(suppliers.values())
    outage = case.get("outage_site")
    lost = {s.get("subcontractor") for s in rows if outage and s["site"] == outage} - {None}
    demand = Counter()
    capacities = defaultdict(list)
    missing = 0
    for row in rows:
        op = row["operation"]
        if row.get("demand") is None:
            missing += 1
        else:
            demand[op] += row["demand"]
        if (
            row["id"] in disputes
            or row["site"] == outage
            or row.get("subcontractor") in lost
            or row.get("status", "active") != "active"
            or row.get("expires", 0) < case.get("review_day", 0)
            or row.get("capacity") is None
        ):
            continue
        capacities[op].append(row)
    uncovered = {}
    allocated = {}
    held = set()
    dates = []
    eligible = []
    for op in sorted(demand):
        left = demand[op]
        for row in sorted(capacities[op], key=lambda r: (r.get("recovery_days", 10**9), r["id"])):
            resource = row.get("resource") or row.get("subcontractor") or row["site"]
            if resource in held or not left or row["capacity"] == 0:
                continue
            held.add(resource)
            eligible.append(row)
            take = min(left, row["capacity"])
            if take:
                dates.append(row.get("recovery_days"))
                allocated[row["id"]] = take
                left -= take
        uncovered[op] = left
    money = any("currency" in r for r in rows) or case.get("finance_currency")
    suppress = money and (disputes or not spend_currency(rows, case.get("finance_currency")))
    exposure = {
        field: {
            m: {
                "denominator": None,
                "unknown_rows": len(rows),
                "shares": {},
                "top": None,
                "hhi": None,
            }
            if m == "spend" and suppress
            else _concentration(eligible if m == "capacity" else rows, field, m)
            for m in ("capacity", "spend", "demand")
        }
        for field in ("parent", "site", "region", "operation", "subcontractor")
    }
    return {
        "exposure": exposure,
        "parent_hhi": exposure["parent"]["spend"]["hhi"],
        "supplier_conflicts": disputes,
        "uncovered": uncovered,
        "allocation": allocated,
        "unknown_demand": missing,
        "recovery_days": None if missing or any(uncovered.values()) or None in dates else max(dates, default=None),
    }


def _family(parts, occurrences, economics):
    members, conflicts = unique(parts)
    links, duplicates = unique(occurrences)
    parts = list(members.values())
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
    comparable = (
        len({p["id"] for p in parts}) > 1
        and not differences
        and not set(unknown).intersection(keys[:1] + keys[2:5])
    )
    affected = {p["id"] for p in parts}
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
        "differences": differences,
        "missing_fields": unknown,
        "automatic_substitution": False,
        "affected": sorted(affected),
        "affected_occurrences": [x["id"] for x in occurrences if x["child"] in affected],
        "net_cents": gross - sum(costs)
        if comparable and not unknown and gross is not None and None not in costs
        else None,
    }


def _ledger(data):
    charges, conflicts = unique(data.get("charges", []))
    out = {
        "simulated_benefit_cents": None,
        "realized_cents": None,
        "charge_conflicts": conflicts,
        "identified_cents": data.get("identified_cents"),
        "approved_cents": None,
        "committed_cents": data.get("committed_cents"),
        "currency": data.get("currency"),
        "period": data.get("period"),
        "allocated_cents": {},
    }
    if any(c.get("currency", data.get("currency")) != data.get("currency") for c in charges.values()):
        return {
            **out,
            "ledger_hold": "Convert each charge to the ledger currency first.",
        }
    baseline = data.get("baseline_day")
    action = data.get("action_day")
    if ("baseline_day" in data or "action_day" in data) and (
        baseline is None or action is None or baseline > action
    ):
        return {**out, "ledger_hold": "Freeze a comparable baseline before the change."}
    fields = ("units", "returned", "baseline_each", "invoice_cents", "setup_cents", "credit_cents")
    if (
        any(data.get(f) is None for f in fields)
        or conflicts
        or data.get("disputed")
        or data.get("comparable") is False
        or data.get("cancelled")
    ):
        return out
    good = data["units"] - data["returned"]
    if good < 0:
        raise ValueError("Returned units exceed supplied units.")
    charges_total = sum(c["amount"] for c in charges.values() if not c.get("included"))
    charged = data["invoice_cents"] + data["setup_cents"] + charges_total - data["credit_cents"]
    if charged < 0:
        raise ValueError("Credits exceed total charges.")
    if data.get("expected_actual_cents", charged) != charged:
        return {**out, "ledger_hold": "Ledger differs from the finance extract."}
    weights = data.get("allocation", {})
    shared = data["setup_cents"] + charges_total
    allocated = allocate(shared, weights)
    out.update(
        accepted=good,
        actual_cents=charged,
        allocated_cents=allocated,
        residual_cents=shared - sum(allocated.values()) if weights else 0,
        simulated_benefit_cents=good * data["baseline_each"] - charged,
    )
    if out["residual_cents"]:
        out["ledger_hold"] = "Shared costs remain unallocated."
        out["simulated_benefit_cents"] = None
    return out


def portfolio(case, *, require_booking=True):
    plan = simulate(case)
    risk = _sourcing(case)
    capital = _capital(case.get("cash") or {}, plan, require_booking)
    facts = (
        finance(case, plan, capital)
        if case.get("finance_currency") or any("currency" in row for row in case.get("suppliers", []))
        else None
    )
    family = _family(case.get("parts", []), case.get("occurrences", []), case.get("family_cost", {}))
    exception = case.get("exception")
    return {
        **plan,
        **capital,
        **({"finance": facts} if facts else {}),
        **risk,
        **family,
        **_ledger(case.get("ledger") or {}),
        "stale_exception": bool(exception and exception["version"] != exception["apply_to"]),
        "overdue_exception": bool(
            exception
            and exception.get("state") == "open"
            and exception.get("due_day", 0) < case.get("review_day", 0)
        ),
    }
