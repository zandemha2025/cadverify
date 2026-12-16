"""Build or replay a fictional pricing exercise. Only the Python standard library is needed."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import sys
import tempfile
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path

# A same-size backend edit within one second can leave stale timestamp-based bytecode.
# Replay the source without reading from or writing to the application's cache.
with tempfile.TemporaryDirectory() as cache:
    previous = sys.pycache_prefix
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
    try:
        sys.pycache_prefix = cache
        from src.supplier_math import (
            Comparison,
            Forecast,
            lot_amount,
            per_unit_usd,
            score_parts,
            with_charges,
        )
    finally:
        sys.pycache_prefix = previous
        sys.path.pop(0)

DOCUMENT = "simulation.html"
FORECASTS = {
    "frozen": Forecast(Decimal(11), Decimal(9), Decimal(13)),
    "low": Forecast(Decimal(8), Decimal(6), Decimal(10)),
    "high": Forecast(Decimal(14), Decimal(12), Decimal(16)),
    "skip": "declined_prediction",
}
AVAILABILITY = {"both": "AB", "each": "A", "lot": "B", "neither": ""}
FAMILIES = {"cnc": "CNC", "additive": "Additive", "injection_molding": "Injection molding"}
USD = Decimal(1)


@dataclass(frozen=True)
class Bid:
    group: str
    amount: str | None
    quantity: int
    basis: str = "each"
    currency: str = "USD"
    setup: str = "0"
    tooling: str = "0"
    freight: str = "0"
    inspection: str | None = "0"
    declined: bool = False


@dataclass(frozen=True)
class Part:
    name: str
    family: str
    quantity: int
    forecast: Forecast | str
    bids: tuple[Bid, ...]


def parts(prediction, available):
    present = AVAILABILITY[available]
    return (
        Part(
            "Sleeve",
            "cnc",
            10,
            FORECASTS[prediction],
            (
                Bid("A", "10" if "A" in present else None, 10, setup="20", freight="5", inspection="5"),
                Bid("B", "120" if "B" in present else None, 10, basis="lot"),
                Bid("C", "9", 10, currency="EUR"),
                Bid("D", "7.50", 100),
                Bid("E", "150", 10, basis="bundled"),
            ),
        ),
        Part(
            "Clip",
            "additive",
            50,
            Forecast(Decimal(6), Decimal(5), Decimal(7)),
            (
                Bid("A", "500", 50, basis="per_100", inspection=None),
                Bid("B", None, 50, declined=True),
            ),
        ),
        Part(
            "Cap",
            "injection_molding",
            100,
            Forecast(Decimal(7), Decimal(6), Decimal(8)),
            (Bid("C", "10", 100, tooling="500"),),
        ),
        Part(
            "Guide",
            "cnc",
            25,
            Forecast(Decimal(18), Decimal(15), Decimal(21)),
            (
                Bid("A", None, 25),
                Bid("C", None, 25, declined=True),
            ),
        ),
    )


def money(value):
    return f"${Decimal(value):,.2f}"


def inspect_bid(bid, quantity):
    display = {
        "group": bid.group,
        "included": False,
        "source": "No price",
        "unit": None,
        "lot": None,
        "all": None,
        "detail": "",
    }
    if bid.amount is None:
        display["reason"] = "Declined to quote." if bid.declined else "No reply received."
        return display, None
    label = {"each": "each", "lot": "per lot", "bundled": "including setup", "per_100": "per 100"}
    display["source"] = f"{bid.currency} {Decimal(bid.amount):,.2f} {label[bid.basis]} · {bid.quantity} units"
    if bid.currency != "USD":
        display["reason"] = "Missing a dated exchange rate. No conversion assumed."
    elif bid.quantity != quantity:
        display["reason"] = f"Quoted for {bid.quantity} units. This comparison needs {quantity}."
    elif bid.basis == "bundled":
        display["reason"] = "The lot includes setup with no breakdown. Recurring cost is unknown."
    else:
        lot = lot_amount(bid.amount, quantity, bid.basis)
        unit = per_unit_usd(lot, quantity, USD)
        charges = {
            "setup": bid.setup,
            "tooling": bid.tooling,
            "freight": bid.freight,
            "tax": "0",
            "minimum": "0",
            "inspection": bid.inspection,
        }
        total = with_charges(lot, charges)
        details = ", ".join(
            f"{name} {money(value) if value is not None else 'unknown'}" for name, value in charges.items()
        )
        all_in = money(per_unit_usd(total, quantity, USD)) if total is not None else None
        if total is None:
            all_formula = "Missing inspection keeps the all-in cost unknown."
        else:
            all_formula = f"({money(lot)} + {money(total - lot)}) ÷ {quantity} = {all_in} per unit."
        lot_formula = {
            "each": f"{money(bid.amount)} × {quantity} = {money(lot)} per lot.",
            "per_100": f"{money(bid.amount)} ÷ 100 × {quantity} = {money(lot)} per lot.",
            "lot": f"The bid covers {quantity} units for {money(lot)} before extras.",
        }[bid.basis]
        display.update(
            included=True,
            unit=money(unit),
            lot=money(lot),
            detail=details + ". " + all_formula,
            all=all_in,
            formulas={
                "unit": f"{money(lot)} ÷ {quantity} = {money(unit)} each before separate charges.",
                "lot": lot_formula,
                "all": all_formula,
            },
        )
        return display, unit
    return display, None


def scenario(prediction, available):
    planned = parts(prediction, available)
    comparisons, rows = [], []
    for part in planned:
        items = [inspect_bid(bid, part.quantity) for bid in part.bids]
        offers = {display["group"]: value for display, value in items if value is not None}
        comparisons.append(
            Comparison(part.name, part.family, part.forecast, offers, sum(b.declined for b in part.bids))
        )
        rows.append(
            {
                "name": part.name,
                "family": FAMILIES[part.family],
                "quantity": part.quantity,
                "bids": [item for item, _ in items],
                "eligible": len(offers),
            }
        )
    result, _ = score_parts(comparisons, FAMILIES)
    for part, row, score in zip(planned, rows, result["parts"], strict=True):
        forecast = part.forecast
        row.update(error=None, interval=None)
        if isinstance(forecast, str):
            row.update(
                forecast="Declined",
                target="No comparison",
                explanation="The model declined to predict. Bids alone cannot score this part.",
            )
            continue
        row.update(forecast=money(forecast.unit), interval=f"{money(forecast.low)} to {money(forecast.high)}")
        if "excluded" in score:
            row.update(
                target="No comparable bid",
                explanation="No qualifying price. This part stays in the planned count without an error.",
            )
            continue
        target = money(score["target"])
        error = f"{score['error']:+.1%}"
        inside = "inside" if score["covered"] else "outside"
        row.update(
            target=target,
            error=error,
            explanation=f"({row['forecast']} − {target}) ÷ {target} = {error}. "
            f"The median falls {inside} the prediction range.",
        )
    stats = result["overall"]
    count = stats["count"]
    return {
        "parts": rows,
        "coverage": f"{count} of {len(planned)}",
        "average": f"{stats['mape']:.1%}",
        "tail": f"{stats['p90']:.1%}",
        "bias": f"{stats['median_signed']:+.1%}",
        "inside": f"{sum(bool(p.get('covered')) for p in result['parts'])} of {count}",
        "omissions": {
            name: {
                "coverage": f"{value['count']} of {len(planned)}",
                "average": f"{value['mape']:.1%}" if value["mape"] is not None else "No comparison",
            }
            for name, value in result["omit_supplier"].items()
        },
    }


def render():
    exercise = {
        "simulation_only": True,
        "scenarios": {
            f"{prediction}-{available}": scenario(prediction, available)
            for prediction in FORECASTS
            for available in AVAILABILITY
        },
    }
    data = json.dumps(exercise, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    template = Path(__file__).with_suffix(".html").read_text(encoding="utf-8")
    code = template.split("<script>", 1)[1].split("</script>", 1)[0]
    signature = base64.b64encode(hashlib.sha256(code.encode()).digest()).decode()
    html = template.replace("SCRIPT_HASH", signature).replace("EXERCISE_DATA", data.replace("<", "\\u003c"))
    return html.encode()


def build(folder, verify):
    output = folder / DOCUMENT
    if folder.is_symlink() or output.is_symlink():
        raise ValueError("Choose a private folder and a regular file without links.")
    if verify and not output.is_file():
        raise ValueError("The practice document is missing. Generate it before replay.")
    expected = render()
    if output.exists():
        if not output.is_file() or output.stat().st_size != len(expected) or output.read_bytes() != expected:
            raise ValueError("The saved document differs. Keep it aside and generate a new folder.")
    else:
        if folder.exists():
            raise ValueError("Use a new folder for practice. Existing files were left alone.")
        with tempfile.TemporaryDirectory(dir=folder.parent) as work:
            staged = Path(work) / "practice"
            staged.mkdir(mode=0o700)
            (staged / DOCUMENT).write_bytes(expected)
            staged.rename(folder)
    return output, hashlib.sha256(expected).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="New private directory for the exercise")
    parser.add_argument("--verify", action="store_true", help="Replay every scenario and compare the file")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        output, checksum = build(args.folder, args.verify)
    except (ValueError, OSError) as exc:
        reason = str(exc) if isinstance(exc, ValueError) else "Check the folder path and local permissions."
        parser.exit(2, f"Stopped. {reason}\n")
    print("Simulation only. The figures are fictional and cannot support supplier or pricing claims.")
    print("Replayed all scenarios. The file matches." if args.verify else "Open", output.resolve().as_uri())
    print("SHA-256", checksum)


if __name__ == "__main__":
    main()
