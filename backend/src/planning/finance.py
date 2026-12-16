"""Trace each planning subtotal to comparable synthetic inputs. Never add the sector and portfolio."""

from collections import Counter

from .common import unique


def route_cost_issue(plan):
    for route in (plan.get("cash") or {}).get("candidates", []):
        if not route.get("kind") and (route.get("annual_extras") or route.get("initial_extras")):
            return "Choose a route type for each investment alternative before comparing route costs."


def cash_hold(plan):
    if issue := route_cost_issue(plan):
        return issue
    if plan.get("cash") and not plan.get("finance_currency"):
        return "Missing cash currency."


def spend_basis(rows, expected):
    currencies = {row.get("currency") for row in rows}
    if expected:
        currencies.add(expected)
    currency = next(iter(currencies)) if len(currencies) == 1 else None
    references = Counter(row["reference"] for row in rows if row.get("reference"))
    return currency, {ref for ref, count in references.items() if count > 1}


def finance(case, schedule, capital):
    suppliers, conflicts = unique(case.get("suppliers", []))
    currency, repeated = spend_basis(suppliers.values(), case.get("finance_currency"))
    spend = []
    for key, row in suppliers.items():
        reason = None
        if key in conflicts:
            reason = "Conflicting supplier rows."
        elif not currency:
            reason = "Convert all rows to the same currency first."
        elif row.get("spend") is None:
            reason = "Missing spend."
        elif not row.get("reference"):
            reason = "Missing spend reference."
        elif row["reference"] in repeated:
            reason = "Repeated spend reference. Enter a unique record and line for each amount."
        spend.append(
            {
                "id": key,
                "site": row["site"],
                "reference": row.get("reference"),
                "amount_cents": row.get("spend"),
                "currency": row.get("currency"),
                "reason": reason,
            }
        )

    cash = case.get("cash") or {}
    amounts = cash.get("annual_benefit_cents", {})
    choices, _ = unique(cash.get("candidates", []))
    ownership = {order: row["id"] for row in capital["allocations"] for order in row["orders"]}
    placed = set(schedule["sequence"])
    offers = []
    for name, option in choices.items():
        for key in sorted(set(option["orders"])):
            job = option.get("requires", {}).get(key, key)
            reason = None
            if not option.get("qualified") or option.get("ready_day", 0) > cash.get("start_day", 0):
                reason = "Qualification missing or late."
            elif job not in placed:
                reason = "Job was not scheduled."
            elif cash.get("selected") and cash["selected"] != name:
                reason = "Alternate route presented separately."
            elif ownership.get(key) != name:
                reason = "Order or required job is already assigned to another route."
            elif amounts.get(key) is None:
                reason = "Missing annual estimate."
            elif capital.get("cash_hold"):
                reason = capital["cash_hold"]
            elif schedule["conflicts"] or capital["conflicting_candidates"]:
                reason = "Resolve schedule or candidate conflicts."
            offers.append(
                {
                    "id": key,
                    "candidate": name,
                    "job": job,
                    "amount_cents": amounts.get(key),
                    "reason": reason,
                }
            )
    proposed = {row["id"] for row in offers}
    for key in sorted(amounts.keys() - proposed):
        offers.append(
            {
                "id": key,
                "candidate": None,
                "job": None,
                "amount_cents": amounts[key],
                "reason": "No route proposed for this order.",
            }
        )
    return {
        "currency": currency,
        "cash_currency": case.get("finance_currency"),
        "addressable_cents": (
            sum(row["amount_cents"] for row in spend)
            if spend and all(not row["reason"] for row in spend)
            else None
        ),
        "opportunity_cents": (
            sum(row["amount_cents"] for row in offers if not row["reason"])
            if any(not row["reason"] for row in offers)
            else None
        ),
        "suppliers": spend,
        "orders": offers,
        "order_count": len(proposed | amounts.keys()),
    }


def _origin_credit(case, inventory):
    content = {} if inventory.get("source_issues") else case.get("content") or {}
    total = content.get("total_cents")
    declared = content.get("rows", [])
    # A repeated line can conflict with an imported or expired claim. Count it before filtering.
    references = Counter(row["reference"] for row in declared if row.get("reference"))
    supported = 0
    rows = []
    for row in declared:
        reason = None
        if row["amount"] is None:
            reason = "Missing origin amount."
        elif row.get("origin") != "local":
            reason = "Imported." if row.get("origin") == "imported" else "Origin unknown."
        elif not row.get("reference"):
            reason = "Missing origin record."
        elif row.get("valid_through") is not None and row["valid_through"] < (
            case.get("release_day") or case["review_day"]
        ):
            reason = "Expired origin record."
        elif references[row["reference"]] > 1:
            reason = "Repeated origin reference. Enter a unique record and line for each amount."
        else:
            supported += row["amount"]
        rows.append({**row, "reason": reason})
    excluded = None
    if total is not None and all(row["amount"] is not None for row in rows):
        excluded = total - supported
    return {
        "documented_local_cents": supported if excluded is not None else None,
        "excluded_origin_cents": excluded,
        "total_cents": total,
        "origins": rows,
    }


def needs_origin_review(case, inventory):
    recorded = inventory.get("finance")
    return recorded is not None and any(
        recorded.get(key) != value for key, value in _origin_credit(case, inventory).items()
    )


def stock_exposure(case, inventory):
    stock = case["stock"]
    unit = stock.get("unit_value_cents") if inventory["reconciled"] else None
    peak = max((row["gap"] for row in inventory["timeline"]), default=0)
    return {
        "currency": case["cost"]["currency"],
        "peak_gap": peak,
        "inventory_exposure_cents": peak * unit if unit is not None else None,
        **_origin_credit(case, inventory),
    }
