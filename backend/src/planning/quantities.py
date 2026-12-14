"""A single quantity comparison without an assumed price, route or supplier."""

from src.imports.worksheet import pair_starts, start_shortage, stock_balance

from .contracts import QuantityCheck


def calculate(body: QuantityCheck) -> dict:
    if body.kind == "stock":
        result = stock_balance(body.on_hand, body.reserved, body.demand)
    else:
        starts = pair_starts(body.demand, body.yield_percent)
        result = {"starts": starts, "short_starts": start_shortage(starts, body.capacity)}
    return {"kind": body.kind, "result": result}
