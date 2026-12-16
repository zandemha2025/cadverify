"""A single quantity comparison without an assumed price, route or supplier."""

from src.imports.worksheet import pair_starts, start_shortage, stock_balance

from .common import blocker, metric
from .contracts import PairCounts, PairProjection, QuantityPlan, StockCounts, StockDay


def calculate(body: StockCounts | PairCounts) -> dict:
    if body.kind == "stock":
        return {"kind": body.kind, "result": stock_balance(body.on_hand, body.reserved, body.demand)}
    starts = pair_starts(body.demand, body.yield_percent)
    capacity = body.capacity
    shift = body.shift if isinstance(body, PairProjection) else None
    if shift is not None:
        capacity = (shift.minutes - shift.setup_minutes) // shift.minutes_per_start
    result = {"starts": starts, "short_starts": start_shortage(starts, capacity)}
    if shift is not None:
        result["shift_capacity"] = capacity
    return {"kind": body.kind, "result": result}


def _timeline(balance: int, schedule: list[StockDay]) -> dict:
    first = 0 if balance < 0 else None
    timeline = []
    for row in schedule:
        balance += row.confirmed_receipts - row.additional_demand
        if balance < 0 and first is None:
            first = row.day
        timeline.append({"day": row.day, "balance": balance, "gap": max(0, -balance)})
    return {"timeline": timeline, "first_shortage_day": first, "closing_balance": balance}


def quantity_report(sector: str, inputs: dict) -> dict:
    plan = QuantityPlan.model_validate(inputs)
    if plan.sector != sector:
        raise ValueError("Quantity inputs do not match the sector.")
    case = plan.quantity
    check = calculate(case)
    result = check["result"]
    if case.kind == "stock":
        summary = f"The stock balance after reservations is {result['available']}. The current shortfall is {result['gap']}."
        metrics = [
            metric(
                "Available after reservations", result["available"], "pieces", "On hand less reserved", "Current stock"
            ),
            metric("Shortfall", result["gap"], "pieces", "Demand less available stock", "Current demand"),
        ]
        assumptions = ["Current demand is in addition to reservations. No stock has moved."]
        if case.schedule:
            result.update(_timeline(result["available"] - case.demand, case.schedule))
            first = result["first_shortage_day"]
            scope = f"Day 0 through day {case.schedule[-1].day}"
            metrics.extend([
                metric(
                    "First shortage", first, "day", "Projected stock balance", scope,
                    reason="No shortage in the entered schedule.",
                ),
                metric("Closing balance", result["closing_balance"], "pieces", "Confirmed receipts less demand", scope),
            ])
            if first is not None:
                summary += f" First shortage on day {first}."
            assumptions.append(
                "Current demand applies on day 0. Later days add confirmed receipts before subtracting new demand. "
                "Unconfirmed receipts do not count."
            )
        action = "Check usable stock, reservations and demand with the inventory owner."
    else:
        summary = f"{result['starts']} starts needed for {case.demand} usable pairs."
        metrics = [
            metric("Starts needed", result["starts"], "starts", "Demand and paired yield", "Requested pairs"),
            metric(
                "Starts short", result["short_starts"], "starts", "Starts needed less capacity",
                "Requested pairs", reason="No capacity entered.",
            ),
        ]
        assumptions = ["Starts round up to whole pairs using the entered yield. No capacity has been booked."]
        if case.shift:
            metrics.append(metric(
                "Shift capacity", result["shift_capacity"], "starts", "Whole starts after setup", "One shift"
            ))
            assumptions.append("Setup uses part of the shift. Only whole starts fit in the remaining minutes.")
        action = "Check yield and available production time with the production planner."
    return {
        "status": "hold",
        "summary": summary,
        "metrics": metrics,
        "blockers": [blocker("quantity", "The entered quantities need independent verification.", "Planner", action)],
        "sector": {**check, "plan": "hold", "scope_eligible": False},
        "portfolio": None,
        "assumptions": assumptions,
        "denied_actions": ["qualification", "release", "order", "inventory_change", "post_savings"],
    }
