"""Reconcile every printed line at the precision of the saved unit price.

A cent-priced record still shows $1.23 for $1.225. An estimate of $0.0149
needs all four places. Round each line half-up and label a difference as
rounding only when the source amounts can account for the unit price.
The screen follows the same rule in frontend/src/lib/cost-lines.ts.
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Iterable

ROUNDING_KEY = "rounding"
UNACCOUNTED_KEY = "not_in_lines"

# The screen's names for the engine's line keys (frontend workbench/words.ts LINE).
LINE_NAMES: dict = {
    "amortized_fixed": "Setup",
    "tooling": "Tooling",
    "material": "Material",
    "machine": "Machine",
    "labor": "Labor",
    "nre": "Programming",
    "inspection": "Inspection",
    "consumables": "Tools and coolant",
    "finishing": "Finishing",
    "tolerance": "Tolerance",
    "finish_machining": "Finish machining",
    "min_charge_floor": "Minimum charge",
    "plate_removal": "Plate removal",
    "sinter": "Sintering",
    "stress_relief": "Stress relief",
    "support_removal": "Support removal",
    "your_actuals": "Your actuals",
    "blank_outside": "Blank cut outside",
    ROUNDING_KEY: "Rounding",
    UNACCOUNTED_KEY: "Not in the lines",
}


# The engine driver that explains each line (its formula, tag and band); the rest are
# "<line>_cost" (frontend lib/cost-lines.ts lineDriver).
LINE_DRIVER: dict = {
    "amortized_fixed": "setup_cost",
    "tooling": "tooling_per_part",
    "tolerance": "tolerance_class",
    "min_charge_floor": "min_charge_floor",
    "finish_machining": "finish_machining",
}


def line_driver(key: str) -> str:
    return LINE_DRIVER.get(key, f"{key}_cost")


def cents(value) -> int:
    """``value`` dollars as whole cents, half-up on its decimal form."""
    d = Decimal(repr(float(value))) * 100
    return int(d.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def usd(c: int) -> float:
    return c / 100.0


def line_name(key: str) -> str:
    if key in LINE_NAMES:
        return LINE_NAMES[key]
    return key.removeprefix("spec_").replace("_", " ").capitalize()


def line_places(unit_cost) -> int:
    """Keep six places only for tiny rates moved below the engine's precision by calibration."""
    unit = float(unit_cost or 0.0)
    if abs(unit) < .001 and unit != round(unit, 4):
        return 6
    return 2 if unit == round(unit, 2) else 4


def _column(line_items: dict, unit_cost, places: int):
    step = Decimal(1).scaleb(-places)
    source = {k: Decimal(str(v)) for k, v in (line_items or {}).items()
              if isinstance(v, (int, float)) and not isinstance(v, bool) and v != 0}
    lines = {k: v.quantize(step, rounding=ROUND_HALF_UP) for k, v in source.items()}
    unit = Decimal(str(unit_cost or 0)).quantize(step, rounding=ROUND_HALF_UP)
    gap = unit - sum(lines.values(), Decimal(0))
    # Older snapshots sometimes rounded the final half cent to even.
    rounding = abs(unit - sum(source.values(), Decimal(0))) <= step / 2
    return lines, unit, gap, rounding


def foot(line_items: dict, unit_cost) -> dict:
    """Reconcile in whole cents for callers that explicitly need cents."""
    lines, unit, gap, rounding = _column(line_items, unit_cost, 2)
    return {"lines": [(k, int(v * 100)) for k, v in lines.items()],
            "rounding_cents": int(gap * 100), "unit_cents": int(unit * 100), "is_rounding": rounding}


def printed_items(line_items: dict, unit_cost) -> dict[str, Decimal]:
    """Amounts for direct export, including trailing zeros and any signed difference."""
    lines, _, gap, rounding = _column(line_items, unit_cost, line_places(unit_cost))
    if gap:
        lines[ROUNDING_KEY if rounding else UNACCOUNTED_KEY] = gap
    return lines


def footed_items(line_items: dict, unit_cost) -> dict:
    return {k: float(v) for k, v in printed_items(line_items, unit_cost).items()}


def keys_in(estimates: Iterable[dict]) -> list:
    """First-seen line order, with any adjustments last."""
    keys: list = []
    tail: list = []
    for e in estimates:
        for k in printed_items(e.get("line_items") or {}, e.get("unit_cost_usd")):
            target = tail if k in (ROUNDING_KEY, UNACCOUNTED_KEY) else keys
            if k not in target:
                target.append(k)
    return keys + tail
