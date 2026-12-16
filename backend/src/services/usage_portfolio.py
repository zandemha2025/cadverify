"""Summarize annual declarations once per site, program, occurrence, variant and stream."""
from collections import Counter
from decimal import Decimal, localcontext

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.rbac import OrgAuthContext
from src.db.usages import PartUsage
from src.services.measurements import annual_spend, matching_lot
from src.services.usage_access import permitted, usage_data, usage_rows


def _stream(basis):
    return "build" if basis in ("flat", "bom") else basis


def exact_units(count: int) -> int | str:
    """JSON numbers larger than this cannot round-trip through a browser."""
    return str(count) if count > 2**53 - 1 else count


def _occurrence(item):
    return (item["site"], item["program"], item["occurrence"], item["variant"],
            _stream(item["requirements"].get("demand_basis")))


def annual_units(req: dict) -> int | None:
    if req.get("demand_basis") == "bom":
        return (req.get("units_per_parent") or 0) * (req.get("bom_roots_per_year") or 0)
    return req.get("annual_volume")


def summarize(items: list[dict], year: int) -> dict:
    selected = [item for item in items if item["requirements"].get("demand_year") in (None, year)]
    occurrences = Counter(_occurrence(item) for item in selected if item["active"])
    rows = []
    totals = {basis: {"units": 0, "priced_units": 0, "usd": Decimal(0)}
              for basis in ("build", "repair", "replacement")}
    for item in selected:
        req = item["requirements"]
        basis = req.get("demand_basis")
        stream = _stream(basis)
        quantity = annual_units(req)
        reason = None
        if not item["active"]:
            reason = "inactive"
        elif not req.get("demand_year"):
            reason = "missing_period"
        elif stream not in totals:
            reason = "missing_basis"
        elif not quantity:
            reason = "missing_volume"
        elif occurrences[_occurrence(item)] > 1:
            reason = "duplicate_occurrence"
        price = req.get("buy_price")
        usd = None
        if not reason:
            total = totals[stream]
            total["units"] += quantity
            cost = annual_spend(price, quantity)
            if cost is not None:
                with localcontext() as precision:
                    precision.prec = 60
                    total["usd"] += cost
                total["priced_units"] += quantity
                usd = format(cost, ".2f")
        unit = (price or {}).get("usd_each")
        lot = matching_lot(unit, price) if unit is not None and usd is not None else None
        rows.append({
            "usage_id": item["id"], "version": item["version"], "requirements_hash": item["requirements_hash"],
            "mesh_hash": item["mesh_hash"], "design_id": item["design_id"], "part_number": item["design"]["part_number"],
            "revision": item["design"]["revision"], "site": item["site"], "program": item["program"],
            "occurrence": item["occurrence"], "variant": item["variant"], "duty": item["duty"],
            "year": req.get("demand_year"), "basis": basis, "units": exact_units(quantity) if quantity else None,
            "reason": reason, "usd": usd,
            "parent": req.get("parent_assembly"), "units_per_parent": req.get("units_per_parent"),
            "roots": req.get("bom_roots_per_year"), "usd_each": unit,
            **({"price_lot": lot} if lot else {}),
        })
    return {"year": year, "rows": rows, "held": sum(bool(row["reason"]) for row in rows),
            "totals": {key: {"units": exact_units(total["units"]), "priced_units": exact_units(total["priced_units"]),
                             "usd": format(total["usd"], ".2f")} for key, total in totals.items()}}


async def portfolio(session: AsyncSession, ctx: OrgAuthContext, year: int) -> dict:
    rights = await permitted(session, ctx)
    query = usage_rows(ctx.org_id).where(PartUsage.id.in_(rights)).order_by(PartUsage.id)
    items = [usage_data(row, rights[row[0].id]) for row in await session.execute(query)]
    return summarize(items, year)
