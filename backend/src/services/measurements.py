"""Dollar amounts shared by job comparisons, parts lists and annual demand."""
import re
from decimal import Decimal, InvalidOperation

from src.money import line_dollars


MAX_PRICE_USD = 10_000_000


def currency_columns(headers: list[str]) -> list[int]:
    """A currency declaration applies even when the buyer picks a different price column."""
    return [i for i, header in enumerate(headers)
            if re.search(r"(?<![a-z0-9])(?:currency|ccy)(?![a-z0-9])", header.lower())]


def declares_usd(value: str) -> bool:
    return value.strip().upper() in ("USD", "US DOLLAR", "US DOLLARS")


def price_per_part(lot_usd: float, per: int) -> float:
    """Keep the quotient for order calculations. The minimum is a limit, not a rounding step."""
    unit = Decimal(str(lot_usd)) / per
    if unit < Decimal("0.000001"):
        raise ValueError("The smallest price we can save is $0.000001 per part.")
    return float(unit)


def matching_lot(unit: float, data: dict | None) -> dict | None:
    """A rounded legacy unit price remains authoritative if the lot no longer matches."""
    if not isinstance(data, dict):
        return None
    per, amount = data.get("per"), data.get("price_usd")
    if type(per) is not int or per <= 1:
        return None
    if not isinstance(amount, (int, float)) or isinstance(amount, bool) or not 0 < amount <= MAX_PRICE_USD:
        return None
    if float(Decimal(str(amount)) / per) != unit:
        return None
    return {"price_usd": float(amount), "per": per}


def annual_spend(price: dict | None, quantity: int | None) -> Decimal | None:
    if not price or price.get("usd_each") is None or quantity is None:
        return None
    lot = matching_lot(price["usd_each"], price)
    if lot:
        return line_dollars(lot["price_usd"], quantity, lot["per"])
    return line_dollars(price["usd_each"], quantity)


def cell_number(raw: str, *, dollars: bool = False) -> Decimal:
    """Accept one complete number. Only remove separators in groups of three."""
    s = " ".join(raw.split())
    if dollars:
        s = re.sub(r"^(?:US\$|USD|\$) *| *USD$", "", s, count=1, flags=re.I)
    if re.fullmatch(r"[-+]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?", s):
        s = s.replace(",", "")
    elif re.fullmatch(r"[-+]?[1-9]\d{0,2}(?:\.\d{3})+,\d+", s):
        s = s.replace(".", "").replace(",", ".")
    elif re.fullmatch(r"[-+]?[1-9]\d{0,2}(?: \d{3})+(?:[.,]\d+)?", s):
        s = s.replace(" ", "").replace(",", ".")
    elif re.fullmatch(r"[-+]?(?:\d+,\d{1,2}|0,\d+)", s):
        s = s.replace(",", ".")
    if not re.fullmatch(r"[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?", s):
        raise ValueError("Check the digits and number separators.")
    try:
        return Decimal(s)
    except InvalidOperation:
        raise ValueError("The number is out of range.") from None
