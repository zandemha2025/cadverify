"""Bounded CSV and JSON parsing, with exact source identities and explicit mapping."""

import csv
import io
import json
import re
from decimal import Decimal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from src.services.connector_adapters import (
    ConnectorAdapterSettings,
    SapS4ProductBomReadOnlyAdapter,
    WindchillPartBomReadOnlyAdapter,
)

from .contracts import Preview, effective, timestamp
from .practice import MARKER

COLUMNS = frozenset(
    [
        "kind",
        "source_key",
        "revision",
        "event_time",
        "site_id",
        "part_id",
        "description",
        "unit",
        "quantity",
        "currency",
        "unit_price",
        "parent_key",
        "child_key",
        "tombstone",
        "usage_id",
        "usage_version",
        "valid_from",
        "valid_until",
        "iteration",
        "lifecycle",
        "document",
        "line",
        "stock_status",
        "pack_size",
        "alternative",
        "change_notice",
        "rule",
        "variant",
        "reference",
        "sha256",
        "resource",
        "start",
        "end",
        "reason",
        "operation",
        "disposition",
        "order",
        "setup_minutes",
        "run_minutes",
        "quote_id",
        "supplier_site_id",
        "supplier_parent",
        "terms",
        "finish",
        "lot_charge",
        "tooling",
        "exclusions",
        "drawing",
        "status",
        "lot",
        "inspection_plan",
        "characteristic",
        "sample_count",
        "result",
        "first_article",
        "certificate",
        "deviation",
        "authority",
        "material_class",
        "program",
        "parent_assembly",
        "units_per_parent",
        "annual_volume",
        "region",
        "source",
        "page",
        "expected_pages",
        "complete",
        "mapping_version",
        "approved_by",
        "revision_rule",
        "configuration",
        "occurrence",
        "file_name",
        "machine",
        "skill",
        "shift_id",
        "zone",
    ]
)
KINDS = {
    "sap": {
        "product",
        "stock",
        "order",
        "schedule",
        "receipt",
        "reversal",
        "cancellation",
        "tax",
        "invoice",
        "occurrence",
        "quote",
    },
    "windchill": {"part", "occurrence", "document", "change"},
    "teamcenter": {"part", "occurrence", "dataset", "change"},
    "mes": {"shift", "operation", "downtime", "reservation", "maintenance"},
    "sourcing": {"quote", "award", "withdrawal"},
    "quality": {"inspection", "deviation", "nonconformance"},
}
CURRENCIES = {
    "USD",
    "SAR",
    "EUR",
    "GBP",
    "CAD",
    "JPY",
    "AED",
    "CNY",
    "INR",
    "MXN",
    "VND",
    "AUD",
    "CHF",
    "KRW",
    "TWD",
}
UNITS = {"EA", "KG", "MM", "MIN", "H", "PAIR"}
DECIMAL = re.compile(r"[0-9]{1,12}(?:\.[0-9]{1,6})?$")
SHA = re.compile(r"[0-9a-f]{64}$")


def require(row, *keys):
    missing = [key for key in keys if not row.get(key)]
    if missing:
        raise ValueError("Missing " + ", ".join(missing))


def amount(value, *, whole=False, positive=False):
    if not isinstance(value, str) or not DECIMAL.fullmatch(value):
        raise ValueError("Use a nonnegative decimal string with a period")
    number = Decimal(value)
    if (whole and number != int(number)) or (positive and number <= 0):
        raise ValueError("Count must be positive and respect its unit")
    return number


def _object(pairs):
    if len(pairs) != len(dict(pairs)):
        raise ValueError("Repeated JSON field")
    return dict(pairs)


def read_file(body: Preview):
    if len(body.content.encode()) > 8_000_000 or "\x00" in body.content:
        raise ValueError("Use a UTF-8 file up to 8 MB without null bytes")
    if body.format == "json":
        data = json.loads(body.content.removeprefix("\ufeff"), object_pairs_hook=_object)
        if not isinstance(data, list) or not all(type(row) is dict for row in data):
            raise ValueError("Expected a JSON array of flat records")
        if len(data) > 10000:
            raise ValueError("At most 10,000 rows per complete snapshot")
        headers = {col for row in data for col in row}
    else:
        reader = csv.reader(io.StringIO(body.content.removeprefix("\ufeff"), newline=""), strict=True)
        header = next(reader, [])
        headers = set(header)
        if len(headers) != len(header) or "" in headers:
            raise ValueError("Missing or repeated CSV column")
        data = []
        for cols in reader:
            if len(data) >= 10000 or len(cols) != len(header):
                raise ValueError("Too many rows or inconsistent CSV column count")
            data.append(dict(zip(header, cols, strict=True)))
    if not data:
        raise ValueError("No rows found")
    mapping = body.mapping or {key: key for key in headers}
    if MARKER in headers:
        # Never map the provenance field into a commercial or operational value.
        if MARKER not in body.content or mapping.get(MARKER, MARKER) != MARKER:
            raise ValueError("Keep the ScaleCAD practice only field unchanged")
        if any(item.pop(MARKER, "Yes") != "Yes" for item in data):
            raise ValueError("Keep the ScaleCAD practice only value on example rows")
        mapping = {key: value for key, value in mapping.items() if key != MARKER}
        headers.remove(MARKER)
    if (
        set(mapping) != headers
        or len(set(mapping.values())) != len(mapping)
        or set(mapping.values()) - COLUMNS
    ):
        raise ValueError("Column mapping changed or contains unknown fields")
    if body.catalog_revision and body.source != "sap":
        raise ValueError("Catalog compatibility is available only for the material export")
    for item in data:
        row = {mapping[key]: v for key, v in item.items() if v is not None and v != ""}
        if body.catalog_revision:
            row.setdefault("kind", "product")
            row.setdefault("source_key", row.get("part_id", ""))
            row.setdefault("revision", body.catalog_revision)
            row.setdefault("event_time", body.as_of)
            row.setdefault("unit", "EA")
        yield row


def adapter(source):
    cls = {"sap": SapS4ProductBomReadOnlyAdapter, "windchill": WindchillPartBomReadOnlyAdapter}.get(source)
    return cls(ConnectorAdapterSettings(connector_id="offline")) if cls else None


def validate(row, body, as_of, connector):
    for key, value in list(row.items()):
        if (
            not isinstance(value, str)
            or not value.strip()
            or value != value.strip()
            or len(value) > (1000 if key == "description" else 160)
        ):
            raise ValueError("Use nonempty text without surrounding spaces for " + key)
        if any(ord(char) < 32 or 0xD800 <= ord(char) <= 0xDFFF for char in value):
            raise ValueError("Unexpected control character")
    require(row, "source_key", "kind", "revision", "event_time")
    kind = row["kind"]
    if kind not in KINDS[body.source]:
        raise ValueError("Unsupported record kind for this source")
    if "usage_id" in row or "usage_version" in row:
        require(row, "usage_id", "usage_version", "site_id")
        amount(row["usage_version"], whole=True, positive=True)
        if not row["usage_version"].isdigit():
            raise ValueError("Usage version must be an integer")
    if "tombstone" in row and row["tombstone"] not in ("true", "false"):
        raise ValueError("Tombstone must be true or false")
    for field in ("event_time", "start", "end", "valid_from", "valid_until"):
        if field in row:
            row[field] = timestamp(row[field]).isoformat()
    occurred = timestamp(row["event_time"])
    if occurred > as_of:
        raise ValueError("Event occurs after the snapshot")
    if row.get("valid_from") and row.get("valid_until") and row["valid_from"] >= row["valid_until"]:
        raise ValueError("Invalid effective period")
    if row.get("site_id") and row["site_id"] not in body.allowed_sites:
        raise ValueError("Location outside the file scope")
    if row.get("mapping_version", body.mapping_version) != body.mapping_version:
        raise ValueError("Mapping version changed")
    if row.get("complete", "true") != "true":
        raise ValueError("Source declares an incomplete export")
    if "page" in row or "expected_pages" in row:
        require(row, "page", "expected_pages")
        if not all(row[k].isdigit() and 1 <= int(row[k]) <= 10000 for k in ("page", "expected_pages")):
            raise ValueError("Invalid page number")
    if row.get("tombstone") == "true":
        return occurred
    if "unit" in row and row["unit"] not in UNITS:
        raise ValueError("Unsupported unit")
    if "currency" in row and row["currency"] not in CURRENCIES:
        raise ValueError("Unsupported currency")
    for key in (
        "pack_size",
        "units_per_parent",
        "sample_count",
        "annual_volume",
        "setup_minutes",
        "run_minutes",
    ):
        if key in row:
            amount(row[key], whole=True, positive=key in ("pack_size", "units_per_parent", "sample_count"))
    for key in ("lot_charge", "tooling", "unit_price"):
        if key in row:
            amount(row[key], positive=key == "unit_price")
            require(row, "currency")
    if "quantity" in row:
        require(row, "unit")
        amount(row["quantity"], whole=row["unit"] in ("EA", "PAIR"), positive=kind != "stock")
    if kind in ("product", "part"):
        require(row, "part_id")
        if connector:
            item = connector.normalize(
                [
                    {
                        "kind": kind,
                        "Number": row["part_id"],
                        "Product": row["part_id"],
                        "Revision": row["revision"],
                        "description": row.get("description"),
                    }
                ]
            )
            if item.warnings or len(item.parts) != 1 or item.parts[0].part_number != row["part_id"]:
                raise ValueError("Adapter could not verify the product identity")
    if kind in (
        "stock",
        "order",
        "receipt",
        "schedule",
        "reversal",
        "cancellation",
        "tax",
        "invoice",
        "quote",
        "award",
    ):
        require(row, "part_id", "site_id", "quantity", "unit")
        if row["unit"] not in ("EA", "KG", "PAIR"):
            raise ValueError("Unsupported commercial unit")
    if kind in ("order", "invoice", "tax", "quote", "award"):
        require(row, "currency", "unit_price")
    if kind == "order":
        require(row, "document", "line")
    if kind == "stock":
        require(row, "stock_status")
    if kind in (
        "receipt",
        "schedule",
        "reversal",
        "cancellation",
        "tax",
        "invoice",
        "withdrawal",
        "award",
        "dataset",
        "document",
        "change",
    ):
        require(row, "parent_key")
    if kind == "occurrence":
        require(row, "parent_key", "child_key", "unit", "quantity")
        if body.source == "sap":
            require(row, "alternative")
            if not effective(row, as_of):
                raise ValueError("BOM item outside its effective period")
    if body.source in ("windchill", "teamcenter"):
        require(row, "iteration", "lifecycle")
        if row["lifecycle"] != "released":
            raise ValueError("A released source revision is required")
        if body.source == "teamcenter":
            require(row, "rule", "variant")
        if kind in ("part", "document"):
            require(row, "document")
        if kind == "change":
            require(row, "change_notice")
        if kind == "dataset":
            require(row, "reference", "sha256")
            if not SHA.fullmatch(row["sha256"]):
                raise ValueError("Missing dataset digest")
        if not effective(row, as_of):
            raise ValueError("Revision outside its effective period")
    if body.source == "mes":
        require(row, "site_id", "resource", "start", "end")
        if "zone" in row:
            try:
                ZoneInfo(row["zone"])
            except (ZoneInfoNotFoundError, ValueError) as exc:
                raise ValueError("Use a known IANA time zone") from exc
        start, end = timestamp(row["start"]), timestamp(row["end"])
        if start >= end:
            raise ValueError("End must follow start")
        if any(t.second or t.microsecond for t in (start, end)):
            raise ValueError("Shift records must use whole minutes")
        if kind == "downtime":
            require(row, "reason")
        if kind == "operation":
            require(row, "order", "operation", "disposition", "setup_minutes", "run_minutes")
            work = Decimal(row["setup_minutes"]) + Decimal(row["run_minutes"])
            if work > int((end - start).total_seconds()) // 60:
                raise ValueError("Setup and run time exceed the operation window")
    if kind == "quote":
        require(row, "supplier_site_id", "quote_id")
        if body.source == "sourcing":
            require(
                row,
                "supplier_parent",
                "finish",
                "drawing",
                "line",
                "valid_until",
                "terms",
                "lot_charge",
                "tooling",
                "exclusions",
                "status",
            )
    if body.source == "quality":
        require(row, "lot", "part_id", "site_id", "drawing", "disposition")
        if kind == "inspection":
            require(
                row,
                "inspection_plan",
                "characteristic",
                "sample_count",
                "unit",
                "result",
                "first_article",
                "certificate",
            )
            amount(row["result"])
        if kind == "deviation":
            require(row, "authority", "valid_until", "parent_key")
            if row["disposition"] != "deviation":
                raise ValueError("A deviation cannot close a quality hold")
        if row["disposition"] not in ("pass", "fail", "hold", "deviation"):
            raise ValueError("Unrecognized quality disposition")
    return occurred
