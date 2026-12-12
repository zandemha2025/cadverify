"""Assemble one local ScaleCAD import from a complete set of CSV or TSV pages."""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
import re
import tempfile
from datetime import UTC, datetime
from html import escape
from pathlib import Path

LIMIT = 8_000_000
ROWS = 10_000
MARKER = "ScaleCAD practice only"
CORE = ("kind", "source_key", "revision", "event_time")
ENVELOPE = {"page", "expected_pages", "mapping_version", "complete"}
SOURCES = {
    "sap": "SAP",
    "windchill": "Windchill",
    "teamcenter": "Teamcenter",
    "mes": "MES",
    "sourcing": "Sourcing",
    "quality": "Quality",
}
SEPARATORS = {"comma": ",", "tab": "\t", "semicolon": ";"}
CONTROLS = {
    "source": "Source (sap, windchill, teamcenter, mes, sourcing or quality)",
    "cursor": "Snapshot ID from the export",
    "as_of": "Export time including zone (2026-01-12T09:30:00+03:00)",
    "expected_pages": "Number of pages in the full export",
    "expected_rows": "Distinct source keys across all pages, excluding exact duplicates",
    "mapping_version": "Column mapping version",
    "delimiter": "Separator (comma, tab or semicolon)",
    "allowed_sites": "Allowed facility IDs separated by | (blank if no facility column)",
    "training": "Are these practice data? (yes or no)",
}
MANIFEST = ["page", "file", "rows", "sha256"]
NUMBERED = re.compile(r"page-([0-9]{1,5})\.(csv|tsv|txt)", re.IGNORECASE)


class Stop(ValueError):
    """Explain what to correct without disclosing source rows."""


def digest(data):
    return hashlib.sha256(data).hexdigest()


def count(value, name):
    if not re.fullmatch(r"[0-9]{1,5}", value) or not 1 <= int(value) <= ROWS:
        raise Stop(f"Enter {name} as a whole number from 1 to 10,000.")
    return int(value)


def load(path, label, maximum=LIMIT):
    if path.is_symlink():
        raise Stop(f"{label} is a link. Use a regular file inside the export folder.")
    if not path.is_file():
        raise Stop(f"Missing {label}. Add it to the export folder and run the same command again.")
    with path.open("rb") as stream:
        data = stream.read(maximum + 1)
    if len(data) > maximum:
        raise Stop(f"{label} exceeds the file size limit. Request a smaller complete export.")
    return data


def table(data, label, delimiter=","):
    try:
        text = data.decode("utf-8-sig")
        if "\0" in text:
            raise Stop(f"{label} contains a null byte. Export UTF-8 text.")
        yield from csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    except UnicodeDecodeError as e:
        raise Stop(f"{label} must be UTF-8. Export it again without changing IDs.") from e
    except csv.Error as e:
        raise Stop(f"Invalid quoting or oversized field in {label}. Check the export format.") from e


def control_rows(root, name, columns, hashes):
    raw = load(root / name, name, 1_000_000)
    hashes[name] = digest(raw)
    rows = table(raw, name)
    if next(rows, None) != columns:
        raise Stop(f"Use the exact header {','.join(columns)} in {name}.")
    for row in rows:
        if len(row) != len(columns) or any(s != s.strip() or re.search(r"[\x00-\x1f]", s) for s in row):
            raise Stop(f"Check the columns and surrounding spaces in {name}.")
        yield row


def settings(row):
    data = dict(zip(CONTROLS, row, strict=True))
    for key, value in data.items():
        if value != value.strip() or re.search(r"[\x00-\x1f]", value):
            raise Stop(f"Check for extra spaces or control characters in {key}.")
        # The two copyable identifier inputs in the browser measure length in UTF-16.
        if key != "allowed_sites" and (not value or len(value.encode("utf-16-le")) > 320):
            raise Stop(f"Enter {key} in controls.csv using up to 160 characters.")
    if (
        data["source"] not in SOURCES
        or data["delimiter"] not in SEPARATORS
        or data["training"] not in ("yes", "no")
    ):
        raise Stop("Check the source, delimiter and training choice in controls.csv.")
    instant = data["as_of"]
    try:
        if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:[0-5]\d)", instant):
            raise ValueError
        datetime.fromisoformat(instant).astimezone(UTC)
    except (ValueError, OverflowError) as e:
        raise Stop("Use the export date and time with a UTC offset in controls.csv.") from e
    sites = data["allowed_sites"].split("|") if data["allowed_sites"] else []
    if (
        len(set(sites)) != len(sites)
        or len(sites) > 250
        or any(not s or s.strip() != s or len(s) > 160 for s in sites)
    ):
        raise Stop("List each allowed facility once in controls.csv.")
    data["allowed_sites"] = sites
    data["training"] = data["training"] == "yes" or bool(
        re.fullmatch(r"local-\d{4}-\d\d-\d\d", data["cursor"])
    )
    for key in ("expected_pages", "expected_rows"):
        data[key] = count(data[key], key)
    return data


def inventory(root, total, hashes):
    files = {p.name for p in root.iterdir() if p.suffix.lower() in (".csv", ".tsv", ".txt")}
    files.difference_update({"controls.csv", "mapping.csv", "page-hashes.csv"})
    checked = (root / "page-hashes.csv").exists() or (root / "page-hashes.csv").is_symlink()
    pages = {}
    if checked:
        for number, name, size, sha in control_rows(root, "page-hashes.csv", MANIFEST, hashes):
            page = count(number, "page")
            if not name or "/" in name or "\\" in name or name in {".", ".."}:
                raise Stop(f"Use a local filename for page {page}.")
            match = NUMBERED.fullmatch(name)
            if match and int(match[1]) != page:
                raise Stop(f"The filename and manifest disagree on page {page}.")
            if page in pages:
                raise Stop(f"Duplicate page {page} in page-hashes.csv.")
            if not re.fullmatch(r"[0-9a-fA-F]{64}", sha):
                raise Stop(f"Check the SHA-256 value for page {page}.")
            pages[page] = (name, count(size, "physical rows"), sha.lower())
    else:
        for name in files:
            match = NUMBERED.fullmatch(name)
            if not match:
                raise Stop("Use page-1.csv, page-2.csv and so on, or supply filenames in page-hashes.csv.")
            page = count(match[1], "page")
            if page in pages:
                raise Stop(f"Duplicate page {page}. Keep one file for that page.")
            pages[page] = (name, None, None)
    seen = set()
    for i in range(1, total + 1):
        if i not in pages or pages[i][0] not in files:
            raise Stop(f"Missing page {i} of {total}. Add the original page and rerun the command.")
        if pages[i][0] in seen:
            raise Stop(f"Duplicate page file at page {i}. Check page-hashes.csv.")
        seen.add(pages[i][0])
    if len(pages) != total or seen != files:
        raise Stop("Extra page or unlisted file. Keep only this complete export in the folder.")
    return [pages[i] for i in range(1, total + 1)]


def mapping_for(root, header, version, hashes):
    if (
        not header
        or len(header) > 100
        or len(set(header)) != len(header)
        or any(
            not name or name != name.strip() or len(name) > 160 or re.search(r"[\x00-\x1f=]", name)
            for name in header
        )
    ):
        raise Stop("Use unique, nonempty column headers. Check the separator in controls.csv.")
    if any(MARKER in name and name != MARKER for name in header):
        raise Stop("An ambiguous practice marker appears in the header. Keep the original marker unchanged.")
    names = set(header) - {MARKER}
    mapping = {}
    if (root / "mapping.csv").exists() or (root / "mapping.csv").is_symlink():
        for declared, name, field in control_rows(
            root, "mapping.csv", ["mapping_version", "column", "field"], hashes
        ):
            if declared != version:
                raise Stop("The mapping version differs from controls.csv.")
            if name in mapping or not re.fullmatch("[a-z][a-z0-9_]{0,159}", field):
                raise Stop("Use a single field for each header in mapping.csv.")
            if name in ENVELOPE and field != name:
                raise Stop("Keep page and mapping controls unchanged in mapping.csv.")
            mapping[name] = field
        if set(mapping) != names or len(set(mapping.values())) != len(mapping):
            raise Stop("Map every column exactly once in mapping.csv. Omit the practice marker.")
    fields = [mapping.get(name, name) for name in header]
    if not set(CORE) <= set(fields):
        raise Stop("Include kind, source_key, revision and event_time or provide mapping.csv.")
    if ("page" in fields) != ("expected_pages" in fields):
        raise Stop("Include both page and expected_pages on every source row.")
    return fields, mapping


def assemble(root):
    hashes = {}
    controls = list(control_rows(root, "controls.csv", list(CONTROLS), hashes))
    if len(controls) != 1:
        raise Stop("Use exactly one snapshot in controls.csv.")
    fields = settings(controls[0])
    total = fields.pop("expected_pages")
    source_delimiter = fields.pop("delimiter")
    separator = SEPARATORS[source_delimiter]
    inventory_rows = inventory(root, total, hashes)
    checked = inventory_rows[0][2] is not None
    pages, added, preview = [], [], []
    keys, page_ids = {}, {}
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    physical = byte_count = 0
    for i, (name, expected, sha) in enumerate(inventory_rows, 1):
        label = f"page {i}"
        raw = load(root / name, label)
        byte_count += len(raw)
        if byte_count > 2 * LIMIT:
            raise Stop("Source files exceed 16 MB together. Request a smaller complete export.")
        actual = digest(raw)
        if sha and sha != actual:
            raise Stop(
                f"SHA-256 mismatch on {label}. Restore the original file or request a corrected export."
            )
        rows = table(raw, label, separator)
        header = next(rows, [])
        if i == 1:
            original = header
            columns, mapping = mapping_for(root, header, fields["mapping_version"], hashes)
            if "page" not in columns:
                if not checked:
                    raise Stop("No page numbers in the rows. Ask the exporter for page-hashes.csv.")
                added.extend(["page", "expected_pages"])
                if mapping:
                    mapping.update(page="page", expected_pages="expected_pages")
            fields["mapping"] = mapping
            if MARKER in header:
                fields["training"] = True
            elif fields["training"]:
                added.append(MARKER)
            if len(header) + len(added) > 100:
                raise Stop("Use at most 100 columns including page and practice controls.")
            writer.writerow(header + added)
        elif header != original:
            raise Stop(f"The header on {label} differs from page 1. Check column names, order and separator.")
        start = physical
        identities = []
        for values in rows:
            physical += 1
            if physical > ROWS:
                raise Stop("The export exceeds 10,000 records including duplicates.")
            if len(values) != len(columns):
                raise Stop(f"Wrong column count on {label}, row {physical - start}. Check for blank lines.")
            row = dict(zip(columns, values, strict=True))
            if "page" in row and (
                count(row["page"], "page") != i or count(row["expected_pages"], "expected_pages") != total
            ):
                raise Stop(f"Inconsistent page numbers on {label}. Check the original export order.")
            if row.get("mapping_version", fields["mapping_version"]) != fields["mapping_version"]:
                raise Stop(f"Different mapping version on {label}. Request one consistent export.")
            if row.get("complete", "true") != "true":
                raise Stop(f"The source marks {label} incomplete. Obtain the complete export.")
            if row.get("site_id") and row["site_id"] not in fields["allowed_sites"]:
                raise Stop(f"An unknown facility appears on {label}. Check the allowed facility IDs.")
            if row.get(MARKER, "Yes") != "Yes" or (
                MARKER not in header and any(MARKER in value for value in values)
            ):
                raise Stop(f"Check the practice marker on {label}. Do not mix example and ordinary rows.")
            for field in CORE:
                value = row[field]
                if not value or value != value.strip():
                    raise Stop(
                        f"Check {field} on {label}, row {physical - start}. Use nonblank, unpadded values."
                    )
            key = row["source_key"]
            # Page location does not change a source revision. Preserve every physical row.
            cells = [v for k, v in row.items() if k not in ENVELOPE]
            identity = hashlib.sha256(json.dumps(cells, ensure_ascii=False).encode()).digest()
            if keys.setdefault(key, identity) != identity:
                raise Stop(f"Conflicting rows share a source key on {label}. Request a corrected export.")
            identities.append(identity)
            if len(preview) < 3:
                preview.append([key, row["revision"]])
            extra = {"page": str(i), "expected_pages": str(total), MARKER: "Yes"}
            writer.writerow(values + [extra[k] for k in added])
        size = physical - start
        if not size or (expected is not None and size != expected):
            raise Stop(f"Wrong row count on {label}. Restore the original page.")
        # A repeated page remains a duplicate even if its row order was reversed.
        previous = page_ids.setdefault(digest(b"".join(sorted(identities))), i)
        if previous != i:
            raise Stop(f"Page {i} repeats page {previous}. Request the missing page.")
        pages.append({"page": i, "file": name, "rows": size, "sha256": actual})
    if len(keys) != fields["expected_rows"]:
        raise Stop(f"Found {len(keys)} distinct keys. Check the source count in controls.csv.")
    data = buffer.getvalue().encode()
    if len(data) > LIMIT:
        raise Stop("The assembled CSV exceeds 8 MB. Request a smaller complete export.")
    receipt = {
        "sha256": digest(data),
        "fields": {**fields, "format": "csv", "schema_version": 1},
        "input_sha256": hashes,
        "source_delimiter": source_delimiter,
        "pages": pages,
        "compared_hashes": checked,
        "added_columns": added,
        "physical_rows": physical,
    }
    return data, receipt, preview


def quantity(n, singular):
    return f"{n:,} {singular}" + ("" if n == 1 else "s")


def review_html(receipt, preview):
    fields = receipt["fields"]
    pages = receipt["pages"]
    distinct = fields["expected_rows"]
    duplicates = receipt["physical_rows"] - distinct
    kept = quantity(receipt["physical_rows"], "row")
    status = "Fictional practice data" if fields["training"] else "Unverified source data"
    check = (
        "Matched the supplied page hashes and row counts."
        if receipt["compared_hashes"]
        else "Checked page numbers only. No independent page hashes supplied."
    )
    added = ", ".join(receipt["added_columns"]) or "None"
    terms = {
        "Source": SOURCES[fields["source"]],
        "Format": "CSV",
        "Exported at": fields["as_of"],
        "Cursor": fields["cursor"],
        "Expected rows": str(distinct),
        "Allowed facilities": "\n".join(fields["allowed_sites"]) or "Leave blank",
        "Mapping version": fields["mapping_version"],
        "Column mapping": "\n".join(f"{key}={v}" for key, v in fields["mapping"].items()) or "Leave blank",
    }
    controls = "".join(f"<div><dt>{k}</dt><dd><bdi>{escape(v)}</bdi></dd></div>" for k, v in terms.items())
    examples = "".join(
        f"<li><bdi>{escape(k)}</bdi> · Revision <bdi>{escape(r)}</bdi></li>" for k, r in preview
    )
    return f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Review the assembled CSV · ScaleCAD</title>
<style>
*{{box-sizing:border-box}}body{{background:#f1f3f4;color:#202328;margin:0;font:1rem/1.5 system-ui,sans-serif}}
main{{max-width:58rem;margin:0 auto;padding:clamp(1rem,5vw,3rem);overflow-wrap:anywhere}}
header{{display:flex;align-items:center;justify-content:space-between;gap:.5rem;flex-wrap:wrap}}
strong{{background:#ffeac8;color:#743a09;border-radius:.4rem;padding:.3rem .6rem}}
h1{{font-size:clamp(1.6rem,4vw,2.5rem);line-height:1.15;margin:1.8rem 0 .8rem}}
h2{{font-size:1.15rem;margin:0 0 .65rem}}section{{padding:clamp(1rem,3vw,1.5rem);background:white;
border:1px solid #d9dfe3;border-radius:1rem;margin:1rem 0}}p{{margin:.5rem 0}}code{{user-select:all}}
dl{{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr));gap:1.15rem}}
dt{{font-size:.9rem;color:#4c5863}}dd{{margin:.2rem 0 0;white-space:pre-line;font-weight:600;user-select:all}}
details{{padding:.6rem 0}}summary{{cursor:pointer;color:#17478b}}:focus-visible{{outline:3px solid #17478b}}
</style>
<main><header><b>ScaleCAD · Local file check</b><strong>{status}</strong></header>
<h1>Review the assembled CSV</h1>
<p dir="auto">Nothing was uploaded. Keep these files private. The check cannot verify who supplied the data.</p>
<section><h2 dir="auto">{quantity(len(pages), "page")} · {quantity(distinct, "distinct key")}</h2>
<p dir="auto">{check} The CSV contains {kept}, including {quantity(duplicates, "repeated row")}.</p>
<p dir="auto">Added columns · {escape(added)}</p>
<details><summary>Inspect the first source keys</summary><ul dir="ltr">{examples}</ul></details>
</section>
<section><h2>Prepare a preview in ScaleCAD</h2>
<p dir="auto">Open Decisions → Imports → New import. Select <b>import.csv</b> from this folder. Use the values below.</p>
<dl>{controls}</dl>
<p dir="auto">Confirm completeness only after comparing the source report. Enter any separate currency or quantity controls
from that report. Select <b>Preview import</b> and review every rejected or conflicting row.</p>
</section>
<section><h2>Compare the file hash</h2><p dir="auto">Open File identity and settings in the preview. Stop if the SHA-256 differs.</p>
<code dir="ltr">{receipt["sha256"]}</code><p dir="auto">See <b>receipt.json</b> for individual page hashes.</p></section></main></html>"""


def collect(root):
    data, receipt, preview = assemble(root)
    record = (json.dumps(receipt, indent=2, ensure_ascii=False, sort_keys=True) + "\n").encode()
    outputs = {
        "import.csv": data,
        "receipt.json": record,
        "review.html": review_html(receipt, preview).encode(),
    }
    target = root / ("review-" + digest(record)[:16])
    if target.exists() or target.is_symlink():
        if (
            target.is_symlink()
            or not target.is_dir()
            or any(
                load(target / name, name, len(content) + LIMIT) != content
                for name, content in outputs.items()
            )
        ):
            raise Stop("The prior review was modified. Move that folder aside before running again.")
        return target
    # The directory appears only after all three files are complete.
    with tempfile.TemporaryDirectory(dir=root) as work:
        staged = Path(work) / "result"
        staged.mkdir(mode=0o700)
        for name, content in outputs.items():
            (staged / name).write_bytes(content)
        staged.rename(target)
    return target


def write_table(path, header, rows):
    with path.open("x", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(header)
        writer.writerows(rows)


def example(root):
    if root.exists() or root.is_symlink():
        raise Stop("Choose a new folder for the example. Existing files were left untouched.")
    root.mkdir(mode=0o700)
    instant = datetime.now(UTC).replace(microsecond=0).isoformat()
    write_table(
        root / "controls.csv",
        CONTROLS,
        [["sap", "local-" + instant[:10], instant, 3, 100, "v1", "comma", "SITE-A", "yes"]],
    )
    header = [
        "kind",
        "source_key",
        "revision",
        "event_time",
        "site_id",
        "part_id",
        "description",
        "page",
        "expected_pages",
        "mapping_version",
        MARKER,
    ]
    manifest = []
    for page, ids in enumerate([range(1, 41), range(41, 81), [*range(81, 101), 100]], 1):
        name = f"page-{page}.csv"
        rows = [
            [
                "product",
                f"{n:06}",
                "0001",
                instant,
                "SITE-A",
                f"{n:06}",
                f"Practice, part {n}",
                page,
                3,
                "v1",
                "Yes",
            ]
            for n in ids
        ]
        write_table(root / name, header, rows)
        manifest.append([page, name, len(rows), digest((root / name).read_bytes())])
    write_table(root / "page-hashes.csv", MANIFEST, manifest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="Private folder containing the original export pages")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--example", action="store_true", help="Create three fictional pages in a new folder")
    mode.add_argument("--setup", action="store_true", help="Enter controls from the source report once")
    args = parser.parse_args()
    root = args.folder
    os.umask(0o077)
    try:
        if args.example:
            example(root)
        if root.is_symlink() or not root.is_dir():
            raise Stop("Choose a private folder containing the original export pages.")
        if args.setup:
            if (root / "controls.csv").exists():
                raise Stop("This folder already has controls.csv. Move it aside to enter new controls.")
            print("Use the source report. Do not guess missing counts or dates.")
            answers = [input(prompt + " > ") for prompt in CONTROLS.values()]
            settings(answers)
            write_table(root / "controls.csv", CONTROLS, [answers])
        elif not (root / "controls.csv").exists():
            raise Stop("Run with --setup to enter the buyer's control values.")
        result = collect(root)
        print("CSV assembled locally. Nothing was uploaded.")
        print("Open", (result / "review.html").resolve().as_uri())
    except (Stop, EOFError, OSError) as exc:
        reason = str(exc) if isinstance(exc, Stop) else "Check the folder, input and available disk space."
        parser.exit(2, f"Stopped. {reason}\n")


if __name__ == "__main__":
    main()
