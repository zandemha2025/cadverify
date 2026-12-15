"""USD unit prices keep fractional cents. Each order rounds once, after multiplication."""
from decimal import Decimal, ROUND_HALF_UP, localcontext
from typing import TypeGuard


def positive_price(value: object) -> TypeGuard[float]:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and 0 < value < float("inf")


def price_difference(current: float, prior: float) -> float:
    """Compare two persisted USD prices without rounding away fractional cents."""
    return float(Decimal(str(current)) - Decimal(str(prior)))


def line_dollars(amount: float | Decimal, quantity: int, per: int = 1) -> Decimal:
    """Multiply the declared lot before dividing. Round just once for each order or annual use."""
    with localcontext() as ctx:
        # A full assembly can contain (2**31 - 1) ** 2 units before multiplying by the price.
        ctx.prec = 60
        value = Decimal(str(amount)) * quantity / per
        return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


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
