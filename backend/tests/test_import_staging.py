"""File-level production rules tested without a connector or network."""

import csv
import io
import json

import pytest
from src.imports.contracts import Preview
from src.imports.reconcile import reconcile
from src.imports.samples import sample


def unpack(source):
    data = sample(source)
    if data["format"] == "csv":
        return list(csv.DictReader(io.StringIO(data["content"])))
    return json.loads(data["content"])


def dry(source, rows, **extra):
    data = {**sample(source), "format": "json", "content": json.dumps(rows), "expected_rows": len(rows), **extra}
    return reconcile(Preview.model_validate(data), {}, {})


@pytest.mark.parametrize(
    "index,change",
    [
        (0, {"source_key": 17}),
        (1, {"quantity": None}),
        (1, {"quantity": "-1"}),
        (1, {"quantity": "1.5"}),
        (1, {"unit": "unknown"}),
        (1, {"site_id": "sister plant"}),
        (1, {"event_time": "2026-01-01T12:00:00"}),
        (2, {"unit_price": "9,25"}),
        (2, {"currency": "ZZZ"}),
        (2, {"pack_size": "2"}),
        (3, {"unit": "KG"}),
        (3, {"parent_key": "missing"}),
        (3, {"quantity": "100"}),
        (4, {"quantity": "7"}),
    ],
)
def test_invalid_commercial_rows_reject_the_snapshot(index, change):
    rows = unpack("sap")
    rows[index].update(change)
    _, report = dry("sap", rows)
    assert not report["publishable"] and (report["rejects"] or report["issues"])


def test_original_ids_real_zero_exact_totals_and_repeated_events():
    rows = unpack("sap")
    entries, report = dry(
        "sap",
        rows + [rows[1]],
        expected_rows=5,
        quantity_totals={"stock/EA": "0", "order/EA": "10", "receipt/EA": "6", "reversal/EA": "2"},
        currency_totals={"USD": "92.50"},
    )
    assert report["publishable"] and report["counts"]["duplicates"] == 1
    assert entries[0]["source_key"] == "000017" and entries[1]["normalized"]["quantity"] == "0"
    assert not dry("sap", rows, currency_totals={"USD": "90"})[1]["publishable"]
    assert not dry("sap", rows + [dict(rows[0], description="other")])[1]["publishable"]


def test_page_two_interruption_stops_publication():
    rows = unpack("sap")
    for i, row in enumerate(rows):
        row.update(page=str(i // 2 + 1), expected_pages="3")
    assert not dry("sap", rows[:4])[1]["publishable"]
    assert dry("sap", rows)[1]["publishable"]
    assert not dry("sap", rows, complete=False)[1]["publishable"]


def test_plm_child_and_configuration_checks():
    for source in ("windchill", "teamcenter"):
        rows = unpack(source)
        assert not dry(source, [rows[0], *rows[2:]])[1]["publishable"]
        duplicate = {**rows[0], "iteration": "02", "source_key": "iteration-2"}
        assert not dry(source, [*rows, duplicate])[1]["publishable"]
        rows[2]["child_key"] = "parent"
        assert not dry(source, rows)[1]["publishable"]
    rows = unpack("teamcenter")
    rows[2]["variant"] = "other"
    assert not dry("teamcenter", rows)[1]["publishable"]


def test_midnight_and_repeated_outage_windows_never_create_free_time():
    rows = unpack("mes")
    rows[0].update(start="2026-05-01T23:00:00+03:00", end="2026-05-02T03:00:00+03:00")
    rows[1].update(start="2026-05-01T23:30:00+03:00", end="2026-05-02T01:00:00+03:00")
    _, report = dry("mes", [rows[0], rows[1], dict(rows[1], source_key="repeat")])
    assert report["publishable"]
    (item,) = report["summary"]["resources"]
    assert item["free_min"] == 150 and item["blocked_min"] == 90


def test_commercial_terms_and_withdrawal_never_merge_recipients():
    rows = unpack("sourcing")
    for change in ({"quantity": "20"}, {"finish": "polish"}, {"drawing": "C"}, {"terms": "FOB"}):
        _, report = dry("sourcing", [rows[0], {**rows[1], **change}])
        assert report["publishable"] and not report["summary"]["comparable_terms"]
    withdrawn = {
        "source_key": "withdraw",
        "kind": "withdrawal",
        "parent_key": "offer-001",
        "event_time": rows[0]["event_time"],
        "revision": "0001",
    }
    _, report = dry("sourcing", [*rows, withdrawn])
    assert [x["active"] for x in report["summary"]["offers"]] == [False, True]


def test_quality_hold_and_expired_deviation():
    rows = unpack("quality")
    deviation = {
        "kind": "deviation",
        "lot": "H-02",
        "authority": "buyer",
        "valid_until": "2024-01-01T00:00:00Z",
        "source_key": "deviation",
        "revision": "0001",
        "event_time": rows[0]["event_time"],
        "part_id": "000017",
        "site_id": "SITE-A",
        "parent_key": "report-02",
        "drawing": "B",
        "disposition": "deviation",
    }
    _, report = dry("quality", [*rows, deviation])
    assert report["summary"]["held_lots"] == ["H-02"] and not report["summary"]["release_authorized"]


def test_mapping_and_missing_headers_preserve_original_keys():
    rows = unpack("sap")
    for row in rows:
        row["MATNR"] = row.pop("part_id")
    mapping = {k: k for k in rows[0]}
    mapping["MATNR"] = "part_id"
    assert dry("sap", rows, mapping=mapping)[1]["publishable"]
    with pytest.raises(ValueError, match="mapping"):
        dry("sap", rows)
    with pytest.raises(ValueError, match="Repeated JSON field"):
        dry("sap", rows, content='[{"unit":"EA","unit":"KG"}]')
