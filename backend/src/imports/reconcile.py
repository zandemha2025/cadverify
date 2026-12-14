"""Validate a complete file before any row becomes visible to a downstream reader."""

from collections import Counter, defaultdict
from datetime import UTC
from decimal import Decimal, localcontext
from graphlib import CycleError, TopologicalSorter

from src.planning.common import digest
from src.planning.schedule import _union, _without

from .contracts import effective, timestamp
from .parse import adapter, amount, read_file, validate
from .quality import quality_holds

PARENT_KINDS = {
    "receipt": {"order"},
    "schedule": {"order"},
    "reversal": {"receipt"},
    "cancellation": {"order"},
    "invoice": {"order"},
    "tax": {"order", "invoice"},
    "withdrawal": {"quote"},
    "award": {"quote"},
    "deviation": {"inspection", "nonconformance"},
    "occurrence": {"part", "product"},
    "dataset": {"part"},
    "document": {"part"},
    "change": {"part"},
}


def _reject(entry, reason):
    entry.update(status="rejected", reason=reason)


def _label(value):
    if (
        isinstance(value, str)
        and len(value) <= 160
        and all(ord(c) >= 32 and not 0xD800 <= ord(c) <= 0xDFFF for c in value)
    ):
        return value
    return ""


_ENVELOPE = frozenset({"page", "expected_pages", "complete", "mapping_version"})


def row_digest(row):
    """Page placement belongs to this delivery, independent of a record revision."""
    if _ENVELOPE.isdisjoint(row):
        return digest(row)
    return digest({key: value for key, value in row.items() if key not in _ENVELOPE})


def _records(body, previous, history, issues):
    connector = adapter(body.source)
    instant = timestamp(body.as_of)
    seen = {}
    records = []
    pages = set()
    for number, row in enumerate(read_file(body), 1):
        key = _label(row.get("source_key"))
        rev = _label(row.get("revision"))
        entry = {
            "row_no": number,
            "source_key": key,
            "revision": rev,
            "event_time": None,
            "normalized": {},
            "original_unit": _label(row.get("unit")) or None,
            "tombstone": False,
            "status": "accepted",
            "reason": None,
        }
        records.append(entry)
        try:
            occurred = validate(row, body, instant, connector)
        except (ValueError, OverflowError) as exc:
            entry["digest"] = digest(row)
            _reject(entry, str(exc).replace("\x00", "")[:240])
            continue
        entry.update(
            event_time=occurred,
            normalized=row,
            digest=row_digest(row),
            tombstone=row.get("tombstone") == "true",
        )
        if "page" in row:
            pages.add((int(row["page"]), int(row["expected_pages"])))
        if key in seen:
            if seen[key]["digest"] != entry["digest"]:
                _reject(entry, "Conflicting records for the same source key")
                _reject(seen[key], "Conflicting records for the same source key")
            else:
                entry["status"] = "duplicate"
            continue
        seen[key] = entry
        prior = previous.get(key)
        old = history.get((key, rev))
        if old and old != entry["digest"]:
            _reject(entry, "Same revision has different contents")
        elif prior:
            if prior["revision"] == rev:
                if prior["digest"] == entry["digest"]:
                    entry["status"] = "unchanged"
                else:
                    _reject(entry, "Same revision has different contents")
            elif prior["event_time"] >= occurred or (
                rev.isdigit() and prior["revision"].isdigit() and int(rev) <= int(prior["revision"])
            ):
                _reject(entry, "Stale or ambiguous revision")
            elif prior["normalized"]["kind"] != row["kind"]:
                _reject(entry, "Record kind changed for an existing key")
            elif prior["normalized"].get("usage_id") != row.get("usage_id"):
                _reject(entry, "Controlled usage identity changed")
        elif entry["tombstone"]:
            _reject(entry, "Cannot remove an unknown key")
    if pages:
        expected = {x[1] for x in pages}
        if (
            len(expected) != 1
            or {x[0] for x in pages} != set(range(1, max(expected) + 1))
            or any("page" not in row["normalized"] for row in records)
        ):
            issues.append("Incomplete or inconsistent page sequence.")
    if set(previous) - set(seen):
        issues.append("Prior keys are absent. Include every key or an explicit tombstone.")
    if body.expected_rows != len(records) - sum(e["status"] == "duplicate" for e in records):
        issues.append("The number of distinct source lines differs from the control count.")
    if not body.complete:
        issues.append("Source export is incomplete.")
    return records, seen


def _quote_terms(row):
    """Match the buyer's requirements independently of each supplier's prices and record revision."""
    identifiers = (
        "site_id", "usage_id", "usage_version", "program", "region",
        "document", "line", "part_id", "drawing", "iteration", "sha256",
        "configuration", "variant", "rule", "revision_rule", "alternative", "occurrence",
        "material_class", "finish", "unit", "currency", "terms", "exclusions",
    )
    terms = {key: row[key] for key in identifiers if key in row}
    for key in ("quantity", "annual_volume", "units_per_parent"):
        if key in row:
            terms[key] = Decimal(row[key])
    return frozenset(terms.items())


def _links(entries, issues):
    active = {
        key: e["normalized"] for key, e in entries.items() if not e["tombstone"] and e["status"] != "rejected"
    }
    products = defaultdict(list)
    for key, row in active.items():
        if row["kind"] in ("product", "part"):
            products[row["part_id"]].append(key)
    for entry in entries.values():
        row = entry["normalized"]
        if (
            row.get("kind") in ("stock", "order", "quote")
            and not entry["tombstone"]
            and products
            and row["part_id"] not in products
        ):
            _reject(entry, "Product reference is missing or ambiguous")
    tree = TopologicalSorter()
    order_lines = set()
    packs = defaultdict(set)
    alternatives = {}
    withdrawn_at = {}
    awards = []
    for key, row in active.items():
        entry = entries[key]
        kind = row["kind"]
        if kind in ("product", "part") and len(products[row["part_id"]]) > 1:
            _reject(entry, "Ambiguous product revision or iteration")
        if (kind in ("stock", "order") or (kind == "quote" and products)) and len(
            products.get(row["part_id"], [])
        ) != 1:
            _reject(entry, "Product reference is missing or ambiguous")
        if kind in ("order", "stock"):
            packs[row["part_id"], row["site_id"]].add((row["unit"], Decimal(row.get("pack_size", "1"))))
            if len(products[row["part_id"]]) == 1:
                material = active[products[row["part_id"]][0]]
                if material.get("unit", row["unit"]) != row["unit"] or (
                    "pack_size" in material
                    and Decimal(material["pack_size"]) != Decimal(row.get("pack_size", "1"))
                ):
                    _reject(entry, "Base material and commercial line disagree on unit or pack size")
        if kind == "order":
            line = row["site_id"], row["document"], row["line"]
            if line in order_lines:
                _reject(entry, "Duplicate purchase order line at this site")
            order_lines.add(line)
        if row.get("parent_assembly"):
            parent = products.get(row["parent_assembly"])
            if not parent or len(parent) != 1:
                _reject(entry, "Missing assembly")
            else:
                tree.add(key, parent[0])
        if kind in PARENT_KINDS:
            parent = active.get(row["parent_key"])
            if not parent or parent["kind"] not in PARENT_KINDS[kind]:
                _reject(entry, "Missing or incompatible parent")
                continue
            if kind in (
                "receipt",
                "reversal",
                "cancellation",
                "tax",
                "invoice",
                "schedule",
                "award",
                "withdrawal",
            ):
                if any(row[k] != parent.get(k) for k in ("part_id", "site_id", "unit") if k in row) or (
                    ("quantity" in row or "pack_size" in row)
                    and Decimal(row.get("pack_size", "1")) != Decimal(parent.get("pack_size", "1"))
                ):
                    _reject(entry, "Commercial units, pack or site do not match the parent")
                if any(row.get(k) != parent.get(k) for k in ("usage_id", "usage_version", "drawing")) and (
                    kind != "withdrawal" or parent.get("usage_id") or row.get("usage_id")
                ):
                    _reject(entry, "Commercial event belongs to a different usage or drawing")
                if kind in ("award", "withdrawal"):
                    event_terms, quoted_terms = _quote_terms(row), _quote_terms(parent)
                    # A withdrawal may name just its parent. An award must confirm the same scope.
                    matches = event_terms == quoted_terms if kind == "award" else event_terms <= quoted_terms
                    if not matches or any(
                        row[k] != parent.get(k)
                        for k in ("supplier_site_id", "supplier_parent", "quote_id")
                        if k in row
                    ):
                        _reject(entry, "Commercial event does not match the quote and recipient")
                if kind == "award":
                    if parent.get("status") != "active" or not effective(
                        parent, timestamp(row["event_time"])
                    ):
                        _reject(entry, "Quote was inactive at the time of award")
                    if any(
                        Decimal(row[k]) != Decimal(parent[k])
                        for k in ("unit_price", "lot_charge", "tooling")
                        if k in row
                    ):
                        _reject(entry, "Award differs from this quote's quantity or amount")
                if row.get("currency", parent.get("currency")) != parent.get("currency"):
                    _reject(entry, "Commercial currency differs from the parent")
                if row["event_time"] < parent["event_time"]:
                    _reject(entry, "Child event predates its parent")
                if entry["status"] != "rejected":
                    if kind == "withdrawal":
                        quote = row["parent_key"]
                        when = entry["event_time"]
                        withdrawn_at[quote] = min(when, withdrawn_at.get(quote, when))
                    elif kind == "award":
                        awards.append(entry)
            if kind == "deviation" and any(
                row.get(k) != parent.get(k)
                for k in ("part_id", "site_id", "drawing", "lot", "usage_id", "usage_version")
            ):
                _reject(entry, "Deviation does not match the affected lot and drawing")
            if kind == "deviation" and row["event_time"] < parent["event_time"]:
                _reject(entry, "Deviation predates the inspected revision")
            if kind == "occurrence":
                if "alternative" in row:
                    group = (row.get("site_id"), row["parent_key"])
                    if alternatives.setdefault(group, row["alternative"]) != row["alternative"]:
                        _reject(entry, "Choose one BOM alternative for this parent and site")
                child = active.get(row["child_key"])
                if not child or child["kind"] not in ("part", "product"):
                    _reject(entry, "Missing critical BOM child")
                elif any(
                    row.get(k) != linked.get(k) for linked in (child, parent) for k in ("variant", "rule")
                ):
                    _reject(entry, "BOM configuration differs")
                else:
                    tree.add(row["child_key"], row["parent_key"])
            elif kind in ("dataset", "document", "change") and (
                row.get("part_id") != parent.get("part_id")
                or any(row.get(k) != parent.get(k) for k in ("rule", "variant", "iteration"))
            ):
                _reject(entry, "Document, dataset or change belongs to a different item or configuration")
    if any(len(sizes) > 1 for sizes in packs.values()):
        issues.append("Mixed units or pack sizes for one item at a site.")
    # Reconcile the entire snapshot, including unchanged awards and withdrawals, in either file order.
    for award in awards:
        cutoff = withdrawn_at.get(award["normalized"]["parent_key"])
        if cutoff is not None and award["event_time"] >= cutoff:
            _reject(award, "Quote withdrawn at or before award")
    active = {key: row for key, row in active.items() if entries[key]["status"] != "rejected"}
    try:
        return active, list(tree.static_order())
    except CycleError:
        issues.append("Cyclic assembly.")
        return active, []


def _purchasing(active, issues):
    received = defaultdict(Decimal)
    reversed_units = defaultdict(Decimal)
    cancelled = defaultdict(Decimal)
    scheduled = defaultdict(Decimal)
    invoices = defaultdict(Decimal)
    invoiced = defaultdict(Decimal)
    taxes = defaultdict(Decimal)
    for row in active.values():
        qty = Decimal(row.get("quantity", "0"))
        if row["kind"] == "receipt":
            received[row["parent_key"]] += qty
        if row["kind"] == "reversal" and row["parent_key"] in active:
            prior = active[row["parent_key"]]
            if prior["kind"] == "receipt":
                reversed_units[row["parent_key"]] += qty
                received[prior["parent_key"]] -= qty
        if row["kind"] == "cancellation":
            cancelled[row["parent_key"]] += qty
        if row["kind"] == "schedule":
            scheduled[row["parent_key"]] += qty
        if row["kind"] == "invoice":
            invoiced[row["parent_key"]] += qty
            invoices[row["parent_key"]] += qty * Decimal(row["unit_price"])
        if row["kind"] == "tax":
            parent = active.get(row["parent_key"])
            if parent:
                order = parent["parent_key"] if parent["kind"] == "invoice" else row["parent_key"]
                taxes[order] += qty * Decimal(row["unit_price"])
    if any(q > Decimal(active[key]["quantity"]) for key, q in reversed_units.items()):
        issues.append("Reversal exceeds the referenced receipt.")
    orders = []
    for key, row in active.items():
        if row["kind"] == "order":
            if scheduled.get(key, 0) > Decimal(row["quantity"]):
                issues.append("Scheduled quantity exceeds the purchase order line.")
            remaining = Decimal(row["quantity"]) - received[key] - cancelled[key]
            if remaining < 0 or received[key] < 0:
                issues.append("Receipt balance exceeds outstanding units.")
            if invoiced[key] > Decimal(row["quantity"]) - cancelled[key]:
                issues.append("Invoiced units exceed the uncancelled purchase order line.")
            orders.append(
                {
                    "key": key,
                    "document": row["document"],
                    "line": row["line"],
                    "received": str(received[key]),
                    "cancelled": str(cancelled[key]),
                    "outstanding": str(remaining),
                    "unit": row["unit"],
                    "currency": row["currency"],
                    **({"scheduled": str(scheduled[key])} if key in scheduled else {}),
                    **(
                        {
                            "invoiced_amount": str(invoices[key]),
                            "invoiced_units": str(invoiced[key]),
                            "pending_receipt_units": str(max(0, invoiced[key] - received[key])),
                        }
                        if key in invoices
                        else {}
                    ),
                    **({"tax_amount": str(taxes[key])} if key in taxes else {}),
                }
            )
    return {"orders": orders}


def _plant_time(rows, issues):
    calendars = defaultdict(lambda: defaultdict(list))
    operations = defaultdict(list)
    for row in rows:
        start, end = [int(timestamp(row[k]).timestamp()) for k in ("start", "end")]
        key = row["site_id"], row["resource"]
        calendars[key][row["kind"]].append((start, end))
        if row["kind"] == "operation":
            setup = int(Decimal(row["setup_minutes"]))
            run = int(Decimal(row["run_minutes"]))
            operations[key].append((start, end, setup, run))
    durations = []
    for (site, resource), events in sorted(calendars.items()):
        free = _union(events.pop("shift", []))
        total = sum(b - a for a, b in free) // 60
        # A reservation blocks new work but may cover this very operation. Only stops remove run time.
        outages = iter(_union(events.get("downtime", []) + events.get("maintenance", [])))
        stop = next(outages, None)
        setup_total = run_total = 0
        shift = 0
        previous_end = None
        for start, end, setup, run in sorted(operations[site, resource]):
            setup_total += setup
            run_total += run
            while shift < len(free) and free[shift][1] <= start:
                shift += 1
            if shift == len(free) or free[shift][0] > start or end > free[shift][1]:
                issues.append("An operation falls outside the staffed calendar.")
            if previous_end is not None and previous_end > start:
                issues.append("Two operations overlap on one resource.")
            previous_end = end
            available = end - start
            while stop and stop[0] < end:
                available -= max(0, min(end, stop[1]) - max(start, stop[0]))
                if stop[1] > end:
                    break
                stop = next(outages, None)
            if (setup + run) * 60 > available:
                issues.append("Setup and run time exceed the operating minutes available after stops.")
        for a, b in _union([span for ranges in events.values() for span in ranges]):
            free = _without(free, a, b)
        usable = sum(b - a for a, b in free) // 60
        durations.append(
            {
                "site": site,
                "resource": resource,
                "staffed_min": total,
                "free_min": usable,
                "blocked_min": total - usable,
                "setup_min": setup_total,
                "run_min": run_total,
                "free_epoch_min": [[a // 60, b // 60] for a, b in free],
            }
        )
    return {"resources": durations}


def _sourcing(rows, as_of):
    withdrawn = {r["parent_key"] for r in rows if r["kind"] == "withdrawal"}
    terms = set()
    offers = []
    for row in rows:
        if row["kind"] != "quote":
            continue
        current = row["status"] == "active" and row["source_key"] not in withdrawn and effective(row, as_of)
        if current:
            terms.add((_quote_terms(row), Decimal(row.get("pack_size", "1"))))
        total = (
            Decimal(row["quantity"]) * Decimal(row["unit_price"])
            + Decimal(row["lot_charge"])
            + Decimal(row["tooling"])
        )
        offers.append(
            {
                "key": row["source_key"],
                "site": row["supplier_site_id"],
                "parent": row["supplier_parent"],
                "active": current,
                "quantity": row["quantity"],
                "unit": row["unit"],
                "currency": row["currency"],
                "unit_price": row["unit_price"],
                "lot_charge": row["lot_charge"],
                "tooling": row["tooling"],
                "total": str(total),
            }
        )
    sites = [o["site"] for o in offers if o["active"]]
    return {
        "offers": offers,
        "comparable_terms": len(terms) == 1 and len(sites) == len(set(sites)) > 1,
        "award_authorized": False,
    }


def _quality(rows, as_of):
    held = quality_holds(rows, as_of, authorized=False)
    return {
        "held_lots": sorted({r["lot"] for r in held}),
        "held_inspections": held,
        "release_authorized": False,
    }


def _summary(source, active, as_of, ordering, issues):
    if source == "sap":
        return _purchasing(active, issues)
    if source in ("teamcenter", "windchill"):
        return {
            "parent_first": ordering,
            "configured_items": sum(row["kind"] == "part" for row in active.values()),
            "dataset_digests": {k: r["sha256"] for k, r in active.items() if r["kind"] == "dataset"},
        }
    rows = list(active.values())
    if source == "mes":
        return _plant_time(rows, issues)
    if source == "sourcing":
        return _sourcing(rows, as_of)
    return _quality(rows, as_of)


def _totals(records, body, issues):
    quantities = defaultdict(Decimal)
    money = defaultdict(Decimal)
    amounts = defaultdict(lambda: [Decimal(0), Decimal(0)])
    unpriced = set()
    for item in records:
        row = item["normalized"]
        if item["status"] in ("rejected", "duplicate") or item["tombstone"] or "quantity" not in row:
            continue
        currency = row.get("currency", "")
        unit = row["unit"]
        key = row["kind"]
        qty = Decimal(row["quantity"])
        quantities[f"{key}/{unit}"] += qty
        amounts[key, currency, unit][0] += qty
        if currency and "unit_price" in row:
            price = Decimal(row["unit_price"])
            money[currency] += qty * price
            amounts[key, currency, unit][1] += qty * price
        else:
            unpriced.add((key, currency, unit))
    for controls, result in ((body.quantity_totals, quantities), (body.currency_totals, money)):
        if controls and {k: amount(v) for k, v in controls.items()} != dict(result):
            issues.append("Control totals differ. Check quantities, units and currencies.")
    return [
        {
            "kind": key,
            "currency": c,
            "unit": u,
            "quantity": str(q),
            "amount": None if (key, c, u) in unpriced else str(p),
        }
        for (key, c, u), (q, p) in sorted(amounts.items())
    ]


def reconcile(body, previous, history):
    issues = []
    records, seen = _records(body, previous, history, issues)
    active, ordering = _links(seen, issues)
    with localcontext() as decimal:
        decimal.prec = 48
        summary = _summary(body.source, active, timestamp(body.as_of).astimezone(UTC), ordering, issues)
        totals = _totals(records, body, issues)
    counts = Counter(row["status"] for row in records)
    rejected = [
        {"row": r["row_no"], "key": r["source_key"], "reason": r["reason"]}
        for r in records
        if r["status"] == "rejected"
    ]
    report = {
        "counts": {
            "received": len(records),
            "accepted": counts["accepted"],
            "unchanged": counts["unchanged"] + counts["duplicate"],
            "rejected": len(rejected),
            "duplicates": counts["duplicate"],
        },
        "rejects": rejected[:100],
        "totals_by_currency_unit": totals,
        "summary": summary,
        "issues": list(dict.fromkeys(issues)),
        "publishable": not issues and not rejected,
    }
    return records, report
