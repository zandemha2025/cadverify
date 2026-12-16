"""Read-only checks for stock and paired demand. Also runs offline using only Python's standard library."""

import csv
import hashlib
import io
import json
import re
from collections import Counter

DELIMITERS = {"comma": ",", "semicolon": ";", "tab": "\t"}
PRACTICE_MARKER = "ScaleCAD practice only"
ALIASES = {
    "item": {"item", "sku", "item code", "material", "part", "part number", "part no", "style", "style code"},
    "site": {"site", "location", "plant", "warehouse", "facility", "factory"},
    "unit": {"unit", "units", "uom", "unit of measure"},
    "on_hand": {"on hand", "on hand qty", "qty on hand", "stock", "stock qty", "balance"},
    "reserved": {"reserved", "allocated", "reserved qty", "qty reserved", "committed"},
    "demand": {"demand", "required", "required qty", "qty required", "good pairs", "pairs", "pairs needed"},
    "size": {"size", "shoe size"},
    "yield_percent": {"yield", "paired yield", "yield %", "paired yield %", "yield percent"},
}
FIELDS = {
    "stock": ("item", "site", "unit", "on_hand", "reserved", "demand"),
    "pairs": ("item", "site", "unit", "size", "demand", "yield_percent"),
}


def _hash(value):
    return hashlib.sha256(value.encode()).hexdigest()


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def checksum(value):
    return hashlib.sha256(encoded(value)).hexdigest()


def _name(value, field):
    if not value or not value.isprintable() or len(value) > 120 or value[0] in "=+@-":
        raise ValueError(f"Check {field}. Supply plain text up to 120 characters.")
    return value


def _read(content, delimiter, header):
    if not content or "\x00" in content or len(content.encode()) > 8_000_000:
        raise ValueError("Use a UTF-8 text export up to 8 MB without null bytes.")
    reader = csv.reader(
        io.StringIO(content.removeprefix("\ufeff"), newline=""), delimiter=DELIMITERS[delimiter], strict=True
    )
    titles = []
    records = []
    blanks = 0
    while True:
        line = reader.line_num + 1
        cells = next(reader, None)
        if cells is None:
            break
        if len(cells) > 80:
            raise ValueError("A record exceeds 80 columns. Check the separator and quoting.")
        if line < header:
            continue
        if line == header:
            if not 2 <= len(cells) <= 80:
                raise ValueError("Choose the correct separator and header line. Use 2 to 80 named columns.")
            titles = [_name(t.strip(), "column names") for t in cells]
            if len({t.casefold() for t in titles}) != len(cells):
                raise ValueError("Repeated column names. Rename them in the export first.")
            continue
        if len(records) + blanks >= 10000:
            raise ValueError("Use at most 10,000 records, including blank rows.")
        if not any(s.strip() for s in cells):
            blanks += 1
            continue
        records.append((line, cells))
    if not titles or not records:
        raise ValueError("Choose a header line followed by at least one data row.")
    return titles, records, blanks


def _column_key(title):
    return re.sub(r"[_\s-]+", " ", title.casefold())


def _matches(titles, field):
    return [t for t in titles if _column_key(t) in ALIASES[field]]


def _has_marker(titles):
    return any(_column_key(t) == PRACTICE_MARKER.casefold() for t in titles)


def is_practice(evidence):
    """Classify old receipts without changing the policy covered by their digest."""
    policy = evidence["policy"]
    return bool(
        policy.get("sample") or _has_marker(evidence["ignored"]) or _has_marker(policy["mapping"].values())
    )


def columns(content, kind, delimiter, header):
    titles, records, blanks = _read(content, delimiter, header)
    mapping = {}
    for field in FIELDS[kind]:
        matches = _matches(titles, field)
        if len(matches) == 1:
            mapping[field] = matches[0]
    return {"headers": titles, "mapping": mapping, "records": len(records), "blank_rows": blanks}


def _validate(titles, policy):
    stock = policy["kind"] == "stock"
    fields = set(FIELDS[policy["kind"]])
    mapping = policy["mapping"]
    if (
        len(set(mapping.values())) != len(mapping)
        or set(mapping.values()) - set(titles)
        or set(mapping) - fields
    ):
        raise ValueError("Use each column once and verify that all chosen headers still exist.")
    if stock and (policy.get("capacity") is not None or policy.get("assumed_yield") is not None):
        raise ValueError("Capacity and yield apply only to pairs.")
    if not stock and policy.get("reservations_excluded"):
        raise ValueError("Reservations apply only to inventory.")
    alternatives = {"unit": policy.get("unit_confirmed"), "site": policy.get("single_site")}
    if stock:
        alternatives["reserved"] = policy.get("reservations_excluded")
    else:
        alternatives["yield_percent"] = policy.get("assumed_yield")
    for field in sorted(fields):
        if bool(alternatives.get(field)) == (field in mapping):
            raise ValueError(f"Choose one source for {field}. Check the column and any file-wide assumption.")
        if field not in mapping and _matches(titles, field):
            raise ValueError(f"Map the existing {field} column instead of applying a shared assumption.")
    if policy.get("single_site"):
        _name(policy["single_site"].strip(), "site")


def _whole(s, field, numbers):
    pattern = {
        "plain": r"[0-9]+",
        "period": r"(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.0+)?",
        "comma": r"(?:[0-9]+|[0-9]{1,3}(?:\.[0-9]{3})+)(?:,0+)?",
    }[numbers]
    if len(s) > 24 or not re.fullmatch(pattern, s):
        raise ValueError(
            f"Check {field}. Use a whole count with the selected number format. Enter 0 only for a known zero."
        )
    value = int(s.replace(",", "").split(".")[0] if numbers == "period" else s.replace(".", "").split(",")[0])
    if value > 100_000_000:
        raise ValueError(f"Check {field}. Counts cannot exceed 100,000,000.")
    return value


def stock_balance(on_hand: int, reserved: int, demand: int) -> dict[str, int]:
    available = on_hand - reserved
    return {"available": available, "gap": max(0, demand - available)}


def pair_starts(demand: int, yield_percent: int) -> int:
    return (100 * demand + yield_percent - 1) // yield_percent


def start_shortage(starts: int, capacity: int | None) -> int | None:
    return None if capacity is None else max(0, starts - capacity)


def _check(cells, policy):
    stock = policy["kind"] == "stock"
    values = {name: _name(cells[name], name) for name in (("item",) if stock else ("item", "size"))}
    values["site"] = _name(cells["site"] if "site" in cells else policy["single_site"].strip(), "site")
    unit = cells.get("unit", "EA" if stock else "PAIR").upper()
    if stock and unit not in {"EA", "EACH", "PCS", "PC", "PIECE", "PIECES"}:
        raise ValueError("Use individual pieces. Convert packs explicitly before checking stock.")
    if not stock and unit not in {"PAIR", "PAIRS", "PR"}:
        raise ValueError("Use usable pairs. Individual shoes and packs are different units.")
    values["unit"] = "EA" if stock else "PAIR"
    demand = _whole(cells["demand"], "demand", policy["numbers"])
    values["demand"] = demand
    if stock:
        hand = _whole(cells["on_hand"], "on hand", policy["numbers"])
        reserved = _whole(cells.get("reserved", "0"), "reserved", policy["numbers"])
        values.update(on_hand=hand, reserved=reserved)
        return values, stock_balance(hand, reserved, demand)
    percent = cells.get("yield_percent", str(policy.get("assumed_yield"))).removesuffix("%").strip()
    if not re.fullmatch(r"[0-9]{1,3}", percent) or not 1 <= int(percent) <= 100:
        raise ValueError("Use a whole percent yield between 1 and 100, such as 90%.")
    values["yield_percent"] = int(percent)
    return values, {"starts": pair_starts(demand, values["yield_percent"])}


def calculate(content, policy):
    return _calculate(content, policy, replay_v1=False)


def _calculate(content, policy, *, replay_v1):
    titles, records, blanks = _read(content, policy["delimiter"], policy["header"])
    _validate(titles, policy)
    # Preserve v1 receipt IDs for unchanged ordinary sheets and literal markers.
    literal = PRACTICE_MARKER in titles
    reformatted = not replay_v1 and not literal and _has_marker(titles)
    if literal or reformatted:
        policy = {**policy, "sample": True}
    mapping = policy["mapping"]
    positions = {field: titles.index(title) for field, title in mapping.items()}
    rows = []
    for line, cells in records:
        row = {
            "line": line,
            "row_sha256": checksum(cells),
            "fields": {},
            "values": {},
            "result": None,
            "reason": None,
        }
        try:
            if len(cells) != len(titles):
                raise ValueError(
                    f"Expected {len(titles)} columns. Check separators, quoting or a report footer."
                )
            selected = {key: cells[i].strip() for key, i in positions.items()}
            if any(len(cell) > 160 for cell in selected.values()):
                raise ValueError("A selected cell exceeds 160 characters. Check your mapping.")
            row["fields"] = selected
            row["values"], row["result"] = _check(selected, policy)
        except ValueError as error:
            row["reason"] = str(error)
        rows.append(row)

    stock = policy["kind"] == "stock"
    identity = ("site", "item") if stock else ("site", "item", "size")
    keys = [tuple(row["values"].get(k) for k in identity) for row in rows]
    counts = Counter(keys)
    shared = policy.get("capacity") is not None
    locations = {key[0] for key in keys if key[0] is not None}
    for row, key in zip(rows, keys, strict=True):
        if row["reason"]:
            continue
        if counts[key] > 1:
            row.update(
                reason="Repeated " + ", ".join(identity) + ". Reconcile to one row per combination.",
                result=None,
            )
        elif shared and len(locations) > 1:
            row.update(
                reason="A shared start limit requires one site. Split by site or remove the limit.",
                result=None,
            )

    summary = None
    if all(r["result"] for r in rows):
        if stock:
            summary = {
                "short_lines": sum(r["result"]["gap"] > 0 for r in rows),
                "excess_reservations": sum(r["result"]["available"] < 0 for r in rows),
            }
        else:
            starts = sum(r["result"]["starts"] for r in rows)
            summary = {
                "required_pairs": sum(r["values"]["demand"] for r in rows),
                "starts": starts,
                "short_starts": start_shortage(starts, policy.get("capacity")),
            }
    return {
        "version": 2 if reformatted else 1,
        "policy": policy,
        "file_sha256": _hash(content),
        "ignored": [t for t in titles if t not in mapping.values()],
        "blank_rows": blanks,
        "summary": summary,
        "rows": rows,
        "scope": "unverified worksheet only",
    }


def verify(report, content):
    if not isinstance(report, dict) or not isinstance(report.get("policy"), dict):
        raise TypeError("Missing worksheet policy.")
    replay = _calculate(content, report["policy"], replay_v1=report.get("version") == 1)
    if checksum(replay) != checksum(report):
        raise ValueError("File bytes, mapping, rows or decision do not match.")


if __name__ == "__main__":
    import argparse
    from pathlib import Path

    parser = argparse.ArgumentParser(
        description="Replay a worksheet. Matching bytes cannot establish authorization."
    )
    parser.add_argument("evidence", type=Path)
    parser.add_argument("original", type=Path)
    parser.add_argument("digest", help="Evidence SHA-256 copied independently from ScaleCAD")
    args = parser.parse_args()
    try:
        raw = args.evidence.read_bytes()
        if hashlib.sha256(raw).hexdigest() != args.digest:
            raise ValueError("Evidence digest differs from the recorded check.")
        receipt = json.loads(raw)
        verify(receipt, args.original.read_bytes().decode("utf-8"))
    except (KeyError, TypeError, ValueError, OverflowError, RecursionError, csv.Error, OSError) as exc:
        parser.exit(1, f"Cannot reproduce worksheet. {exc}\n")
    print("Match. The file, selected fields and calculated result reproduce the recorded worksheet.")
    if is_practice(receipt):
        print("Practice worksheet. Keep these figures out of purchasing and production decisions.")
