"""Reproducible buyer-only comparisons. No supply-price validation claim."""
from __future__ import annotations

from collections import Counter, defaultdict
from decimal import Decimal
from math import ceil
from statistics import median

from src.services.accuracy_service import stated_hours
from src.services.supplier_evidence import exclusions, scoped_rows
from src.services.supplier_receipts import Job, Receipt


def summarize(pairs):
    errors = sorted((p - a) / a for p, a, _, _ in pairs if a > 0)
    absolute = sorted(abs(e) for e in errors)
    coverage = [lo <= actual <= hi for _, actual, lo, hi in pairs if lo is not None and hi is not None]
    return {"count": len(pairs), "relative_count": len(errors), "interval_count": len(coverage),
            "signed_bias": float(sum(errors) / len(errors)) if errors else None,
            "median_signed": float(median(errors)) if errors else None,
            "median_absolute": float(median(absolute)) if errors else None,
            "p90_absolute": float(absolute[ceil(0.9 * len(errors)) - 1]) if errors else None,
            "interval_coverage": sum(coverage) / len(coverage) if coverage else None}


def _metrics(receipt, route):
    predicted = dict(route.get("measurements") or {})
    hours = stated_hours(route)
    for field, source, factor in (("setup_minutes_batch", "setup_order", 60),
                                  ("labor_minutes", "labor_part", 60 * receipt.quantity),
                                  ("inspection_minutes", "inspection_part", 60 * receipt.quantity)):
        if source in hours:
            predicted.setdefault(field, hours[source] * factor)
    job = receipt.measurements
    if job:
        for field, observed in job.model_dump(exclude_none=True).items():
            yield field, predicted.get(field), observed, {}
    if receipt.lead_days is not None:
        same_basis = receipt.lead_basis == route.get("lead_basis")
        yield "quoted_days", route.get("lead_days") if same_basis else None, receipt.lead_days, {}
    if receipt.all_in() is not None:
        yield "delivered_unit_usd", route.get("delivered_unit_usd"), receipt.all_in(), {}
    yield receipt.kind, route.get("unit_cost_usd"), receipt.price(), route.get("confidence") or {}


def _family(process):
    if process.startswith("cnc"):
        return "cnc"
    if process in {"sls", "fdm", "mjf", "sla", "dmls", "slm"}:
        return "additive"
    return process


async def report(session, ctx):
    series = defaultdict(list)
    missing = Counter()
    denied = Counter()
    lots = []
    for row in await scoped_rows(session, ctx):
        reasons = await exclusions(session, row, purpose="comparison")
        if reasons:
            denied.update(reasons)
            continue
        receipt = Receipt.model_validate(row.payload["receipt"])
        route = row.payload["binding"]["route"]
        quantities = {stage: getattr(receipt, f"quantity_{stage}") for stage in (
            "quoted", "ordered", "received", "invoiced", "accepted")}
        stage = {"quote": "quoted", "order": "ordered", "receipt": "received", "invoice": "invoiced"}.get(receipt.kind)
        if stage is not None and quantities[stage] is None:
            quantities[stage] = receipt.quantity
        counts = {n for n in quantities.values() if n is not None}
        lots.append({"id": row.id, "quantities": quantities, "difference": len(counts) > 1,
                     "fully_reconciled": None not in quantities.values() and len(counts) == 1,
                     "tooling_once": receipt.charges.tooling if receipt.charges else None,
                     "currency": receipt.currency, "lead_basis": receipt.lead_basis})
        slices = [("all", "all"), ("family", _family(receipt.process)), ("shop", receipt.supplier_group),
                  ("period", receipt.quoted_at.strftime("%Y-%m")), ("split", receipt.split)]
        for name, estimate, observed, interval in _metrics(receipt, route):
            if estimate is None:
                missing[name] += 1
                continue
            low, high = interval.get("low_usd"), interval.get("high_usd")
            for group, value in slices:
                series[group, value, name].append((Decimal(str(estimate)), Decimal(str(observed)),
                    Decimal(str(low)) if low is not None else None, Decimal(str(high)) if high is not None else None))
    metrics = {key: summarize([]) for key in (
        "quote", "order", "receipt", "invoice", "actual", "delivered_unit_usd", "quoted_days", *Job.model_fields)}
    breakdown = []
    for (group, value, metric), pairs in sorted(series.items()):
        if group == "all":
            metrics[metric] = summarize(pairs)
        else:
            breakdown.append({"group": group, "value": value, "metric": metric, **summarize(pairs)})
    return {"validated": False, "scope": "private_comparison", "metrics": metrics, "breakdown": breakdown,
            "missing_predictions": dict(missing), "exclusions": dict(denied), "lots": lots}
