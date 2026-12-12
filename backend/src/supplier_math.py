"""Numerical comparisons only. Permissions, identity, admissibility and signatures belong to the caller."""

from __future__ import annotations

import math
import random
from collections import Counter, defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from decimal import Decimal
from statistics import median


def lot_amount(amount: str, quantity: int, basis: str) -> Decimal:
    if basis == "lot":
        return Decimal(amount)
    if basis not in ("each", "per_100"):
        raise ValueError("Unknown price basis.")
    return Decimal(amount) * quantity / (100 if basis == "per_100" else 1)


def with_charges(lot: Decimal, charges: Mapping[str, str | None] | None) -> Decimal | None:
    if not charges:
        return None
    amounts = [charges.get(name) for name in ("setup", "tooling", "freight", "tax", "minimum", "inspection")]
    if None in amounts:
        return None
    return lot + sum(Decimal(value) for value in amounts if value is not None)


def per_unit_usd(lot: Decimal, units: int, rate: Decimal) -> Decimal:
    return lot * rate / units


@dataclass(frozen=True)
class Forecast:
    unit: Decimal
    low: Decimal
    high: Decimal


@dataclass(frozen=True)
class Comparison:
    part: str
    family: str
    forecast: Forecast | str  # A declined prediction carries only its reason.
    offers: Mapping[str, Decimal]
    declined_offers: int = 0


def _statistics(errors):
    if not errors:
        return {"count": 0, "mape": None, "p90": None, "median_signed": None}
    absolute = sorted(abs(e) for e in errors)
    return {
        "count": len(errors),
        "mape": float(sum(absolute) / len(errors)),
        "p90": float(absolute[math.ceil(len(errors) * 0.9) - 1]),
        "median_signed": float(median(errors)),
    }


def _bootstrap(errors):
    if not errors:
        return None
    rng = random.Random(7105)
    values = [abs(float(e)) for e in errors]
    means = sorted(sum(rng.choices(values, k=len(values))) / len(values) for _ in range(1000))
    return [means[24], means[974]]


def score_parts(parts: list[Comparison], families: Collection[str]):
    """Score one median per independent part. Keep every planned row in the coverage denominator."""
    errors: dict[str, list[Decimal]] = defaultdict(list)
    groups: dict[str, set[str]] = defaultdict(set)
    sensitivity: dict[str, list[Decimal]] = defaultdict(list)
    report = []
    used = set()
    planned, declined, missing, refused = Counter(), Counter(), Counter(), Counter()
    for row in parts:
        f = row.family
        offers = row.offers
        planned[f] += 1
        refused[f] += row.declined_offers
        if isinstance(row.forecast, str):
            declined[f] += 1
            report.append({"family": f, "part": row.part, "excluded": row.forecast})
            continue
        if not offers:
            missing[f] += 1
            report.append({"family": f, "part": row.part, "excluded": "no_eligible_offer"})
            continue
        target = median(offers.values())
        error = (row.forecast.unit - target) / target
        errors[f].append(error)
        groups[f].update(offers)
        used.update(offers)
        report.append(
            {
                "part": row.part,
                "family": f,
                "offers": len(offers),
                "target": str(target),
                "min": str(min(offers.values())),
                "max": str(max(offers.values())),
                "error": float(error),
                "covered": row.forecast.low <= target <= row.forecast.high,
            }
        )
    if len(used) > 500:
        raise ValueError("Limit the prespecified study to 500 independent supplier groups.")
    for row in parts:
        if isinstance(row.forecast, str):
            continue
        for group in sorted(used):
            other = [amount for name, amount in row.offers.items() if name != group]
            if other:
                remaining = median(other)
                sensitivity[group].append((row.forecast.unit - remaining) / remaining)
    signed = [x for values in errors.values() for x in values]
    by_family = {
        f: {
            **_statistics(errors[f]),
            "planned": planned[f],
            "coverage": len(errors[f]) / planned[f] if planned[f] else None,
            "declined_predictions": declined[f],
            "no_eligible_offer": missing[f],
            "declined_offers": refused[f],
            "mape_bootstrap_95": _bootstrap(errors[f]),
        }
        for f in sorted(families)
    }
    omissions = {
        name: {
            **_statistics(sensitivity[name]),
            "lost_parts": len(signed) - len(sensitivity[name]),
            "coverage": len(sensitivity[name]) / len(report),
        }
        for name in sorted(used)
    }
    result = {
        "overall": _statistics(signed),
        "by_family": by_family,
        "parts": report,
        "mape_bootstrap_95": _bootstrap(signed),
        "interval_coverage": sum(bool(p.get("covered")) for p in report) / len(signed) if signed else None,
        "coverage": len(signed) / len(report),
        "declined_offers": sum(refused.values()),
        "omit_supplier": omissions,
    }
    return result, {family: len(groups[family]) for family in by_family}
