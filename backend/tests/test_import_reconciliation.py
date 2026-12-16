"""Reconciliation rules at source boundaries. All inputs are invented export rows."""

import json
from datetime import datetime, timedelta, timezone

import pytest
from src.imports.contracts import Preview
from src.imports.reconcile import reconcile
from src.imports.samples import sample

from tests.test_import_staging import dry, unpack


def reconcile_after(source, prior, current):
    records, report = dry(source, prior)
    assert report["publishable"]
    previous = {row["source_key"]: row for row in records}
    body = Preview.model_validate(
        {**sample(source), "format": "json", "content": json.dumps(current), "expected_rows": len(current)}
    )
    return reconcile(body, previous, {})[1]


def test_sap_requires_identifiable_lines_and_base_stock_status():
    for index, key in [(2, "line"), (2, "document"), (1, "stock_status")]:
        rows = unpack("sap")
        del rows[index][key]
        assert dry("sap", rows)[1]["counts"]["rejected"] > 0, key
    rows = unpack("sap")
    duplicate = dict(rows[2], source_key="different-event")
    assert not dry("sap", [*rows, duplicate])[1]["publishable"]


def test_pack_inheritance_is_exact_and_unit_reconciliation_is_never_assumed():
    rows = unpack("sap")
    rows[1].update(pack_size="6")
    rows[2].update(pack_size="6")
    assert not dry("sap", rows)[1]["publishable"]
    rows[3].update(pack_size="6")
    rows[4].update(pack_size="6")
    assert dry("sap", rows)[1]["publishable"]


def test_separate_order_events_preserve_tax_and_invoice_amounts():
    rows = unpack("sap")
    order = rows[2]

    def event(kind, qty, price=None):
        return {
            **{k: order[k] for k in ("revision", "event_time", "site_id", "part_id", "unit")},
            "kind": kind,
            "quantity": str(qty),
            "source_key": kind + "-0001",
            "parent_key": order["source_key"],
            **({"unit_price": price, "currency": order["currency"]} if price else {}),
        }

    events = [
        event("schedule", 10),
        event("cancellation", 1),
        event("invoice", 4, "9.25"),
        event("tax", 1, "5.55"),
    ]
    report = dry("sap", [*rows, *events])[1]
    assert report["publishable"]
    line = report["summary"]["orders"][0]
    assert line["received"] == "4" and line["outstanding"] == "5"
    assert line["scheduled"] == "10" and line["invoiced_amount"] == "37.00" and line["tax_amount"] == "5.55"
    assert line["document"] == "000070" and line["line"] == "0010" and line["currency"] == "USD"
    assert not dry("sap", [*rows, event("schedule", 11)])[1]["publishable"]


def test_dates_are_offsets_and_half_open_at_the_export_instant():
    body = sample("sourcing")
    rows = unpack("sourcing")
    for field, when in (("valid_until", body["as_of"]), ("valid_from", "2050-01-01T00:00:00Z")):
        modified = [{**rows[0], field: when}, rows[1]]
        if field == "valid_from":
            modified[0]["valid_until"] = "2051-01-01T00:00:00Z"
        report = dry("sourcing", modified)[1]
        assert not report["summary"]["offers"][0]["active"] and not report["summary"]["comparable_terms"]
    quality = unpack("quality")
    quality[0]["valid_until"] = body["as_of"]
    assert dry("quality", quality)[1]["summary"]["held_lots"] == ["H-01", "H-02"]


def test_offer_breakdown_explains_totals_separately_from_file_control_amounts():
    a, b = unpack("sourcing")
    a.update(tooling="16.25")
    report = dry("sourcing", [a, b])[1]
    assert report["totals_by_currency_unit"] == [
        {"kind": "quote", "currency": "USD", "unit": "EA", "quantity": "20", "amount": "152.50"}
    ]
    offer = report["summary"]["offers"][0]
    assert offer["quantity"] == "10" and offer["unit"] == "EA"
    assert offer["unit_price"] == "7.25" and offer["lot_charge"] == "25" and offer["tooling"] == "16.25"
    assert offer["currency"] == "USD" and offer["total"] == "113.75"


def test_sourcing_never_ranks_a_duplicate_supplier_or_different_pack():
    a, b = unpack("sourcing")
    for replacement in ({"supplier_site_id": a["supplier_site_id"]}, {"pack_size": "10"}):
        report = dry("sourcing", [a, {**b, **replacement}])[1]
        assert not report["summary"]["comparable_terms"]
    # Different sites can share a parent. Show their relationship with the offer.
    b.update(supplier_parent=a["supplier_parent"])
    report = dry("sourcing", [a, b])[1]
    assert report["summary"]["offers"][1]["parent"] == a["supplier_parent"]


@pytest.mark.parametrize(
    "field,first,other",
    [
        ("material_class", "polymer", "titanium"),
        ("program", "Launch", "Service"),
        ("region", "US", "DE"),
        ("configuration", "milled", "printed"),
        ("variant", "left", "right"),
        ("iteration", "001", "002"),
        ("rule", "released", "latest"),
        ("revision_rule", "R1", "R2"),
        ("alternative", "A", "B"),
        ("occurrence", "01", "02"),
        ("sha256", "a" * 64, "b" * 64),
        ("annual_volume", "0", "10000"),
        ("units_per_parent", "1", "2"),
    ],
)
def test_sourcing_requires_matching_declared_scope_for_comparison_and_award(field, first, other):
    a, b = unpack("sourcing")
    a[field] = first
    for candidate in (b, {**b, field: other}):
        report = dry("sourcing", [a, candidate])[1]
        assert report["publishable"]
        assert not report["summary"]["comparable_terms"]
        assert not report["summary"]["award_authorized"]
        assert [offer["total"] for offer in report["summary"]["offers"]] == ["97.50", "105.00"]

    award = dict(a, kind="award", source_key="awarded", parent_key=a["source_key"])
    assert dry("sourcing", [a, award])[1]["publishable"]
    assert not dry("sourcing", [a, {**award, field: other}])[1]["publishable"]
    del award[field]
    assert not dry("sourcing", [a, award])[1]["publishable"]


def test_matching_numeric_breaks_and_sparse_withdrawals_preserve_offer_identity():
    a, b = unpack("sourcing")
    a.update(program="Launch", annual_volume="100", units_per_parent="2")
    b.update(program="Launch", annual_volume="100.00", units_per_parent="2.0", revision="0002")
    assert dry("sourcing", [a, b])[1]["summary"]["comparable_terms"]
    notice = dict(
        kind="withdrawal", source_key="w", parent_key=a["source_key"],
        revision="0001", event_time=a["event_time"],
    )
    withdrawn = dry("sourcing", [a, b, notice])[1]
    assert withdrawn["publishable"]
    assert [offer["active"] for offer in withdrawn["summary"]["offers"]] == [False, True]
    assert not dry("sourcing", [a, b, dict(notice, program="Service")])[1]["publishable"]


@pytest.mark.parametrize("kind", ["award", "withdrawal"])
def test_sourcing_pack_and_numeric_terms_must_match_the_parent(kind):
    quote = unpack("sourcing")[0]
    quote.update(pack_size="12", annual_volume="999999999999", units_per_parent="1")
    event = dict(quote, kind=kind, parent_key=quote["source_key"], source_key="event", pack_size="12.0")
    event.update(annual_volume="999999999999.000000", units_per_parent="1.000")
    if kind == "withdrawal":
        del event["quantity"]
    assert dry("sourcing", [quote, event])[1]["publishable"]
    for field, value in (("pack_size", "6"), ("annual_volume", "NaN"), ("units_per_parent", "1.5")):
        assert not dry("sourcing", [quote, {**event, field: value}])[1]["publishable"]


def test_sourcing_events_must_match_their_recipient_and_commercial_scope():
    a, b = unpack("sourcing")
    for kind in ("withdrawal", "award"):
        wrong_recipient = dict(
            a, kind=kind, source_key="event", parent_key=a["source_key"], supplier_site_id=b["supplier_site_id"]
        )
        assert not dry("sourcing", [a, b, wrong_recipient])[1]["publishable"]


def test_award_requires_a_live_offer_at_the_instant_of_the_award():
    a, b = unpack("sourcing")
    cutoff = datetime.fromisoformat(a["event_time"]) + timedelta(hours=3)
    withdrawal = dict(
        a, kind="withdrawal", source_key="withdraw", parent_key=a["source_key"], event_time=cutoff.isoformat()
    )
    repeat = dict(withdrawal, source_key="repeat", event_time=(cutoff + timedelta(hours=1)).isoformat())
    prior = [a, b, withdrawal, repeat]

    def award(quote, when):
        return dict(quote, kind="award", source_key="award", parent_key=quote["source_key"], event_time=when)

    same_instant = cutoff.astimezone(timezone(timedelta(hours=-5))).isoformat()
    for when in (same_instant, (cutoff + timedelta(microseconds=1)).isoformat()):
        report = reconcile_after("sourcing", prior, [award(a, when), *prior])
        assert not report["publishable"]
        assert report["rejects"] == [
            {"row": 1, "key": "award", "reason": "Quote withdrawn at or before award"}
        ]
    earlier = award(a, (cutoff - timedelta(microseconds=1)).isoformat())
    for event in (earlier, award(b, cutoff.isoformat())):
        report = reconcile_after("sourcing", prior, [event, *prior])
        assert report["publishable"]
        assert [offer["active"] for offer in report["summary"]["offers"]] == [False, True]
    # A late withdrawal can also contradict an award carried over from the last export.
    committed = [a, b, award(a, (cutoff + timedelta(minutes=1)).isoformat())]
    report = reconcile_after("sourcing", committed, [*committed, withdrawal])
    assert not report["publishable"] and report["rejects"][0]["key"] == "award"


def test_document_and_change_must_belong_to_the_effective_part():
    rows = unpack("windchill")
    for kind in ("document", "change"):
        attached = dict(rows[0], source_key="record", kind=kind, parent_key="insert", change_notice="ECO-7")
        assert not dry("windchill", [*rows, attached])[1]["publishable"]
        attached.update(parent_key="parent")
        assert dry("windchill", [*rows, attached])[1]["publishable"]


def test_mes_cannot_turn_unknown_or_impossible_losses_into_capacity():
    rows = unpack("mes")
    free_start = datetime.fromisoformat(rows[-1]["end"])
    op = dict(
        rows[0],
        source_key="op-1",
        kind="operation",
        order="job-2",
        operation="cut",
        start=free_start.isoformat(),
        end=(free_start + timedelta(minutes=120)).isoformat(),
        setup_minutes="20",
        run_minutes="100",
        disposition="complete",
    )
    report = dry("mes", [*rows, op])[1]
    assert report["publishable"]
    resource = report["summary"]["resources"][0]
    assert resource["free_min"] == 210 and resource["setup_min"] == 20 and resource["run_min"] == 100
    for patch in (
        {"run_minutes": "101"},
        {"start": free_start.replace(microsecond=5).isoformat()},
        {"resource": "Unstaffed"},
    ):
        assert not dry("mes", [*rows, {**op, **patch}])[1]["publishable"]
    assert not dry("mes", [*rows, op, dict(op, source_key="op-2")])[1]["publishable"]
    rows[1].pop("reason")
    assert not dry("mes", rows)[1]["publishable"]


def test_operation_minutes_exclude_overlapping_maintenance_and_downtime_once():
    shift, stop, maintenance, reservation = unpack("mes")
    prior = [shift, stop, maintenance, dict(stop, source_key="repeat")]
    # The first 180 minutes contain a 60-minute stop and 60 minutes of maintenance overlapping by 30.
    work = dict(
        shift,
        source_key="op",
        kind="operation",
        order="job-3",
        operation="mill",
        end=reservation["end"],
        setup_minutes="20",
        run_minutes="70",
        disposition="complete",
    )
    report = reconcile_after("mes", prior, [work, *prior])
    assert report["publishable"]
    resource = report["summary"]["resources"][0]
    assert resource["free_min"] == 300 and resource["setup_min"] == 20 and resource["run_min"] == 70
    for patch in (
        {"run_minutes": "71"},
        {"start": stop["start"], "end": stop["end"], "run_minutes": "40"},
        {"start": stop["end"], "end": maintenance["end"], "run_minutes": "10"},
    ):
        report = reconcile_after("mes", prior, [*prior, {**work, **patch}])
        assert not report["publishable"]
        assert "Setup and run time exceed the operating minutes available after stops." in report["issues"]
    # The same work can finish on another staffed resource, even at the same site.
    parallel = [
        dict(shift, resource="Mill 02", source_key="shift-2"),
        dict(work, resource="Mill 02", run_minutes="160"),
    ]
    assert reconcile_after("mes", prior, [*prior, *parallel])["publishable"]


def test_late_stop_spanning_adjacent_operations_limits_each_work_window():
    shift, stop, _, reservation = unpack("mes")
    middle = (datetime.fromisoformat(stop["start"]) + timedelta(minutes=30)).isoformat()
    first = dict(
        shift,
        source_key="op-1",
        kind="operation",
        order="job",
        operation="cut",
        end=middle,
        setup_minutes="10",
        run_minutes="20",
        disposition="complete",
    )
    second = dict(first, source_key="op-2", operation="finish", start=middle, end=reservation["end"])
    # The reservation can belong to this job. Only the outage removes 30 minutes from each operation.
    for minutes, valid in (("80", True), ("81", False)):
        prior = [shift, reservation, first, {**second, "run_minutes": minutes}]
        assert reconcile_after("mes", prior, [*prior, stop])["publishable"] is valid


def test_quality_deviation_is_bound_to_its_exact_drawing_and_lot():
    rows = unpack("quality")
    wrong = dict(
        rows[1],
        kind="deviation",
        source_key="approval",
        disposition="deviation",
        authority="Reviewer",
        valid_until="2050-01-01T00:00:00Z",
        parent_key=rows[1]["source_key"],
    )
    assert dry("quality", [*rows, wrong])[1]["publishable"]
    for patch in ({"drawing": "C"}, {"lot": "H-01"}, {"part_id": "999"}, {"disposition": "pass"}):
        assert not dry("quality", [*rows, {**wrong, **patch}])[1]["publishable"]


def test_hundred_distinct_lines_are_atomic_over_three_pages():
    exported = sample("sap")
    row = unpack("sap")[0]
    rows = [
        dict(row, part_id=f"{i:06d}", source_key=f"{i:06d}", page=str(1 + i // 40), expected_pages="3")
        for i in range(100)
    ]

    def stage(records, **settings):
        body = Preview.model_validate(
            {**exported, "expected_rows": 100, "format": "json", "content": json.dumps(records), **settings}
        )
        return reconcile(body, {}, {})[1]

    assert not stage(rows[:80])["publishable"]
    assert not stage([*rows, dict(rows[-1], unit="unknown")])["publishable"]
    assert not stage(rows, complete=False)["publishable"]
    once = stage([*rows, rows[-1]])
    assert once["counts"] == {"received": 101, "accepted": 100, "unchanged": 1, "duplicates": 1, "rejected": 0}
    assert once["publishable"] and stage([*rows, rows[-1]]) == once
