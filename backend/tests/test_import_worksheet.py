"""Flat exports have no approval, write-back, price or supplier prerequisites."""

from copy import deepcopy

import pytest
from src.imports.worksheet import calculate, columns, verify

from tests.test_import_worksheet_pg import FILE, request

PAIRS = (
    "Style\tLocation\tSize\tGood pairs\tYield %\nRUN-01\t深圳\t038\t60\t90%\nRUN-01\t深圳\t040\t120\t90%\n"
)
MAPPING = {
    "item": "Style",
    "site": "Location",
    "size": "Size",
    "demand": "Good pairs",
    "yield_percent": "Yield %",
}


def run(**changes):
    opts = request(**changes)
    return calculate(opts.pop("content"), opts)


def pairs(content=PAIRS, **changes):
    opts = request(
        content, kind="pairs", delimiter="tab", header=1, mapping=MAPPING, capacity=201, unit_confirmed=True
    )
    opts.update(changes)
    return calculate(opts.pop("content"), opts)


def test_round_each_size_before_testing_capacity():
    assert columns(PAIRS, "pairs", "tab", 1)["mapping"] == MAPPING
    a = pairs()
    assert [x["result"]["starts"] for x in a["rows"]] == [67, 134]
    assert a["summary"] == {"required_pairs": 180, "starts": 201, "short_starts": 0}
    assert pairs(PAIRS.replace("90%", "80%"))["summary"]["short_starts"] == 24
    assert pairs(capacity=None)["summary"]["short_starts"] is None
    assert pairs(PAIRS.replace("90%", ""))["summary"] is None
    assert pairs(PAIRS.replace("深圳", "X", 1))["summary"] is None
    assert pairs(PAIRS.replace("040", "038"))["summary"] is None


def test_no_implicit_unit_or_zero_allocation_or_invented_yield():
    with pytest.raises(ValueError, match="unit"):
        pairs(unit_confirmed=False)
    missing = {key: v for key, v in request()["mapping"].items() if key != "reserved"}
    with pytest.raises(ValueError, match="reserved"):
        run(mapping=missing)
    with pytest.raises(ValueError, match="reserved"):
        run(reservations_excluded=True)
    no_yield = {k: v for k, v in MAPPING.items() if k != "yield_percent"}
    with pytest.raises(ValueError, match="yield"):
        pairs(mapping=no_yield)
    assert (
        pairs(PAIRS.replace("Yield %", "unused"), mapping=no_yield, assumed_yield=80)["summary"]["starts"]
        == 225
    )
    assert (
        run(content=FILE.replace("Reserved", "Other"), mapping=missing, reservations_excluded=True)[
            "summary"
        ]["short_lines"]
        == 0
    )


@pytest.mark.parametrize(
    "old,new",
    [
        ("260", "-1"),
        ("PCS", "Pack"),
        ("1.250", "1.25"),
        ("1.250", "1e3"),
        ("260", "=2+3"),
        ("00007", "=URL()"),
        ("00007", ""),
        ("Comment\r\n", "Comment;Extra\r\n"),
    ],
)
def test_unsafe_ambiguous_or_incomplete_row_blocks_totals(old, new):
    r = run(content=FILE.replace(old, new))
    assert r["summary"] is None and r["rows"][0]["reason"]


def test_blank_rows_quoting_original_number_and_ignored_columns():
    r = run(
        content=FILE.replace("unused-value", '"comment; extra\r\ntext"') + "\r\n00008;B;2000;10;5;ea;skip\r\n"
    )
    assert r["ignored"] == ["Comment"] and r["blank_rows"] == 1
    assert [row["line"] for row in r["rows"]] == [3, 6]
    assert r["rows"][1]["result"] == {"available": 1990, "gap": 0}
    assert r["summary"] == {"short_lines": 1, "excess_reservations": 0}
    assert run(content=FILE.replace("260", "1300"))["summary"]["excess_reservations"] == 1


def test_header_mapping_conflicts_and_limits():
    assert "demand" not in columns(FILE.replace("Comment", "Demand"), "stock", "semicolon", 2)["mapping"]
    for broken in [
        FILE.replace("Comment", "SKU"),
        FILE.replace("Comment", ""),
        FILE.replace("Comment", "=1"),
        FILE + "\0",
        FILE + "a\n" * 10000,
    ]:
        with pytest.raises(ValueError):
            run(content=broken)
    with pytest.raises(ValueError):
        run(mapping={**request()["mapping"], "reserved": "Required"})
    with pytest.raises(ValueError):
        run(content="x" * 8_000_001)


def test_adverse_file_replay_fails_even_if_unused_fields_change():
    report = run()
    verify(report, FILE)
    for field in ("summary", "rows", "file_sha256", "policy"):
        bad = deepcopy(report)
        bad[field] = None
        with pytest.raises((TypeError, ValueError)):
            verify(bad, FILE)
    with pytest.raises(ValueError):
        verify(report, FILE.replace("unused-value", "edited"))


def test_downloaded_example_stays_fictional_and_a_manual_override_cannot_hide_pack_units():
    checked = run(content=FILE.replace("Comment", "ScaleCAD practice only"), sample=False)
    assert checked["policy"]["sample"]
    with pytest.raises(ValueError, match="unit"):
        run(
            content=FILE.replace("PCS", "Box"),
            mapping={k: v for k, v in request()["mapping"].items() if k != "unit"},
            unit_confirmed=True,
        )


def test_zero_limit_differs_from_an_unknown_limit_and_no_catalog_is_required():
    assert pairs(capacity=0)["summary"]["short_starts"] == 201
    assert pairs(capacity=None)["summary"]["short_starts"] is None
    assert run(
        content="Item,Stock,Demand\n0007,10,15",
        header=1,
        delimiter="comma",
        mapping={"item": "Item", "on_hand": "Stock", "demand": "Demand"},
        single_site="本社",
        reservations_excluded=True,
        unit_confirmed=True,
    )["rows"][0]["result"] == {"available": 10, "gap": 5}
