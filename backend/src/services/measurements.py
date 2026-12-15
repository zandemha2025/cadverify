"""Formats shared by the job comparison, parts list and buyer report."""
from decimal import Decimal, ROUND_HALF_UP, localcontext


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
