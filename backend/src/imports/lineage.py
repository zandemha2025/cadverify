"""Row commitments and the minimal dependency set carried by a planning reference."""

from collections import Counter, defaultdict
from decimal import Decimal, localcontext

from src.planning.common import digest

from .contracts import timestamp


def staged_digest(records):
    """Also bind envelope, status and identity columns used to apply the reviewed rows."""
    return digest(
        [
            [
                r["row_no"],
                r["source_key"],
                r["revision"],
                r["event_time"].isoformat() if r["event_time"] else None,
                r["original_unit"],
                r["status"],
                r["tombstone"],
                r["digest"],
                r["normalized"],
            ]
            for r in records
        ]
    )


def preview_digest(batch):
    """Cover the policy inputs, totals, reviewer requirements and row commitment together."""
    return digest(
        [
            batch.org_id,
            batch.source,
            batch.actor_id,
            batch.parent_id,
            batch.digest,
            batch.cursor,
            batch.file_hash,
            batch.as_of.isoformat(),
            batch.schema_version,
            batch.mapping_version,
            batch.complete,
            batch.report,
            {k: v for k, v in batch.settings.items() if k != "preview_sha256"},
        ]
    )


def _order_balances(orders, keys):
    """Only net quantities on directly linked lines belong in a planning summary."""
    totals = defaultdict(lambda: defaultdict(Decimal))
    for key in sorted(keys):
        if key not in orders:
            continue
        order = orders[key]
        fields = totals[order["unit"]]
        fields["order_lines"] += 1
        for name in ("received", "outstanding", "cancelled", "pending_receipt_units", "invoiced_units"):
            if name in order:
                fields[name] += Decimal(order[name])
    return [
        {
            "unit": unit,
            "order_lines": int(values.pop("order_lines")),
            **{k: str(v) for k, v in values.items()},
        }
        for unit, values in sorted(totals.items())
    ]


def _controls(index, keys, orders):
    """Compare invoiced units only, without disclosing confidential prices or order identifiers."""
    direct = [index[k]["normalized"] for k in sorted(keys)]
    bills = defaultdict(list)
    for row in direct:
        if row["kind"] == "invoice":
            bills[row["parent_key"]].append(row)
    controls = []
    for key in sorted(keys.intersection(orders)):
        summary = orders[key]
        source = index[key]["normalized"]
        billed = bills[key]
        comparison = "No invoice"
        if billed:
            with localcontext() as context:
                context.prec = 48
                price = Decimal(source["unit_price"])
                net = Decimal(summary["invoiced_amount"])
                expected = Decimal(summary["invoiced_units"]) * price
                # Two errors in opposite directions can leave the balance unchanged.
                if not expected:
                    comparison = "No billed units"
                elif net != expected or any(Decimal(r["unit_price"]) != price for r in billed):
                    comparison = "Invoice price differs"
                elif Decimal(summary["pending_receipt_units"]):
                    comparison = "Awaiting receipt"
                else:
                    comparison = "Matches ordered rate"
        controls.append(
            {
                "comparison": comparison,
                "currency": summary["currency"],
                "unit": summary["unit"],
                "ordered": source["quantity"],
                "pack_size": source.get("pack_size", "1"),
                "received": summary["received"],
                "cancelled": summary["cancelled"],
                "invoiced": summary.get("invoiced_units"),
                "invoice_rows": len(billed),
                "tax_separate": "tax_amount" in summary,
                "line_sha256": digest(
                    [index[key]["digest"], [index[r["source_key"]]["digest"] for r in billed]]
                ),
            }
        )
    inventory = [r for r in direct if r["kind"] == "stock"]
    usable = None
    if inventory and all(
        r["unit"] == "EA"
        and Decimal(r.get("pack_size", "1")) == 1
        and r.get("stock_status") in ("usable", "reserved", "quarantined")
        for r in inventory
    ):
        usable = str(sum(Decimal(r["quantity"]) for r in inventory if r["stock_status"] == "usable"))
    return {
        "kinds": dict(Counter(r["kind"] for r in direct)),
        "usable_pieces": usable,
        "last_event": max(timestamp(r["event_time"]) for r in direct).isoformat(),
        "drawings": sorted({r.get("drawing", "") for r in direct}),
        "checks": dict(Counter(c["comparison"] for c in controls)),
        "orders": controls[:100],
        "additional_lines": max(0, len(controls) - 100),
    }


def lineage(body, records, summary):
    """Resolve identifiers within one complete file. References contain no source values."""
    indexed = {
        r["source_key"]: r for r in records if r["status"] in ("accepted", "unchanged") and not r["tombstone"]
    }
    linked = defaultdict(set)
    products = {}
    calendars = defaultdict(set)
    dependencies = defaultdict(set)
    for key, r in indexed.items():
        row = r["normalized"]
        if "usage_id" in row:
            linked[row["usage_id"]].add(key)
        if row["kind"] in ("part", "product"):
            products[row["part_id"]] = key
        if body.source == "mes":
            calendars[row["site_id"], row["resource"]].add(key)
    for key, r in indexed.items():
        row = r["normalized"]
        parent = row.get("parent_key") or products.get(row.get("parent_assembly"))
        if parent in indexed:
            dependencies[key].add(parent)
            dependencies[parent].add(key)
        if row["kind"] == "occurrence":
            dependencies[key].add(row["child_key"])
        if row["kind"] in ("order", "stock", "quote") and row["part_id"] in products:
            dependencies[key].add(products[row["part_id"]])

    result = {}
    mapping = digest([body.schema_version, body.mapping_version, body.mapping])
    orders = {order["key"]: order for order in summary.get("orders", [])}
    for usage, keys in linked.items():
        selected = keys.copy()
        if body.source == "mes":
            resources = {
                (indexed[k]["normalized"]["site_id"], indexed[k]["normalized"]["resource"]) for k in keys
            }
            for resource in resources:
                selected.update(calendars[resource])
        queue = list(selected)
        while queue:
            for key in dependencies.get(queue.pop(), ()):
                if key not in selected and key in indexed:
                    selected.add(key)
                    queue.append(key)
        rows = [indexed[key] for key in sorted(selected)]
        fields = [r["normalized"] for r in rows]
        result[usage] = {
            "linked_rows": len(keys),
            "dependency_rows": len(selected) - len(keys),
            "controls": _controls(indexed, keys, orders),
            "snapshot_hash": digest([body.source, mapping, [r["digest"] for r in rows]]),
            "valid_from": max((f["valid_from"] for f in fields if f.get("valid_from")), default=None),
            "valid_until": min((f["valid_until"] for f in fields if f.get("valid_until")), default=None),
            **({"purchasing": _order_balances(orders, keys)} if orders else {}),
        }
    return result
