"""Internal reconciliation only. These files never qualify suppliers or post savings."""

import csv
import hashlib
import io
import re
from collections import Counter
from decimal import Decimal

from src.imports.contracts import timestamp

from .common import unique

FIELDS = (
    "invoice",
    "order_line",
    "use_id",
    "use_version",
    "site",
    "fixture",
    "revision",
    "currency",
    "production_ref",
    "inspection_ref",
    "event_at",
    "scheduled_start",
    "actual_start",
    "due_at",
    "shipped_at",
    "received_at",
    "accepted_pairs",
    "rejected_left",
    "rejected_right",
    "rework_minutes",
    "downtime_minutes",
    "discarded_cycles",
    "final_cost",
    "status",
)
TIMES = FIELDS[10:16]
COUNTS = FIELDS[16:22]


def _rows(file):
    content = file["csv"]
    raw = content.encode()
    if len(raw) > 500_000 or hashlib.sha256(raw).hexdigest() != file["file_sha256"]:
        raise ValueError("Use an unchanged UTF-8 CSV of at most 500,000 bytes.")
    reader = csv.reader(io.StringIO(content.removeprefix("\ufeff"), newline=""), strict=True)
    try:
        header = next(reader, [])
        if len(header) != len(FIELDS) or set(header) != set(FIELDS):
            raise ValueError("Use every column from the returned-record template once, without extras.")
        rows = []
        for i, fields in enumerate(reader, 2):
            if i > 1001 or len(fields) != len(header):
                raise ValueError("Use 1 to 1,000 complete records with one field per column.")
            row = dict(zip(header, fields, strict=True))
            if any(
                len(v) > 160
                or v.strip() != v
                or re.search(r"[\x00-\x1f]", v)
                or v[:1] in ("=", "+", "-", "@")
                for v in fields
            ):
                raise ValueError(f"Record {i}: remove formulas, extra spaces, long values or line breaks.")
            if not row["invoice"] or row["status"] not in ("paid", "cancelled", "disputed"):
                raise ValueError(f"Record {i}: supply an invoice ID and status paid, cancelled or disputed.")
            for key in COUNTS:
                if row[key] and not re.fullmatch("[0-9]{1,8}", row[key]):
                    raise ValueError(f"Record {i}: enter a whole number for {key}.")
            if row["final_cost"] and not re.fullmatch(r"[0-9]{1,10}(?:\.[0-9]{1,2})?", row["final_cost"]):
                raise ValueError(f"Record {i}: use a final cost in dollars with at most two decimal places.")
            for key in TIMES:
                if row[key]:
                    try:
                        timestamp(row[key])
                    except ValueError:
                        raise ValueError(f"Record {i}: use a timestamp with UTC offset for {key}.") from None
            rows.append(row)
    except csv.Error as exc:
        raise ValueError("Check CSV quoting and field sizes.") from exc
    if not rows:
        raise ValueError("Add at least one returned record below the header.")
    return rows


def score(inputs, frozen, usage):
    """One independent invoice per returned order portion. Never infer an absent amount."""
    file = inputs["returns"]
    case = inputs["tooling"]
    route = case["estimate_route"]
    option = next(o for o in frozen["options"] if o["action"] == route)
    expected = frozen["pairs"]
    estimate = option["total_cents"]
    scope = {
        "order_line": case["order"],
        "use_id": usage["id"] if usage else file["scenario_id"],
        "use_version": str(usage["version"] if usage else file["version"]),
        "site": case["facility"]["site"],
        "fixture": case["tool"]["serial"],
        "revision": case["tool"]["revision"],
        "currency": "USD",
    }
    rows = _rows(file)
    distinct, conflicts = unique(rows, "invoice")
    accepted = {}
    excluded = {}
    for key, r in sorted(distinct.items()):
        missing = [field for field in FIELDS if not r[field] and field != "final_cost"]
        mismatch = [field for field, value in scope.items() if r[field] != value]
        if key in conflicts:
            excluded[key] = "Conflicting copies"
        elif r["status"] != "paid":
            excluded[key] = r["status"].capitalize()
        elif missing:
            excluded[key] = "Missing " + ", ".join(missing)
        elif mismatch:
            excluded[key] = "Different " + ", ".join(mismatch)
        elif not int(r["accepted_pairs"]):
            excluded[key] = "No accepted pairs"
        elif (
            not timestamp(r["actual_start"])
            <= timestamp(r["shipped_at"])
            <= timestamp(r["received_at"])
            <= timestamp(r["event_at"])
        ):
            excluded[key] = "Check start, shipment, receipt and posting dates"
        else:
            accepted[key] = r

    # Distinct invoices cannot both claim the same accepted pieces.
    repeats = {
        field: Counter(r[field] for r in accepted.values()) for field in ("inspection_ref", "production_ref")
    }
    for key, row in list(accepted.items()):
        if any(counts[row[field]] > 1 for field, counts in repeats.items()):
            excluded[key] = "Repeated quality or production reference"
            del accepted[key]
    if sum(int(r["accepted_pairs"]) for r in accepted.values()) > expected:
        excluded.update(dict.fromkeys(accepted, "Accepted pairs exceed the frozen order"))
        accepted.clear()

    matched = list(accepted.values())
    unique_rows = len({tuple(sorted(r.items())) for r in rows})
    units = sum(int(r["accepted_pairs"]) for r in matched)
    unpriced = [r["invoice"] for r in matched if not r["final_cost"]]
    total = sum(int(Decimal(r["final_cost"]) * 100) for r in matched) if matched and not unpriced else None
    full_cost = total if units == expected else None
    target = frozen["target_cents"]
    gap = full_cost - target if full_cost is not None and target is not None else None
    delta = full_cost - estimate if full_cost is not None and estimate is not None else None
    return {
        "scope": scope,
        "route": route,
        "forecast_version": file["version"],
        "forecast_sha256": file["result_sha256"],
        "file_sha256": file["file_sha256"],
        "expected_pairs": expected,
        "estimate_cents": estimate,
        "rows": len(rows),
        "matched": sorted(accepted),
        "duplicates": len(rows) - unique_rows,
        "excluded_rows": unique_rows - len(matched),
        "excluded": [{"invoice": k, "reason": v} for k, v in sorted(excluded.items())],
        "unpriced": unpriced,
        **{field: sum(int(r[field]) for r in matched) for field in COUNTS},
        "late_starts": sum(timestamp(r["scheduled_start"]) < timestamp(r["actual_start"]) for r in matched),
        "late_shipments": sum(timestamp(r["due_at"]) < timestamp(r["shipped_at"]) for r in matched),
        "invoice_cents": total,
        "target_gap_cents": gap,
        "error_cents": delta,
        "error_cents_per_pair": str((Decimal(delta) / expected).quantize(Decimal("0.0001")))
        if delta is not None
        else None,
        "reconciled": not excluded and delta is not None,
        "realized_cents": None,
        "validation_samples": 0,
        "external_writes": 0,
    }


def source_check(case, result, basis):
    """Report what directly linked publications can and cannot establish for this use."""
    sources = {s["source"]: s for s in basis["sources"] if s["source"] != "quality_cases"}
    ref = basis["usage"]
    missing = []
    for name, options, kinds in (
        ("Inventory", ("sap",), ("stock",)),
        ("Product", ("windchill", "teamcenter"), ("dataset", "part", "document")),
        ("Quality", ("quality",), ("inspection",)),
        ("Purchasing", ("sap",), ("order",)),
    ):
        if not any(
            sources.get(source, {}).get("controls", {}).get("kinds", {}).get(kind)
            for source in options
            for kind in kinds
        ):
            missing.append(name)
    issues = []
    if not result["reference_matches"] or not result["scope_eligible"]:
        issues.append("The controlled part or trial scope differs.")
    for name, s in sources.items():
        if not s["current"] or s["held"]:
            issues.append(name + " needs a current review.")
        if s.get("controls", {}).get("drawings") != [ref["revision"]]:
            issues.append(name + " lacks a matching drawing on every linked row.")
    sap = sources.get("sap", {}).get("controls", {})
    if "usable_pieces" in sap and "Inventory" not in missing:
        if sap["usable_pieces"] is None:
            issues.append("Confirm inventory status and units before using the stock balance.")
        elif Decimal(sap["usable_pieces"]) != result["opening"]:
            issues.append("Usable pieces differ from the scenario opening balance.")
    lines = sap.get("orders", [])
    balances = sap.get("checks", {})
    ordered = None
    if lines:
        if sap["additional_lines"]:
            issues.append("Inspect the full order file. This comparison covers at most 100 lines.")
        elif any(r["unit"] != "EA" or Decimal(r["pack_size"]) != 1 for r in lines):
            issues.append("Use individual pieces for this comparison.")
        else:
            ordered = str(sum(Decimal(r["ordered"]) - Decimal(r["cancelled"]) for r in lines))
            if (
                Decimal(ordered) != case["cost"]["quantity"]
                or Decimal(ordered) != ref["requirements"]["quantity"]
            ):
                issues.append("The active order quantity differs from the planned or controlled quantity.")
        if any(r["currency"] != case["cost"]["currency"] for r in lines):
            issues.append("The order and scenario currencies differ.")
        if balances.get("Invoice price differs"):
            issues.append("An invoice differs from the order rate.")
        if balances.get("Awaiting receipt"):
            issues.append("Invoiced pieces remain unreceived.")
    return {
        "missing": missing,
        "usable_pieces": sap.get("usable_pieces"),
        "opening_pieces": result["opening"],
        "issues": issues,
        "active_order_units": ordered,
        "source_count": len(sources),
        "linked_rows": sum(s["linked_rows"] for s in sources.values()),
        "dependency_rows": sum(s["dependency_rows"] for s in sources.values()),
        "invoice_checks": balances,
        "external_writes": 0,
        "realized_cents": None,
    }
