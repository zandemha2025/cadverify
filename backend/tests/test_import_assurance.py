"""File lineage, effectivity and control totals across the six fixture adapters."""

import json

import pytest
from src.imports.contracts import Preview
from src.imports.reconcile import reconcile
from src.imports.samples import sample

from tests.test_import_staging import dry, unpack


def test_moving_a_line_to_a_new_page_does_not_change_its_business_identity():
    rows = unpack("sap")
    for i, row in enumerate(rows):
        row.update(page="1" if i < 3 else "2", expected_pages="2")
    records, clean = dry("sap", rows)
    assert clean["publishable"]
    prior = {r["source_key"]: r for r in records}
    rows[2]["page"] = "2"
    body = Preview.model_validate({**sample("sap"), "format": "json", "content": json.dumps(rows)})
    again, report = reconcile(body, prior, {})
    assert report["publishable"] and report["counts"]["unchanged"] == 5
    assert again[2]["digest"] == records[2]["digest"]
    assert again[2]["normalized"]["page"] == "2"


def test_bom_in_utf8_json_preserves_source_identifiers():
    data = sample("teamcenter")
    data["content"] = "\ufeff" + data["content"]
    rows, report = reconcile(Preview.model_validate(data), {}, {})
    assert report["publishable"] and rows[0]["normalized"]["part_id"] == "000017"


@pytest.mark.parametrize(
    "when", ["9999-12-31T23:59:59-12:00", "0001-01-01T00:00:00+10:00", "2027-01-01T00:00:00+00:00:20"]
)
def test_export_offset_has_a_real_utc_instant(when):
    with pytest.raises(ValueError):
        Preview.model_validate({**sample("sap"), "as_of": when})


def test_mixed_site_and_scoped_commercial_lines_cannot_borrow_a_receipt():
    rows = unpack("sap")
    rows[2].update(usage_id="holder", usage_version="1", drawing="B")
    for i in (3, 4):
        rows[i].update(usage_id="holder", usage_version="1", drawing="B")
    assert dry("sap", rows)[1]["publishable"]
    rows[3]["usage_id"] = "another"
    assert not dry("sap", rows)[1]["publishable"]


def test_received_invoice_and_open_units_remain_distinct():
    rows = unpack("sap")
    invoice = {**rows[2], "kind": "invoice", "parent_key": "000019", "source_key": "inv-1", "quantity": "7"}
    report = dry("sap", [*rows, invoice])[1]
    order = report["summary"]["orders"][0]
    assert order["received"] == "4" and order["invoiced_units"] == "7"
    assert order["pending_receipt_units"] == "3" and order["outstanding"] == "6"
    invoice["quantity"] = "11"
    assert not dry("sap", [*rows, invoice])[1]["publishable"]


@pytest.mark.parametrize("source", ["windchill", "teamcenter"])
def test_dataset_and_document_cannot_extend_a_different_iteration(source):
    rows = unpack(source)
    if source == "windchill":
        rows.append({**rows[0], "kind": "document", "source_key": "document-1", "parent_key": "parent"})
    assert dry(source, rows)[1]["publishable"]
    rows[-1]["iteration"] = "02"
    assert not dry(source, rows)[1]["publishable"]


def test_sap_bom_occurrence_honors_alternative_and_effectivity():
    first = unpack("sap")[0]
    second = {**first, "source_key": "child", "part_id": "000002"}
    link = {
        **first,
        "source_key": "line-1",
        "kind": "occurrence",
        "parent_key": first["source_key"],
        "child_key": "child",
        "unit": "EA",
        "quantity": "1",
        "alternative": "01",
    }
    assert dry("sap", [first, second, link])[1]["publishable"]
    link["valid_until"] = sample("sap")["as_of"]
    assert not dry("sap", [first, second, link])[1]["publishable"]


def test_shift_requires_a_known_timezone_if_declared():
    rows = unpack("mes")
    rows[0]["zone"] = "Mars/Station"
    assert not dry("mes", rows)[1]["publishable"]


def test_fallback_hour_counts_elapsed_minutes_once():
    shift = unpack("mes")[0]
    shift.update(zone="America/New_York", start="2025-11-02T01:15:00-04:00", end="2025-11-02T01:15:00-05:00")
    summary = dry("mes", [shift])[1]["summary"]["resources"][0]
    assert summary["staffed_min"] == summary["free_min"] == 60


def test_pricing_compares_one_supplier_once_under_one_buyer_scope():
    a, b = unpack("sourcing")
    repeat = {**b, "source_key": "other", "quote_id": "new"}
    for rows in [
        [a, b, repeat],
        [a, {**b, "site_id": "SITE-B"}],
        [a, {**b, "usage_id": "other", "usage_version": "1"}],
    ]:
        assert not dry("sourcing", rows, allowed_sites=["SITE-A", "SITE-B"])[1]["summary"]["comparable_terms"]
    b["quantity"] = "10.0"
    assert dry("sourcing", [a, b])[1]["summary"]["comparable_terms"]


def test_award_amount_must_match_the_recipient_and_quantity_break():
    rows = unpack("sourcing")
    award = {**rows[0], "kind": "award", "source_key": "award", "parent_key": rows[0]["source_key"]}
    assert dry("sourcing", [*rows, award])[1]["publishable"]
    for key, value in [
        ("quantity", "100"),
        ("unit_price", "1"),
        ("tooling", "100"),
        ("exclusions", "no duty"),
    ]:
        assert not dry("sourcing", [*rows, {**award, key: value}])[1]["publishable"]


def test_event_before_source_or_expired_at_award_time_remains_ineligible():
    a, b = unpack("sourcing")
    a.update(valid_until=sample("sourcing")["as_of"])
    child = {
        **a,
        "kind": "award",
        "source_key": "award",
        "parent_key": a["source_key"],
        "event_time": a["valid_until"],
    }
    assert not dry("sourcing", [a, b, child])[1]["publishable"]


def test_missing_price_is_not_an_explicit_zero_control():
    rows = unpack("sap")
    rows[1]["currency"] = "USD"
    totals = dry("sap", rows)[1]["totals_by_currency_unit"]
    assert next(r for r in totals if r["kind"] == "stock")["amount"] is None


def test_untrusted_json_values_cannot_break_the_staging_response():
    rows = unpack("sap")
    rows[1]["quantity"] = float("nan")
    with pytest.raises(ValueError):
        dry("sap", rows)
    rows[1]["quantity"] = None
    assert not dry("sap", rows)[1]["publishable"]


@pytest.mark.parametrize("field,value", [("unit", "KG"), ("pack_size", "20")])
def test_base_material_and_order_share_a_pack_and_unit(field, value):
    rows = unpack("sap")
    rows[0].update(unit="EA", pack_size="1")
    assert dry("sap", rows)[1]["publishable"]
    rows[0][field] = value
    assert not dry("sap", rows)[1]["publishable"]


def test_sap_alternatives_do_not_merge_into_a_single_configured_tree():
    first = unpack("sap")[0]
    child = {**first, "source_key": "child", "part_id": "000002"}
    a = {
        **first,
        "source_key": "line-1",
        "kind": "occurrence",
        "parent_key": first["source_key"],
        "child_key": "child",
        "unit": "EA",
        "quantity": "1",
        "alternative": "01",
    }
    b = {**a, "source_key": "line-2", "alternative": "02"}
    assert not dry("sap", [first, child, a, b])[1]["publishable"]
