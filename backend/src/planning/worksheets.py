"""Bounded, synthetic worksheet replacement. The CSV travels with the immutable scenario inputs."""

import csv
import hashlib
import io
import json
import re
from collections import Counter
from typing import get_args

from pydantic import ValidationError

from src.services.csv_safe import safe_cell

from .assumptions import require_confirmations
from .contracts import (
    Alternative,
    Chemistry,
    Demand,
    Facility,
    FamilyUse,
    IndustrialTable,
    LotMeasurement,
    Movement,
    Plant,
    Use,
)
from .industrial import USE_ID
from .tooling import _facility, facility_request

MODELS = {
    "uses": FamilyUse,
    "demand": Demand,
    "sites": Facility,
    "evidence": Chemistry,
    "movements": Movement,
    "plants": Plant,
    "usages": Use,
    "inspections": LotMeasurement,
    "offers": Alternative,
}
# These belong to the planned job. No source row may move the run or choose the requested process.
REQUEST = ("market", "line", "process", "order_day", "transfer_day", "run_day")
LISTS = {"approved_fixtures", "permissions", "applies_to"}
IDENTITY = {"sites": ("site", "external_id"), "plants": ("name",), "evidence": ("reference",)}
COMPOSITE = {"usages": USE_ID, "offers": ("route", "plant")}
CERTIFICATE = ("baseline_sha256", "lot", "certificate", "issuer", "site")
UNIQUE_LIMIT = {"inspections": 128, "offers": 32}
INTEGERS = {
    "value",
    "horizon_day",
    "tolerance_um",
    "pieces_per_pair",
    "expires",
    "effective_day",
    "review_day",
    "week",
    "quantity",
    "day",
    "promised_day",
    "ordered_day",
    "valid_through",
    "valid_from",
    "min_mm",
    "max_mm",
}


def exceeds_worksheet_limit(inputs):
    return bool(inputs.get("sheets")) and (
        len(json.dumps(inputs, ensure_ascii=False, separators=(",", ":")).encode()) > 1_000_000
    )


def _headers(table):
    return [key for key in MODELS[table].model_fields if table != "sites" or key not in REQUEST]


def _cell(value):
    if isinstance(value, list):
        fields = [f"{v[0]}:{v[1]}" if isinstance(v, list) else v for v in value]
        if any("|" in v for v in fields):
            raise ValueError("Remove vertical bars inside identifiers before exporting.")
        return "|".join(fields)
    if isinstance(value, bool):
        return "yes" if value else "no"
    return value


def _value(key, value):
    if key.endswith("_cents") and re.fullmatch(r"[0-9]{1,13}", value):
        return int(value)
    if key in INTEGERS:
        if not re.fullmatch(r"-?[0-9]{1,10}", value):
            raise ValueError
        return int(value)
    if key in {"reviewed", "confirmed"}:
        if value.lower() not in {"true", "false", "yes", "no"}:
            raise ValueError
        return value.lower() in {"true", "yes"}
    if key in LISTS:
        return [v.strip() for v in value.split("|")]
    if key == "suspensions":
        spans = [v.split(":") for v in value.split("|")]
        return [[_value("day", v) for v in span] for span in spans]
    if value.startswith(("=", "+", "@", "-")):
        raise ValueError
    return value


def _read(table, source, request):
    raw = source["csv"].encode()
    if len(raw) > 500_000 or hashlib.sha256(raw).hexdigest() != source["file_sha256"]:
        raise ValueError("Choose the unchanged UTF-8 file of at most 500,000 bytes.")
    reader = csv.reader(io.StringIO(source["csv"].removeprefix("\ufeff"), newline=""), strict=True)
    allowed = _headers(table)
    model = MODELS[table]
    try:
        headers = [h.strip().lower().replace(" ", "_") for h in next(reader, [])]
        if not headers or len(set(headers)) != len(headers) or not set(headers).issubset(allowed):
            raise ValueError("Check the column names against the template. Each column must appear once.")
        seen = {}
        records = []
        count = 0
        for fields in reader:
            if not fields:
                continue
            count += 1
            if count > 1000:
                raise ValueError("Use at most 1,000 data rows.")
            position = f"Row {reader.line_num}"
            if len(fields) != len(headers):
                raise ValueError(f"{position} has a different number of columns.")
            row = dict(request) if table == "sites" else {}
            for key, text in zip(headers, fields, strict=True):
                value = text.strip()
                if not value:
                    if model.model_fields[key].is_required():
                        row[key] = None
                    continue
                try:
                    row[key] = _value(key, value)
                except ValueError:
                    raise ValueError(f"{position} has an invalid {key}. Check the template.") from None
            if table == "sites" and not row.get("external_id"):
                raise ValueError(f"{position} needs the external site ID.")
            if table == "offers":
                row.setdefault("plant", None)
            if table == "evidence":
                row.setdefault("applies_to", [])
            if table == "uses":
                row.setdefault("approved_fixtures", [])
            try:
                row = model.model_validate(row).model_dump(exclude_unset=True)
            except ValidationError as exc:
                key = exc.errors(include_input=False)[0]["loc"][0]
                raise ValueError(f"{position} has a missing or invalid {key}. Check the template.") from None
            if table in COMPOSITE:
                identities = [(table, tuple(row.get(k) for k in COMPOSITE[table]))]
            else:
                identities = [(key, row[key]) for key in IDENTITY.get(table, ("id",))]
            for pair in identities:
                if pair in seen and seen[pair] != row:
                    label = {"usages": "part use", "offers": "route at this plant"}.get(pair[0], pair[0])
                    raise ValueError(
                        f"{position} conflicts with an earlier {label}. Correct it and try again."
                    )
            if identities[0] not in seen:
                records.append(row)
                for pair in identities:
                    seen[pair] = row
                if table in UNIQUE_LIMIT and len(records) > UNIQUE_LIMIT[table]:
                    raise ValueError(f"Use at most {UNIQUE_LIMIT[table]} unique rows for {table}.")
    except csv.Error:
        raise ValueError("Check the CSV quoting, column lengths and separators.") from None
    if not records:
        raise ValueError("Include at least one data row.")
    return records, count


def _apply(case, table, source, *, replaying=False):
    target = case.get("facility", {})
    request = {key: target[key] for key in REQUEST if key in target}
    records, count = _read(table, source, request)
    receipt = {"file_sha256": source["file_sha256"], "rows": count, "unique": len(records)}
    if table == "uses":
        # Earlier sheets omitted blanks and fell back to the part revision. Only
        # restore that shape when checking an existing snapshot of those rows.
        previous = {row["id"]: row for row in case["uses"]} if replaying else {}
        for row in records:
            if not replaying or "fixture_revision" in previous.get(row["id"], {}):
                row.setdefault("fixture_revision", None)
    if table == "offers":
        return "alternatives", records, receipt
    if table == "inspections":
        evidence = case.get("evidence") or {}
        if any(row[key] != evidence.get(key) for row in records for key in CERTIFICATE):
            raise ValueError(
                "Check the lot, certificate, site, issuer and drawing baseline against the scenario."
            )
        checks = [{key: value for key, value in row.items() if key not in CERTIFICATE} for row in records]
        return "evidence", {**evidence, "checks": checks}, receipt
    if table != "sites":
        return table, records, receipt
    selected = next(
        (
            row
            for row in records
            if row["site"] == target["site"]
            and (not target.get("external_id") or row["external_id"] == target["external_id"])
        ),
        None,
    )
    job = facility_request(case)
    receipt["scope_counts"] = dict(Counter(_facility(row, job) for row in records))
    receipt["matched"] = bool(selected)
    if not selected:
        selected = {
            **request,
            "site": target["site"],
            "qualified_site": None,
            "scope": "fixture",
            "external_id": target.get("external_id"),
            "expires": None,
            "status": "unknown",
        }
    return "facility", selected, receipt


def _rows(case, table):
    if table == "sites":
        return [case["facility"]]
    if table == "offers":
        return case.get("alternatives", [])
    if table == "inspections":
        evidence = case.get("evidence") or {}
        if not all(evidence.get(key) for key in CERTIFICATE):
            raise ValueError("Load the stock replay example with a complete fictional certificate first.")
        return [
            {**check, **{key: evidence[key] for key in CERTIFICATE}} for check in evidence.get("checks", [])
        ]
    return case.get(table, [])


def worksheet(sector, inputs, table, source=None):
    if (sector == "spares") != (table in get_args(IndustrialTable)):
        raise ValueError("Choose a table for this planning exercise.")
    if inputs.get("returns"):
        raise ValueError("Start from the original estimate before replacing assumptions.")
    case = inputs[sector]
    if source is None:
        headers = _headers(table)
        stream = io.StringIO(newline="")
        writer = csv.writer(stream)
        writer.writerow(headers)
        for row in _rows(case, table):
            writer.writerow([safe_cell(_cell(row.get(k))) for k in headers])
        return {"table": table, "csv": stream.getvalue(), "synthetic": True}
    key, records, _ = _apply(case, table, source)
    updated = {**inputs, sector: {**case, key: records}, "sheets": {**inputs.get("sheets", {}), table: source}}
    require_confirmations(updated)
    return updated


def reconcile_sheets(case, sources):
    receipts = {}
    for table, source in sources.items():
        key, records, receipt = _apply(case, table, source, replaying=True)
        if case.get(key) != records:
            raise ValueError(f"The {table} worksheet no longer matches. Replace or detach it before editing.")
        receipts[table] = receipt
    return receipts
