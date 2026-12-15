"""Your actuals: reading, matching, error math, thresholds, calibration fit and overlay (pure)."""
from __future__ import annotations

import io
import zipfile

import pytest

from src.services import accuracy_service as acc
from src.services import actuals_service as svc
from src.services import calibration_service as cal

H = {c: (c * 64)[:64] for c in "abcdef"}


def _parts():
    return svc.PartIndex([
        svc.PartRef(key=H["a"], file_name="bracket.step", record_id="r1", part_numbers={"PN-100"}),
        svc.PartRef(key=H["b"], file_name="bracket.stl", record_id="r2"),           # same stem as a
        svc.PartRef(key=H["c"], file_name="housing.step", record_id="r3", label="HSG-7", part_numbers={"HSG-7"}),
        svc.PartRef(key=H["d"], file_name="BRK-001.step", record_id="r4"),
        svc.PartRef(key=H["e"], file_name="plate.stl", record_id="r5", part_numbers={"PL-1"}),
        svc.PartRef(key=H["f"], file_name="plate-rev2.stl", record_id="r6", part_numbers={"PL-1"}),
    ])


# --------------------------------------------------------------- matching rules

def test_match_by_exact_file_name():
    m = svc.match_identity({"file_name": "Bracket.STEP"}, _parts())
    assert (m.status, m.key, m.basis) == ("matched", H["a"], "file_name")


def test_file_name_without_extension_that_fits_two_parts_is_asked():
    m = svc.match_identity({"file_name": "bracket"}, _parts())
    assert m.status == "ambiguous"
    assert set(m.candidates) == {H["a"], H["b"]}
    assert "2 checked parts" in m.reason


def test_match_by_declared_part_number_and_by_record_label():
    idx = _parts()
    assert svc.match_identity({"part_number": "pn-100"}, idx).key == H["a"]
    m = svc.match_identity({"part_number": "HSG-7"}, idx)
    assert (m.status, m.key, m.basis) == ("matched", H["c"], "part_number")


def test_part_number_that_is_the_file_name_matches_like_a_catalog_run():
    m = svc.match_identity({"part_number": "BRK-001"}, _parts())
    assert (m.status, m.key) == ("matched", H["d"])


def test_part_number_on_two_parts_is_asked_and_a_file_name_narrows_it():
    idx = _parts()
    m = svc.match_identity({"part_number": "PL-1"}, idx)
    assert m.status == "ambiguous" and set(m.candidates) == {H["e"], H["f"]}
    m = svc.match_identity({"part_number": "PL-1", "file_name": "plate-rev2.stl"}, idx)
    assert (m.status, m.key) == ("matched", H["f"])


def test_match_by_file_hash_and_conflict_with_another_identifier_is_asked():
    idx = _parts()
    m = svc.match_identity({"file_hash": H["c"].upper()}, idx)
    assert (m.status, m.key, m.basis) == ("matched", H["c"], "file_hash")
    m = svc.match_identity({"file_hash": H["c"], "part_number": "PN-100"}, idx)
    assert m.status == "ambiguous"
    assert set(m.candidates) == {H["a"], H["c"]}
    assert "different parts" in m.reason


def test_identifiers_that_disagree_are_asked_never_guessed():
    m = svc.match_identity({"part_number": "PN-100", "file_name": "housing.step"}, _parts())
    assert m.status == "ambiguous"
    assert set(m.candidates) == {H["a"], H["c"]}


def test_unmatched_says_why():
    idx = _parts()
    m = svc.match_identity({"part_number": "NOPE-1"}, idx)
    assert m.status == "unmatched" and "part number NOPE-1" in m.reason
    m = svc.match_identity({"file_hash": "0" * 64}, idx)
    assert m.status == "unmatched" and "file hash" in m.reason
    assert "No part number, file name or file hash" in svc.match_identity({}, idx).reason


def test_either_column_tries_part_number_then_file_name():
    idx = _parts()
    assert svc.match_identity({"part": "HSG-7"}, idx).key == H["c"]
    assert svc.match_identity({"part": "housing.step"}, idx).key == H["c"]


# --------------------------------------------------------------- reading files

def _rows(csv_text, mapping=None, choices=None, machines=None):
    t = svc.read_table("a.csv", csv_text.encode())
    m = svc.Mapping.from_json(mapping, t)
    return t, m, svc.evaluate_rows(t, m, _parts(), machines or [], choices)


def test_semicolon_csv_with_erp_headers_is_mapped_and_matched():
    text = "Part No;Qty;Machine hrs each;Cost/part;Work center;Completed\nPN-100;25;4,1;$118.50;Haas VF-2;3/14/2026\n"
    t, m, rows = _rows(text, machines=[{"name": "Haas VF-2", "process": "cnc_3axis"}])
    assert m.columns["part_number"] == 0 and m.columns["quantity"] == 1
    assert m.columns["machine_hours"] == 2 and m.columns["cost_each"] == 3
    assert m.columns["machine"] == 4 and m.columns["date"] == 5
    (r,) = rows
    assert r.status == "matched" and r.part.key == H["a"]
    v = r.values
    assert v["quantity"] == 25 and v["hours_each"] == 4.1 and v["cost_each"] == 118.5
    assert v["process"] == "cnc_3axis" and v["method_from"] == "machine"
    assert v["date"] == "2026-03-14"


def test_totals_minutes_and_currency():
    text = ("file,qty,total machine hours,total cost,process\n"
            "housing.step,10,25,1000,3 axis mill\n"
            "housing.step,4,,€90,cnc mill\n")
    t, m, rows = _rows(text)
    assert rows[0].values["hours_each"] == 2.5 and rows[0].values["cost_each"] == 100.0
    assert rows[0].values["process"] == "cnc_3axis"
    assert rows[1].status == "error" and "US dollars" in rows[1].errors[0]
    text = "file,qty,cycle time (min),process\nhousing.step,1,90,turning\n"
    t, m, rows = _rows(text)
    assert m.hours_unit == "min"
    assert rows[0].values["hours_each"] == 1.5 and rows[0].values["process"] == "cnc_turning"


@pytest.mark.parametrize("header,raw,expected", [
    ("Cycle time (seconds)", "900", 0.25),
    ("Machine time [SEC]", "900 sec", 0.25),
    ("Machine seconds", "900s", 0.25),
    ("Run time (secs)", "0.01", 0.01 / 3600),
    ("Total machine time (s)", "900", 0.005),
    ("Total cycle time (seconds)", "900 seconds", 0.005),
])
def test_seconds_convert_before_preview_and_import(header, raw, expected):
    text = f"file,qty,process,{header}\nhousing.step,50,turning,{raw}\n"
    _, mapping, (row,) = _rows(text)
    assert mapping.hours_unit == "s"
    for result in (row, _rows(text, mapping.public())[2][0],
                   _rows(text, {"columns": mapping.columns})[2][0]):
        assert result.status == "matched"
        assert svc.to_payload(result)["actual_machine_hours"] == pytest.approx(expected)
    for unit in ("h", "min"):
        _, _, (wrong,) = _rows(text, {**mapping.public(), "hours_unit": unit})
        assert wrong.status == "error" and wrong.values["hours_each"] is None


@pytest.mark.parametrize("header,raw", [
    ("Cycle time (ms)", "900"), ("Cycle time (µs)", "100"), ("Run time (days)", "2"),
    ("Machine time (m)", "5"), ("Cycle time (usec)", "50000"),
    ("Machine hours (sec)", "900"), ("Cycle time (min/sec)", "5"), ("Cycle time per 100", "90"),
    ("Machine time (min)", "5h"), ("Machine time (s)", "100 ms"), ("Machine time (min)", "$15"),
])
def test_unresolved_duration_never_becomes_machine_hours(header, raw):
    text = f"file,qty,process,Cost each,{header}\nhousing.step,50,turning,5,{raw}\n"
    _, mapping, (row,) = _rows(text)
    for result in (row, _rows(text, mapping.public())[2][0]):
        assert result.status == "error" and result.values["hours_each"] is None
        assert result.values["cost_each"] == 5


def test_unlabelled_time_respects_explicit_unit_and_rejects_unknown_units():
    text = "file,qty,process,Cycle time\nhousing.step,50,turning,900\n"
    _, mapping, _ = _rows(text)
    for unit, hours in [("s", 0.25), ("min", 15), ("h", 900)]:
        _, _, (row,) = _rows(text, {**mapping.public(), "hours_unit": unit})
        assert svc.to_payload(row)["actual_machine_hours"] == hours
    for unit in ("ms", "days", "", None):
        with pytest.raises(svc.TableError):
            _rows(text, {**mapping.public(), "hours_unit": unit})


def test_time_for_the_whole_order_cannot_be_read_as_time_per_part():
    text = ("file,qty,process,Machine hours,Total machine hours\n"
            "housing.step,50,turning,1,300\nhousing.step,50,turning,1,50\nhousing.step,50,turning,,50\n")
    _, _, (disagree, agree, total_only) = _rows(text)
    assert disagree.status == "error" and disagree.values["hours_each"] is None
    assert [svc.to_payload(r)["actual_machine_hours"] for r in (agree, total_only)] == [1, 1]
    _, _, rows = _rows(text, {"columns": {"file_name": 0, "quantity": 1, "process": 2, "machine_hours": 4}})
    assert all(r.status == "error" for r in rows)


@pytest.mark.parametrize("header,value", [
    ("Invoice Currency", "SAR"), ("PO CCY", "AED"), ("Transaction currency code", ""),
    ("Invoice_currency", "CAD"), ("Settlement Currency", "GBP"),
])
def test_declared_invoice_currency_is_checked_even_after_remapping(header, value):
    text = (f"file,qty,process,kind,cost each,Currency,{header}\n"
            f"housing.step,50,turning,invoice,500,USD,{value}\n"
            "housing.step,50,turning,invoice,12.34,USD,usd\n")
    for mapping in (None, {"columns": {"file_name": 0, "quantity": 1, "process": 2, "kind": 3, "cost_each": 4}}):
        _, _, (blocked, usd) = _rows(text, mapping)
        assert blocked.status == "error" and blocked.values["cost_each"] is None
        assert "US dollars" in blocked.errors[0]
        assert usd.status == "matched" and svc.to_payload(usd)["actual_unit_cost_usd"] == 12.34


def test_currency_in_the_cost_header_survives_common_export_separators():
    _, _, (row,) = _rows("file,qty,process,unit_cost_JPY\nhousing.step,50,turning,500\n")
    assert row.status == "error" and row.values["cost_each"] is None
    assert "US dollars" in row.errors[0]


@pytest.mark.parametrize("header", ["Cost per 100", "Price / 100 pcs", "Unit price per 100 parts (USD)",
                                    "cost_per_100", "Price per 100 (US Dollars)"])
def test_price_per_hundred_is_independent_of_the_order_quantity(header):
    text = (f"file,qty,process,kind,{header}\n"
            "housing.step,50,turning,invoice,500\nhousing.step,700,turning,invoice,500\n")
    _, mapping, rows = _rows(text)
    assert mapping.columns["cost_per_100"] == 4
    for group in (rows, _rows(text, mapping.public())[2]):
        assert [svc.to_payload(row)["actual_unit_cost_usd"] for row in group] == [5, 5]
    for key in ("cost_total", "cost_each"):
        remapped = mapping.public()
        remapped["columns"] = {**mapping.columns, key: 4}
        del remapped["columns"]["cost_per_100"]
        assert all(row.status == "error" and row.values["cost_each"] is None for row in _rows(text, remapped)[2])


@pytest.mark.parametrize("header", ["Cost per lot", "Cost/kg", "Cost per 1000", "Cost per 100 kg",
                                    "Cost per pack", "Cost per machine hour", "Cost per 1,000 parts",
                                    "Cost (100 units)", "Unit price 100 pcs", "Unit price x100", "Price × 100",
                                    "Unit price in cents", "Price (¢) per part", "Unit price in cents per 100"])
def test_unresolved_price_basis_never_becomes_a_part_price(header):
    text = f'file,qty,process,"{header}"\nhousing.step,50,turning,500\n'
    _, mapping, (row,) = _rows(text)
    assert row.status == "error" and row.values["cost_each"] is None
    assert "per part" in row.errors[0].lower()
    for key in ("cost_total", "cost_each", "cost_per_100"):
        _, _, (row,) = _rows(text, {"columns": {"file_name": 0, "quantity": 1, "process": 2, key: 3}})
        assert row.status == "error" and row.values["cost_each"] is None


@pytest.mark.parametrize("qty,cost", [("50", "200h"), ("50", "3 hours"), ("2 h", "$4"), ("$12", "100")])
def test_time_and_currency_markers_stay_in_their_own_columns(qty, cost):
    _, _, (row,) = _rows(f"file,qty,process,Cost each\nhousing.step,{qty},turning,{cost}\n")
    assert row.status == "error"
    with pytest.raises(ValueError):
        svc.to_payload(row)


def test_selected_unit_price_and_total_must_agree():
    text = ("file,qty,process,Cost each,Total cost\n"
            "housing.step,50,turning,500,250\nhousing.step,50,turning,5,250\n"
            "housing.step,50,turning,0.29,14.5\n")
    _, _, (conflict, good, cents) = _rows(text)
    assert conflict.status == "error" and conflict.values["cost_each"] is None
    assert "total" in conflict.errors[0].lower()
    assert svc.to_payload(good)["actual_unit_cost_usd"] == 5
    assert svc.to_payload(cents)["actual_unit_cost_usd"] == 0.29


def test_amount_with_no_declared_unit_respects_the_chosen_basis():
    text = "file,qty,process,Amount\nhousing.step,50,turning,500\n"
    for key, expected in (("cost_total", 10), ("cost_each", 500), ("cost_per_100", 5)):
        _, _, (row,) = _rows(text, {"columns": {"file_name": 0, "quantity": 1, "process": 2, key: 3}})
        assert svc.to_payload(row)["actual_unit_cost_usd"] == expected


@pytest.mark.parametrize("column,value,quantity,expected", [
    ("Unit cost", "0.00004", 100000, 0.00004),
    ("Unit cost", "0.000125", 100000, 0.000125),
    ("Total cost", "4.00", 100000, 0.00004),
    ("Total cost", "1.00", 3, 1 / 3),
    ("Total cost", "0.30", 3, 0.1),
    ("Total cost", "1.00", 2_147_483_647, 1 / 2_147_483_647),
])
def test_invoice_preview_payload_and_comparison_keep_the_unit_price(column, value, quantity, expected):
    _, _, (row,) = _rows(f"file,qty,{column},process,kind\nhousing.step,{quantity},{value},cnc mill,invoice\n")
    assert row.status == "matched"
    assert row.public(_parts())["values"]["cost_each"] == expected
    payload = svc.to_payload(row)
    assert payload["actual_unit_cost_usd"] == expected
    result = acc.compare(payload, _record(_est("cnc_3axis", quantity, expected, 0.25)))
    assert result["kind"] == "bought" and result["cost"]["error_pct"] == 0


@pytest.mark.parametrize("quantity,total", [(10, "5e-324"), (1, "1e309"), (1, "0"), (2_147_483_648, "1")])
def test_invoice_import_rejects_unstorable_unit_prices_and_invalid_quantities(quantity, total):
    _, _, (row,) = _rows(f"file,qty,total cost,process,kind\nhousing.step,{quantity},{total},fdm,invoice\n")
    assert row.status == "error" and row.values["cost_each"] is None


def test_unknown_process_and_rows_without_one_are_asked():
    text = "file,qty,hours,process\nhousing.step,1,2,glorp\nhousing.step,2,2,\n"
    t, m, rows = _rows(text)
    assert rows[0].status == "error" and "pick the method" in rows[0].errors[0]
    assert rows[1].status == "error" and "No process" in rows[1].errors[0]
    vals = svc.process_values(t, m, [])
    assert {v["key"] for v in vals} == {"glorp", ""}
    t, m, rows = _rows(text, mapping={"columns": m.columns, "process_map": {"glorp": "sls", "": "fdm"}})
    assert rows[0].values["process"] == "sls" and rows[1].values["process"] == "fdm"


def test_choices_resolve_an_ambiguous_row_or_skip_it():
    text = "file,qty,hours,process\nbracket,1,2,fdm\nbracket,2,2,fdm\n"
    t, m, rows = _rows(text)
    assert [r.status for r in rows] == ["ambiguous", "ambiguous"]
    t, m, rows = _rows(text, mapping=m.public(), choices={"2": H["b"], "3": "skip"})
    assert rows[0].status == "matched" and rows[0].part.key == H["b"] and rows[0].match.basis == "chosen"
    assert rows[1].status == "unmatched" and rows[1].match.reason == "Skipped"


def test_a_choice_for_another_orgs_part_is_ignored():
    text = "file,qty,hours,process\nbracket,1,2,fdm\n"
    t, m, rows = _rows(text, choices={"2": "9" * 64})
    assert rows[0].status == "ambiguous"


def test_test_rows_are_labelled():
    text = "file,qty,hours,process,kind\nhousing.step,1,2,fdm,test\nhousing.step,2,2,fdm,actual\n"
    t, m, rows = _rows(text)
    assert rows[0].values["test"] is True and rows[0].values["source_type"] == "demo"
    assert rows[1].values["test"] is False
    t, m, rows = _rows(text, mapping={**m.public(), "test": True})
    assert all(r.values["test"] for r in rows)


def _xlsx(rows):
    """A minimal .xlsx: shared strings, a date-styled cell, numbers."""
    shared = []

    def s(v):
        if v not in shared:
            shared.append(v)
        return shared.index(v)

    sheet_rows = []
    for ri, row in enumerate(rows, start=1):
        cells = []
        for ci, v in enumerate(row):
            ref = f"{chr(65 + ci)}{ri}"
            if isinstance(v, str):
                cells.append(f'<c r="{ref}" t="s"><v>{s(v)}</v></c>')
            elif isinstance(v, tuple):  # (serial, 'date')
                cells.append(f'<c r="{ref}" s="1"><v>{v[0]}</v></c>')
            else:
                cells.append(f'<c r="{ref}"><v>{v}</v></c>')
        sheet_rows.append(f'<row r="{ri}">{"".join(cells)}</row>')
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    rns = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("xl/workbook.xml", f'<workbook {ns} {rns}><sheets><sheet name="Jobs" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels",
                   '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>')
        z.writestr("xl/sharedStrings.xml", f'<sst {ns}>' + "".join(f"<si><t>{v}</t></si>" for v in shared) + "</sst>")
        z.writestr("xl/styles.xml", f'<styleSheet {ns}><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>')
        z.writestr("xl/worksheets/sheet1.xml", f'<worksheet {ns}><sheetData>{"".join(sheet_rows)}</sheetData></worksheet>')
    return buf.getvalue()


@pytest.mark.parametrize("kind", ["csv", "xlsx"])
def test_extra_values_cannot_be_lost_past_the_header(kind):
    headers = ["file", "qty", "process", "cost", ""]
    row = ["housing.step", "100", "turning", "$1", "250.00"]
    data = _xlsx([headers, row]) if kind == "xlsx" else (",".join(headers) + "\n" + ",".join(row)).encode()
    with pytest.raises(svc.TableError, match="2.*header"):
        svc.read_table("jobs." + kind, data)
    t = svc.read_table("jobs.csv", b'file,qty,process,cost\nhousing.step,100,turning,"$1,250.00",,\n')
    assert t.rows[0][-1] == "$1,250.00"


@pytest.mark.parametrize("kind", ["csv", "xlsx"])
def test_currency_outside_the_column_limit_cannot_disappear(kind, monkeypatch):
    monkeypatch.setattr(svc, "MAX_COLUMNS", 4)
    headers = ["file", "qty", "process", "cost", "currency"]
    row = ["housing.step", "100", "turning", "12", "SAR"]
    data = _xlsx([headers, row]) if kind == "xlsx" else (",".join(headers) + "\n" + ",".join(row)).encode()
    with pytest.raises(svc.TableError, match="4 columns"):
        svc.read_table("jobs." + kind, data)


def test_xlsx_first_sheet_with_dates_and_numbers():
    data = _xlsx([["Part number", "Quantity", "Machine hours", "Date"], ["HSG-7", 12, 3.25, (46095, "date")]])
    t = svc.read_table("jobs.xlsx", data)
    assert t.kind == "xlsx" and t.headers == ["Part number", "Quantity", "Machine hours", "Date"]
    assert t.rows[0] == ["HSG-7", "12", "3.25", "2026-03-14"]


def test_unreadable_files_say_what_to_do():
    with pytest.raises(svc.TableError, match="xlsx or CSV"):
        svc.read_table("old.xls", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1rest")
    with pytest.raises(svc.TableError, match="no rows"):
        svc.read_table("a.csv", b"file,qty\n")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("xl/workbook.xml", '<!DOCTYPE x [<!ENTITY a "b">]><workbook/>')
    with pytest.raises(svc.TableError, match="CSV"):
        svc.read_table("evil.xlsx", buf.getvalue())


@pytest.mark.parametrize("qty,price", [
    ("10", "1$2"), ("10", "1 2"), ("10", "1 USD 2"), ("10", "1_2"), ("1 2", "50"),
    ("1.0000000000000001", "50"),
])
def test_invoice_does_not_join_separate_digits_or_round_fractional_quantities(qty, price):
    _, _, (row,) = _rows(f"file,qty,process,cost each\nhousing.step,{qty},turning,{price}\n")
    assert row.status == "error"


def test_numbers_and_dates():
    assert svc.parse_number("1,234.50") == 1234.5
    assert svc.parse_number("12,5") == 12.5
    assert svc.parse_number("1.234,5") == 1234.5
    assert svc.parse_number("$40") == 40.0
    assert svc.parse_number("4.1 h") == 4.1
    assert str(svc.parse_date("14/03/2026")) == "2026-03-14"
    assert str(svc.parse_date("03/04/2026", "dmy")) == "2026-04-03"
    assert svc.date_order_of(["01/02/2026", "25/02/2026"]) == "dmy"


# --------------------------------------------------------------- error math

def _est(process, q, unit, hours, *, low=None, high=None, band=50.0, machine=None, calibration=None):
    e = {
        "process": process, "quantity": q, "unit_cost_usd": unit, "material": "Aluminum 6061",
        "est_error_band_pct": band,
        "drivers": [
            {"name": "cycle_time", "value": hours, "unit": "hr", "provenance": "DEFAULT", "source": "s", "error_band_pct": band},
            {"name": "machine_cost", "value": machine if machine is not None else hours * 75, "unit": "$", "provenance": "DEFAULT", "source": "s"},
        ],
        "confidence": {"low_usd": low if low is not None else unit * 0.5, "high_usd": high if high is not None else unit * 1.5,
                       "point_usd": unit, "half_width_pct": 50.0, "validated": False},
        "line_items": {"machine": machine if machine is not None else hours * 75},
    }
    if calibration:
        e["calibration"] = calibration
    return e


def _record(*ests, key="k"):
    return {"id": "rec-" + key, "filename": f"{key}.step", "label": None, "result_json": {"estimates": list(ests)}}


def _actual(key, process="cnc_3axis", q=100, hours=None, cost=None, test=False):
    return {"id": f"gt-{key}-{q}", "evidence_sha256": key, "part_id": f"{key}.step", "process": process, "quantity": q,
            "actual_machine_hours": hours, "actual_unit_cost_usd": cost, "stand_in": test}


@pytest.mark.parametrize("estimate,actual,formula", [
    (0.014, 0.006, "$0.014 ÷ $0.006 − 1 = +133.3%"),
    (0.004, 0.002, "$0.004 ÷ $0.002 − 1 = +100.0%"),
    (0.00004, 0.00008, "$0.00004 ÷ $0.00008 − 1 = −50.0%"),
    (0.0000015, 0.000001, "$0.0000015 ÷ $0.000001 − 1 = +50.0%"),
    (0.0000145, 0.0000065, "$0.0000145 ÷ $0.0000065 − 1 = +123.1%"),
    (0.1256755, 0.1256, "$0.125676 ÷ $0.1256 − 1 = +0.1%"),
    (1.4e-12, 1.2e-12, "$1.4e-12 ÷ $1.2e-12 − 1 = +16.7%"),
    (0.00000004, 0.00000006, "$0.00000004 ÷ $0.00000006 − 1 = −33.3%"),
    (0.2355, 0.2225, "$0.2355 ÷ $0.2225 − 1 = +5.8%"),
    (10.006, 10.004, "$10.006 ÷ $10.004 − 1 = +0.02%"),
])
def test_fractional_cent_comparison_survives_display_and_adjustment(estimate, actual, formula):
    rec = _record(_est("cnc_3axis", 100, estimate, 0.25))
    row = acc.compare(_actual("k", cost=actual), rec)
    cost = row["cost"]
    assert cost["actual"] == actual and cost["estimate"] == estimate
    assert cost["low"] == estimate * 0.5 and cost["high"] == estimate * 1.5
    assert cost["error_pct"] == round((estimate / actual - 1) * 100, 2)
    assert cost["shown"]["formula"] == formula
    entry = acc.proposal([row])["processes"][0]["cost"]
    assert entry["factor"] == round(actual / estimate, 4) and entry["offer"] is False


def test_unrepresentable_price_ratio_stays_out_of_the_adjustment():
    row = acc.compare(_actual("k", cost=1e-310, hours=0.25), _record(_est("cnc_3axis", 100, 1, 0.25)))
    assert row["hours"] is not None and row["cost"] is None
    assert acc.proposal([row])["processes"][0]["cost"]["n"] == 0


@pytest.mark.parametrize("estimate_s,actual_s,formula", [
    (1, 2, "1.00 s ÷ 2.00 s − 1 = −50.0%"),
    (0.25, 0.1, "0.25 s ÷ 0.10 s − 1 = +150.0%"),
    (0.001, 0.002, "0.001 s ÷ 0.002 s − 1 = −50.0%"),
])
def test_short_cycles_never_round_to_zero_before_calibration(estimate_s, actual_s, formula):
    rec = _record(_est("cnc_3axis", 100, 1.5, estimate_s / 3600))
    row = acc.compare(_actual("k", hours=actual_s / 3600), rec)
    entry = acc.proposal([row])["processes"][0]["hours"]
    assert entry["factor"] == round(actual_s / estimate_s, 4) and entry["offer"] is False
    assert row["hours"]["actual"] == actual_s / 3600
    assert row["hours"]["estimate"] == estimate_s / 3600
    assert row["hours"]["shown"]["formula"] == formula


def test_error_is_estimate_over_actual_with_range_coverage():
    rec = _record(_est("cnc_3axis", 100, 50.0, 4.4))
    c = acc.compare(_actual("k", hours=4.1, cost=40.0), rec)
    assert c["hours"]["error_pct"] == pytest.approx(7.32, abs=0.01)    # 4.4 vs 4.1: +7%
    assert c["hours"]["inside"] is True                                  # 2.2 .. 6.6
    assert c["cost"]["error_pct"] == pytest.approx(25.0)
    assert c["cost"]["inside"] is True and c["cost"]["basis"] == "exact"
    c = acc.compare(_actual("k", hours=10.0, cost=200.0), rec)
    assert c["hours"]["inside"] is False and c["cost"]["inside"] is False


def test_cost_at_an_unpriced_quantity_is_never_a_line_between_two_prices():
    """ce-15: without the record's quantity model, an unpriced quantity isn't compared
    (it used to be graded against a log-log line ScaleCAD never computed)."""
    rec = _record(_est("cnc_3axis", 10, 100.0, 2.0), _est("cnc_3axis", 1000, 10.0, 2.0))
    c = acc.compare(_actual("k", q=100, cost=31.62), rec)
    assert c["cost"] is None and "priced 10, 1,000; this order was 100" in c["note"]
    c = acc.compare(_actual("k", q=5000, cost=9.0, hours=2.0), rec)
    assert c["cost"] is None and "priced 10, 1,000" in c["note"]
    assert c["hours"] is not None                                        # hours per part still compared


def test_method_not_priced_and_part_gone():
    rec = _record(_est("fdm", 100, 5.0, 1.0))
    assert acc.compare(_actual("k", hours=1.0), rec)["note"] == "ScaleCAD didn't price this method for this part"
    assert "no longer in ScaleCAD" in acc.compare(_actual("k", hours=1.0), None)["note"]


def test_comparison_uses_the_estimate_from_before_calibration():
    before = {"unit_cost_usd": 50.0, "cycle_time_hr": 4.4, "machine_cost_usd": 330.0, "low_usd": 25.0, "high_usd": 75.0}
    rec = _record(_est("cnc_3axis", 100, 44.0, 3.9, calibration={"before": before}))
    c = acc.compare(_actual("k", hours=4.1, cost=40.0), rec)
    assert c["hours"]["estimate"] == 4.4 and c["cost"]["estimate"] == 50.0
    assert c["calibrated_record"] is True


def _many(n, hours_err=0.1, process="cnc_3axis", start=0):
    rows = []
    for i in range(start, start + n):
        key = f"p{i}"
        est = 4.0
        actual = est / (1 + hours_err)
        rows.append(acc.compare(_actual(key, process=process, hours=actual, cost=40.0),
                                _record(_est(process, 100, 44.0, est), key=key)))
    return rows


def test_too_few_parts_is_said_and_eight_is_a_fair_picture():
    s = acc.summarize(_many(3))
    assert s["parts"] == 3 and s["enough"] is False and s["min_parts"] == 8
    assert s["hours"]["median_abs_pct"] == pytest.approx(10.0)
    s = acc.summarize(_many(8))
    assert s["enough"] is True and s["hours"]["inside"] == 8
    per = {p["process"]: p for p in s["per_process"]}
    assert per["cnc_3axis"]["hours"]["enough"] is True


def test_per_method_needs_three_and_test_rows_never_count():
    rows = _many(8) + _many(2, process="fdm", start=20)
    rows += [acc.compare(_actual("t1", hours=100.0, test=True), _record(_est("cnc_3axis", 100, 44.0, 4.0), key="t1"))]
    s = acc.summarize(rows)
    per = {p["process"]: p for p in s["per_process"]}
    assert per["fdm"]["hours"]["enough"] is False
    assert s["test"] == 1 and s["hours"]["worst_pct"] == pytest.approx(10.0)


def test_worst_is_the_largest_error_by_size_with_its_sign():
    rows = _many(2) + [acc.compare(_actual("x", hours=8.0), _record(_est("cnc_3axis", 100, 44.0, 4.0), key="x"))]
    s = acc.summarize(rows)
    assert s["hours"]["worst_pct"] == pytest.approx(-50.0)
    assert s["hours"]["worst"]["part_key"] == "x"


# --------------------------------------------------------------- calibration fit

def test_proposal_offers_a_factor_that_helps_held_out():
    rows = _many(9, hours_err=0.12)                     # ScaleCAD 12% high on every part
    p = {x["process"]: x for x in acc.proposal(rows)["processes"]}["cnc_3axis"]
    h = p["hours"]
    assert h["offer"] is True and h["factor"] == pytest.approx(1 / 1.12, abs=1e-3)
    assert h["before_pct"] == pytest.approx(12.0) and h["after_pct"] == pytest.approx(0.0, abs=0.1)


def test_proposal_declines_with_the_reason():
    assert {x["process"]: x for x in acc.proposal(_many(9, hours_err=0.01))["processes"]}["cnc_3axis"]["hours"]["why"] == "no_change"
    assert {x["process"]: x for x in acc.proposal(_many(9, hours_err=9.0))["processes"]}["cnc_3axis"]["hours"]["why"] == "out_of_range"
    few = acc.proposal(_many(4, hours_err=0.2))
    assert few["enough"] is False
    assert few["processes"][0]["hours"]["why"] == "org_few"
    two = acc.proposal(_many(8) + _many(2, process="fdm", start=30))
    assert {x["process"]: x for x in two["processes"]}["fdm"]["hours"]["why"] == "few"


def test_noisy_actuals_that_a_factor_cant_fix_are_not_offered():
    rows = []
    for i, ratio in enumerate([0.5, 2.0, 0.5, 2.0, 0.5, 2.0, 0.5, 2.0, 1.0]):
        key = f"n{i}"
        rows.append(acc.compare(_actual(key, hours=4.0 * ratio), _record(_est("cnc_3axis", 100, 44.0, 4.0), key=key)))
    h = acc.proposal(rows)["processes"][0]["hours"]
    assert h["offer"] is False and h["why"] in ("no_change", "no_better")


# --------------------------------------------------------------- overlay

def test_overlay_scales_hours_machine_line_and_cost_and_keeps_the_engine_numbers():
    result = {"estimates": [_est("cnc_3axis", 100, 100.0, 2.0, machine=150.0), _est("fdm", 100, 5.0, 1.0)],
              "decision": {"recommendation": {"100": {"process": "cnc_3axis", "unit_cost_usd": 100.0}},
                           "options": {"100": {"in_house": {"process": "cnc_3axis", "unit_cost_usd": 100.0, "low_usd": 50.0, "high_usd": 150.0},
                                               "outside": {"process": "fdm", "unit_cost_usd": 5.0}}}}}
    out = cal.overlay(result, {"cnc_3axis": {"hours": 0.8, "cost": 1.1, "hours_parts": 9, "cost_parts": 9}},
                      calibration_id="C1", applied_at="2026-10-22T00:00:00+00:00")
    assert out is not result and result["estimates"][0]["unit_cost_usd"] == 100.0   # input untouched
    e = out["estimates"][0]
    drivers = {d["name"]: d for d in e["drivers"]}
    assert drivers["cycle_time"]["value"] == pytest.approx(1.6) and drivers["cycle_time"]["provenance"] == "SHOP"
    assert drivers["machine_cost"]["value"] == pytest.approx(120.0)
    # 100 - 30 (machine) = 70, then × 1.1 = 77; the actuals line carries the +7.
    assert e["unit_cost_usd"] == pytest.approx(77.0)
    assert drivers[cal.CAL_DRIVER]["value"] == pytest.approx(7.0)
    assert e["confidence"]["low_usd"] == pytest.approx(38.5) and e["confidence"]["high_usd"] == pytest.approx(115.5)
    assert e["calibration"]["before"]["unit_cost_usd"] == 100.0
    assert e["calibration"]["before"]["cycle_time_hr"] == 2.0
    assert out["estimates"][1] == result["estimates"][1]                              # other methods unchanged
    assert out["decision"]["recommendation"]["100"]["unit_cost_usd"] == pytest.approx(77.0)
    assert out["decision"]["options"]["100"]["in_house"]["unit_cost_usd"] == pytest.approx(77.0)
    assert out["decision"]["options"]["100"]["outside"]["unit_cost_usd"] == 5.0
    assert out["calibration"]["processes"] == ["cnc_3axis"]
    # The comparison reads the engine's numbers back off the calibrated record.
    c = acc.compare(_actual("k", hours=2.0, cost=100.0), {"id": "r", "filename": "k.step", "result_json": out})
    assert c["hours"]["error_pct"] == 0.0 and c["cost"]["error_pct"] == 0.0


def test_overlay_without_factors_returns_the_same_object():
    result = {"estimates": [_est("fdm", 100, 5.0, 1.0)]}
    assert cal.overlay(result, {}, calibration_id="C", applied_at=None) is result
    assert cal.overlay(result, {"cnc_3axis": {"hours": 0.9}}, calibration_id="C", applied_at=None)["estimates"] == result["estimates"]


@pytest.mark.asyncio
async def test_served_hook_is_a_no_op_without_a_real_session():
    from unittest.mock import AsyncMock

    result = {"estimates": [_est("fdm", 100, 5.0, 1.0)]}
    assert await cal.apply_org_calibration(None, "org", result) is result
    assert await cal.apply_org_calibration(AsyncMock(), "org", result) is result


def test_calibration_updates_the_right_grade_and_lot_even_when_prices_start_equal():
    from copy import deepcopy

    first = _est("fdm", 10, 10.0, 1.0, machine=2.0)
    second = _est("fdm", 10, 10.0, 1.0, machine=6.0)
    first["material"], second["material"] = "PLA", "PEEK"
    other = dict(second, quantity=20, material="PLA")  # Same driver objects before serialization.
    choice = {"process": "fdm", "unit_cost_usd": 10.0, "material": "PLA"}
    decision = {
        "recommendation": {"10": dict(choice), "20": dict(choice)},
        "options": {10: {"in_house": dict(choice), "outside": None}},
        "if_redesigned": {"10": dict(choice, material="PEEK")},
    }
    for estimates in ([first, second, other], [second, first, other], [other, second, first]):
        source = {"estimates": estimates, "decision": decision}
        before = deepcopy(source)
        out = cal.overlay(source, {"fdm": {"hours": 1.5, "hours_parts": 8}}, calibration_id="C", applied_at=None)
        d = out["decision"]
        assert d["recommendation"]["10"]["unit_cost_usd"] == d["options"][10]["in_house"]["unit_cost_usd"] == 11
        assert d["recommendation"]["20"]["unit_cost_usd"] == d["if_redesigned"]["10"]["unit_cost_usd"] == 13
        assert source == before


@pytest.mark.parametrize(("original", "factor", "adjusted"), [
    (.0149, 1.2, .0179),
    (.0149, 1.5, .0224),
    (.0001, .25, .000025),
    (.0001, 1.05, .000105),
    (.004, 1.5, .006),
    (26.17, 1.2, 31.404),
])
def test_adjusted_cost_price_lines_range_and_original_agree(original, factor, adjusted):
    from decimal import Decimal
    from src.costing.footing import printed_items

    e = _est("cnc_3axis", 100, original, 1, machine=original)
    side = {"process": "cnc_3axis", "unit_cost_usd": original, "low_usd": original * .5,
            "high_usd": original * 1.5}
    report = {"estimates": [e], "decision": {"recommendation": {100: dict(side)},
                                             "options": {"100": {"in_house": dict(side)}}}}
    out = cal.overlay(report, {"cnc_3axis": {"cost": factor, "cost_parts": 8}}, calibration_id="C", applied_at=None)
    row, = out["estimates"]
    assert row["unit_cost_usd"] == row["confidence"]["point_usd"] == adjusted
    assert row["calibration"]["before"]["unit_cost_usd"] == e["unit_cost_usd"] == original
    for pick in (out["decision"]["options"]["100"]["in_house"], out["decision"]["recommendation"][100]):
        assert pick["unit_cost_usd"] == adjusted
        assert pick["low_usd"] == row["confidence"]["low_usd"] > 0
        assert pick["high_usd"] == row["confidence"]["high_usd"] > adjusted
    amounts = printed_items(row["line_items"], adjusted)
    assert sum(amounts.values()) == Decimal(str(adjusted))
    assert set(amounts) == {"machine", "your_actuals"}
    assert acc.raw_view(row)["cost"] == original


def test_machine_adjustment_replays_small_original_variable_and_machine_costs():
    from src.services.outbound import cost_record

    e = _est("fdm", 100, .0001, 1.0, machine=.0001)
    e["variable_cost_usd"] = .0001
    out = cal.overlay({"estimates": [e]}, {"fdm": {"hours": .25, "hours_parts": 8, "cost": 2, "cost_parts": 8}},
                      calibration_id="C", applied_at=None)
    row, = out["estimates"]
    assert row["unit_cost_usd"] == .00005
    assert row["variable_cost_usd"] == .000025
    assert row["line_items"] == {"machine": .000025, "your_actuals": .000025}
    restored, = cost_record(out)["estimates"]
    assert restored["variable_cost_usd"] == restored["unit_cost_usd"] == .0001
    assert restored["line_items"] == {"machine": .0001}


def test_a_missing_before_value_cannot_calibrate_the_same_output_twice():
    for marker in ({"id": "C"}, {"before": {}}, {"before": {"low_usd": 9}}, True):
        rec = _record(_est("cnc_3axis", 100, 44.0, 3.9, calibration=marker))
        row = acc.compare(_actual("k", hours=4.1, cost=40.0), rec)
        assert row["hours"] is row["cost"] is None
        assert "before calibration" in row["note"]
