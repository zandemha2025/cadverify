"""Emit a complete POST /planning/preview body or exercise it locally with synthetic CSV rows."""

import argparse
import csv
import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from src.planning.assumptions import require_confirmations
from src.planning.contracts import (
    Chemistry,
    Demand,
    FamilyUse,
    Invoice,
    Movement,
    Plant,
    Preview,
)
from src.planning.evaluate import evaluate
from src.planning.examples import EXAMPLES, preview_body
from src.planning.worksheets import MODELS, exceeds_worksheet_limit, worksheet

TABLES = {
    "uses": FamilyUse,
    "invoices": Invoice,
    "demand": Demand,
    "evidence": Chemistry,
    "movements": Movement,
    "plants": Plant,
}


def rows(path, table):
    if path.stat().st_size > 2_000_000:
        raise ValueError("Use a CSV smaller than two megabytes.")
    fields = TABLES[table].model_json_schema()["properties"]
    texts = {
        k for k, spec in fields.items() if any(t.get("type") == "string" for t in spec.get("anyOf", [spec]))
    }
    records = []
    with path.open(encoding="utf-8-sig", newline="") as file:
        reader = csv.DictReader(file, strict=True)
        headers = reader.fieldnames or []
        if not headers or len(set(headers)) != len(headers) or set(headers) - set(fields):
            raise ValueError("Expected unique field names from the requested table.")
        for n, row in enumerate(reader, 2):
            if None in row or None in row.values():
                raise ValueError(f"Row {n} has a different number of fields.")
            try:
                record = {k: v if k in texts else json.loads(v) for k, v in row.items() if v != ""}
                records.append(TABLES[table].model_validate(record).model_dump(exclude_unset=True))
            except ValueError as exc:
                raise ValueError(f"Invalid field or unit on row {n}.") from exc
    if not records:
        raise ValueError("Expected at least one data row.")
    return records


def load(name, overrides):
    body = preview_body(name)
    sector = body["inputs"][body["sector"]]
    seen = set()
    for table, path in overrides:
        if (
            table not in TABLES
            or table in seen
            or (table in ("plants", "movements")) != (body["sector"] == "spares")
        ):
            raise ValueError("Select a unique table for this sector.")
        seen.add(table)
        sector[table] = rows(Path(path), table)
    validated = Preview.model_validate(body)
    inputs = validated.inputs.model_dump(exclude_unset=True)
    require_confirmations(inputs)
    if len(json.dumps(inputs).encode()) > 2_000_000:
        raise ValueError("Reduce the scenario to two megabytes.")
    return validated.model_dump(exclude_unset=True)


def load_worksheets(body, sheets):
    seen = set()
    for table, path in sheets:
        if table not in MODELS or table in seen:
            raise ValueError("Choose each worksheet once.")
        seen.add(table)
        with Path(path).open("rb") as stream:
            raw = stream.read(500_001)
        if len(raw) > 500_000:
            raise ValueError("Choose a worksheet no larger than 500,000 bytes.")
        source = {"csv": raw.decode("utf-8"), "file_sha256": hashlib.sha256(raw).hexdigest()}
        body["inputs"] = worksheet(body["sector"], body["inputs"], table, source)
        if exceeds_worksheet_limit(body["inputs"]):
            raise ValueError("Reduce the combined sheets and assumptions to one megabyte.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name", choices=EXAMPLES)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--template", choices=MODELS, help="Print current scenario worksheet CSV")
    mode.add_argument("--table", choices=TABLES, help="Print a synthetic CSV example")
    mode.add_argument(
        "--evaluate", action="store_true", help="Calculate locally instead of emitting the body"
    )
    parser.add_argument("--replace", nargs=2, action="append", default=[], metavar=("TABLE", "FILE"))
    parser.add_argument(
        "--worksheet",
        nargs=2,
        action="append",
        default=[],
        metavar=("TABLE", "FILE"),
        help="Apply a UTF-8 worksheet using the signed planning screen's parser",
    )
    args = parser.parse_args()
    if args.template:
        if args.replace or args.worksheet:
            parser.error("Templates use only bundled fictional records.")
        body = preview_body(args.name)
        try:
            csv_text = worksheet(body["sector"], body["inputs"], args.template)["csv"]
        except ValueError as exc:
            parser.error(str(exc))
        sys.stdout.buffer.write(csv_text.encode("utf-8"))
        return
    if args.worksheet and (args.table or args.replace):
        parser.error("Use worksheet files separately from the legacy CSV format.")
    if args.table:
        if args.replace:
            parser.error("CSV export is available only for the bundled synthetic examples.")
        body = preview_body(args.name)
        values = body["inputs"][body["sector"]].get(args.table)
        if not values or not isinstance(values, list):
            parser.error("The selected example does not include this table.")
        columns = list(dict.fromkeys(key for row in values for key in row))
        writer = csv.DictWriter(sys.stdout, fieldnames=columns)
        writer.writeheader()
        for row in values:
            writer.writerow(
                {key: value if isinstance(value, str) else json.dumps(value) for key, value in row.items()}
            )
        return
    try:
        body = load(args.name, args.replace)
        if args.worksheet:
            try:
                load_worksheets(body, args.worksheet)
            except UnicodeDecodeError:
                parser.error("Choose a UTF-8 CSV file.")
            except ValueError as exc:
                parser.error(str(exc))
            body = Preview.model_validate(body).model_dump(exclude_unset=True)
        result = evaluate(body["sector"], body["inputs"]) if args.evaluate else body
        print(json.dumps(result, indent=2, allow_nan=False, ensure_ascii=False))
    except (ValueError, OSError, csv.Error) as exc:
        parser.error(f"Could not prepare the selected planning case ({type(exc).__name__}).")


if __name__ == "__main__":
    main()
