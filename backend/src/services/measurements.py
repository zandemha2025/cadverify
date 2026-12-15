"""Dollar amounts shared by the job comparison, parts list and buyer report."""
import re
from decimal import Decimal, ROUND_HALF_UP, localcontext


def currency_columns(headers: list[str]) -> list[int]:
    """A currency declaration applies even when the buyer picks a different price column."""
    return [i for i, header in enumerate(headers)
            if re.search(r"(?<![a-z0-9])(?:currency|ccy)(?![a-z0-9])", header.lower())]


def declares_usd(value: str) -> bool:
    return value.strip().upper() in ("USD", "US DOLLAR", "US DOLLARS")


def amount_text(x: float, *, detailed: bool = False) -> str:
    """Match the import preview's six decimals, extending to six significant digits for small values."""
    if not detailed:
        return f"{x:,.2f}"
    if 0 < abs(x) < 1e-9:
        return f"{x:.6g}".replace("e-0", "e-")
    value = Decimal(str(x))
    places = max(6, 5 - value.adjusted())
    with localcontext() as ctx:
        ctx.rounding = ROUND_HALF_UP
        whole, fraction = f"{value:,.{places}f}".split(".")
    return whole + "." + fraction[:2] + fraction[2:].rstrip("0")


def unit_dollars(x: float) -> str:
    return "$" + amount_text(x, detailed=True)


def headline_saving(v: float) -> str:
    if abs(v) < 1000 and not float(v).is_integer():
        return unit_dollars(v)
    dollars = Decimal(str(abs(v))).to_integral_value(rounding=ROUND_HALF_UP)
    return f"{'−' if v < 0 else ''}${dollars:,.0f}"
