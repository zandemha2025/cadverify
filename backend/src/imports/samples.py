"""Complete fictional files for each supported local exchange."""

import csv
import io
import json
from datetime import UTC, datetime, timedelta

from .practice import MARKER


def sample(source):
    today = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    event = (today - timedelta(days=1)).isoformat()
    expires = (today + timedelta(days=14)).isoformat()
    rows = []
    part = "000017"
    site = "SITE-A"

    def add(kind, key, **fields):
        rows.append(
            {
                "kind": kind,
                "source_key": key,
                "revision": "0001",
                "event_time": event,
                "site_id": site,
                "part_id": part,
                **fields,
                MARKER: "Yes",
            }
        )

    if source == "sap":
        add("product", "000017", description="Training label holder")
        add("stock", "000018", unit="EA", quantity="0", stock_status="usable")
        add(
            "order",
            "000019",
            document="000070",
            line="0010",
            unit="EA",
            quantity="10",
            currency="USD",
            unit_price="9.25",
        )
        add("receipt", "000020", parent_key="000019", unit="EA", quantity="6")
        add("reversal", "000021", parent_key="000020", unit="EA", quantity="2")
    elif source in {"windchill", "teamcenter"}:
        common = {
            "iteration": "01",
            "lifecycle": "released",
            "variant": "trial",
            "rule": "as-built",
            "valid_until": expires,
        }
        add("part", "parent", description="Fixture", document="D-01", **common)
        add("part", "insert", part_id="000018", description="Gauge insert", document="D-02", **common)
        add("occurrence", "line-1", parent_key="parent", child_key="insert", unit="EA", quantity="2", **common)
        if source == "teamcenter":
            add(
                "dataset",
                "dataset-1",
                parent_key="insert",
                part_id="000018",
                reference="insert.step",
                sha256="b" * 64,
                **common,
            )
    elif source == "mes":
        for i, (kind, start, end) in enumerate(
            [("shift", 0, 480), ("downtime", 30, 90), ("maintenance", 60, 120), ("reservation", 120, 180)]
        ):
            base = today - timedelta(hours=10)
            add(
                kind,
                str(i),
                resource="Mill 01",
                start=(base + timedelta(minutes=start)).isoformat(),
                end=(base + timedelta(minutes=end)).isoformat(),
                reason="Practice schedule",
            )
    elif source == "sourcing":
        for number, amount in [("001", "7.25"), ("002", "8.00")]:
            add(
                "quote",
                "offer-" + number,
                quote_id=number,
                supplier_site_id="Shop-" + number,
                supplier_parent="Group-" + number,
                quantity="10",
                unit="EA",
                currency="USD",
                unit_price=amount,
                finish="plain",
                terms="EXW",
                valid_until=expires,
                lot_charge="25",
                tooling="0",
                exclusions="none",
                drawing="B",
                line="1",
                status="active",
            )
    elif source == "quality":
        for number, disposition in [("01", "pass"), ("02", "fail")]:
            add(
                "inspection",
                "report-" + number,
                lot="H-" + number,
                inspection_plan="I-01",
                characteristic="length",
                drawing="B",
                sample_count="5",
                unit="MM",
                result="25.10",
                disposition=disposition,
                first_article=disposition,
                certificate="Record-" + number,
            )
    if source in {"sap", "mes", "quality"}:
        output = io.StringIO(newline="")
        writer = csv.DictWriter(
            output, fieldnames=list(dict.fromkeys(k for row in rows for k in row)), lineterminator="\n"
        )
        writer.writeheader()
        writer.writerows(rows)
        content = output.getvalue()
        fmt = "csv"
    else:
        content = json.dumps(rows, indent=2)
        fmt = "json"
    return {
        "source": source,
        "training": True,
        "schema_version": 1,
        "as_of": today.isoformat(),
        "cursor": "local-" + today.date().isoformat(),
        "complete": True,
        "expected_rows": len(rows),
        "allowed_sites": [site],
        "format": fmt,
        "content": content,
    }
