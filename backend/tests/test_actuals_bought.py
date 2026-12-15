"""Actuals: what we paid a supplier is not what it cost us to make (op-18).

A supplier's invoice is compared with ScaleCAD's buy price (the record's outside
side at the same quantity), never with the in-house estimate, and never
calibrates your machines. The import says which a file is, guessed from its
headers, and a row's own Kind cell wins.
"""
from __future__ import annotations

from copy import deepcopy

from src.services import accuracy_service as acc
from src.services.actuals_service import Mapping, Table, guess_source, kind_of


def _est(process, qty, cost, hours, *, owned=False):
    drivers = [{"name": "cycle_time", "value": hours, "error_band_pct": 20.0},
               {"name": "machine_cost", "value": cost * 0.4}]
    if owned:
        drivers.append({"name": "owned_in_house", "value": 1.0})
    return {"process": process, "quantity": qty, "material": "SS316L", "unit_cost_usd": cost,
            "confidence": {"low_usd": cost * 0.8, "high_usd": cost * 1.2}, "drivers": drivers}


# RFS-21039: made on your VF-2 at $26.17 at 500; 3-axis milling at a job shop $38.55.
RECORD = {"id": "R1", "filename": "RFS-21039.step", "result_json": {
    "estimates": [_est("cnc_3axis", 500, 26.17, 0.33, owned=True), _est("dmls", 500, 330.0, 2.0)],
    "decision": {"options": {"500": {
        "in_house": {"process": "cnc_3axis", "unit_cost_usd": 26.17, "low_usd": 22.0, "high_usd": 30.0},
        "outside": {"process": "cnc_3axis", "unit_cost_usd": 38.55, "low_usd": 31.0, "high_usd": 46.0,
                    "same_process": True}}}}}}


def _actual(source_type, cost, *, hours=None, qty=500, key="k1"):
    return {"id": key, "evidence_sha256": key, "part_number": "RFS-21039", "process": "cnc_3axis",
            "quantity": qty, "actual_unit_cost_usd": cost, "actual_machine_hours": hours,
            "source_type": source_type, "stand_in": False}


def test_an_invoice_is_graded_against_the_buy_price_never_the_in_house_estimate():
    row = acc.compare(_actual("invoice", 33.05, hours=0.5), RECORD)
    assert row["kind"] == "bought"
    assert row["cost"]["estimate"] == 38.55 and row["cost"]["basis"] == "buy"
    assert row["cost"]["estimate"] != 26.17
    assert row["compared_with"] == "ScaleCAD's outside price for 3-axis milling at a job shop, at 500"
    # A supplier's invoice says nothing about your machine time.
    assert row["hours"] is None and "Hours not compared" in row["note"]
    # A quantity the record didn't price isn't compared (never drawn between two priced quantities).
    other = acc.compare(_actual("invoice", 33.05, qty=250), RECORD)
    assert other["cost"] is None and "wasn't priced at 250" in other["note"]


def test_an_invoice_with_fractional_cents_stays_outside_the_shop_adjustment():
    record = deepcopy(RECORD)
    record["result_json"]["decision"]["options"]["500"]["outside"].update(
        unit_cost_usd=0.014, low_usd=0.007, high_usd=0.021)
    row = acc.compare(_actual("invoice", 0.006), record)
    assert row["cost"]["basis"] == "buy" and row["cost"]["inside"] is False
    assert row["cost"]["error_pct"] == 133.33
    assert row["cost"]["shown"]["formula"] == "$0.014 ÷ $0.006 − 1 = +133.3%"
    assert acc.proposal([row])["processes"] == []


def test_a_job_we_ran_ourselves_is_still_graded_against_the_estimate():
    row = acc.compare(_actual("actual", 30.0, hours=0.4), RECORD)
    assert row["kind"] == "made" and row["cost"]["estimate"] == 26.17
    assert row["hours"]["estimate"] == 0.33
    assert row["compared_with"] == "ScaleCAD's estimate for 3-axis milling, at 500"


def test_the_summary_says_which_population_and_calibration_ignores_invoices():
    rows = [acc.compare(_actual("invoice", 33.05 + i, key=f"b{i}"), RECORD) for i in range(10)]
    s = acc.summarize(rows)
    assert (s["parts"], s["actuals"], s["enough"]) == (0, 0, False)
    assert s["bought"]["actuals"] == 10 and s["bought"]["parts"] == 10 and s["bought"]["enough"]
    assert s["bought"]["population"].startswith("Supplier invoices")
    assert s["population"].startswith("Your own job costs")
    prop = acc.proposal(rows)
    assert prop["parts"] == 0 and prop["processes"] == [] and not prop["enough"] and prop["bought_excluded"] == 10
    made = rows + [acc.compare(_actual("actual", 30.0 + i, hours=0.4, key=f"m{i}"), RECORD) for i in range(3)]
    assert acc.proposal(made)["parts"] == 3


def test_a_part_none_of_your_machines_makes_takes_its_cheapest_outside_estimate():
    rec = {"id": "R2", "filename": "x.step", "result_json": {"estimates": [_est("dmls", 50, 300.0, 2.0),
                                                                          _est("cnc_5axis", 50, 120.0, 1.0)]}}
    row = acc.compare({**_actual("invoice", 100.0, qty=50), "process": "cnc_5axis"}, rec)
    assert row["cost"]["estimate"] == 120.0
    assert row["compared_with"] == "ScaleCAD's outside price for 5-axis milling, at 50"


def test_source_suggestion_uses_the_header_as_written_and_clears_after_a_choice():
    for header, source in (("Invoice", "bought"), ("Operator", "made"), ("工場 Vendor", "bought")):
        table = Table(headers=["  " + header + "  "], rows=[], lines=[], kind="csv")
        suggested = Mapping.from_json(None, table).public()
        assert suggested["source"] == source
        assert suggested["source_guess"] == f"the file has a column named “{header}”"
        other = "made" if source == "bought" else "bought"
        chosen = Mapping.from_json({"columns": {}, "source": other}, table).public()
        assert chosen["source"] == other and chosen["source_guess"] is None


def test_the_import_reads_po_receipts_as_what_we_paid_a_supplier():
    headers = ["Item", "Vendor", "PO", "Receipt Date", "Qty Received", "Unit Cost"]
    assert guess_source(headers) == ("bought", "the file has a column named “Vendor”")
    assert guess_source(["Invoice Currency"]) == ("bought", "the file has a column named “Invoice Currency”")
    assert guess_source(["Operator"]) == ("made", "the file has a column named “Operator”")
    assert guess_source(["Quote"]) == ("quoted", "the file has a column named “Quote”")
    m = Mapping.from_json(None, Table(headers=headers, rows=[], lines=[], kind="csv"))
    assert (m.source, m.default_kind) == ("bought", "invoice")
    assert m.public()["source_guess"] == "the file has a column named “Vendor”"
    # The person's choice wins over the guess; a row's Kind cell wins over both.
    m2 = Mapping.from_json({"columns": {}, "source": "made"}, Table(headers=headers, rows=[], lines=[], kind="csv"))
    assert m2.default_kind == "actual"
    assert kind_of("", "invoice") == ("invoice", False)
    assert kind_of("Work order", "invoice") == ("actual", False)
    assert kind_of("PO receipt") == ("invoice", False)
    assert kind_of("Supplier quote") == ("quote", False)


def test_her_po_receipts_import_as_supplier_invoices_and_a_kind_cell_still_wins():
    """op-18: Item, Vendor, PO, Receipt Date, Qty Received, Unit Cost; no process column."""
    from src.services import actuals_service as svc

    text = ("Item,Vendor,PO,Receipt Date,Qty Received,Unit Cost,Kind\n"
            "RFS-21039,Apex Machining,PO-4411,08/14/2026,500,33.05,\n"
            "RFS-21039,Apex Machining,PO-4412,09/02/2026,250,34.10,work order\n")
    table = svc.read_table("receipts.csv", text.encode())
    m = svc.Mapping.from_json(None, table)
    # ERP receipts say "Qty Received": read as the quantity without being pointed at it.
    assert m.columns["quantity"] == table.headers.index("Qty Received")
    m.process_map[""] = "cnc_3axis"
    index = svc.PartIndex([svc.PartRef(key="h" * 64, file_name="RFS-21039.step", record_id="r1",
                                       part_numbers={"RFS-21039"})])
    rows = svc.evaluate_rows(table, m, index, [])
    assert [r.values["source_type"] for r in rows] == ["invoice", "actual"]
    assert svc.to_payload(rows[0])["source_type"] == "invoice"


def test_shop_adjustment_cannot_change_a_job_shops_price_range_or_delivery():
    from src.services.calibration_service import overlay

    for tag in ("same_process", "same_process_outside"):
        for price in (38.55, .004):
            original = deepcopy(RECORD["result_json"])
            decision = original["decision"]
            offer = decision["options"]["500"]["outside"]
            offer.pop("same_process")
            offer.update({tag: True, "unit_cost_usd": price, "low_usd": price * .6,
                          "high_usd": price * 1.4, "lead_high_days": 9})
            decision["recommendation"] = {"500": {**offer, "in_house": False}}
            before = deepcopy(original)
            out = overlay(original, {"cnc_3axis": {"cost": 1.2, "cost_parts": 10}},
                          calibration_id="C", applied_at=None)
            current = out["decision"]
            sides = current["options"]["500"]
            assert sides["in_house"]["unit_cost_usd"] > 26.17
            assert sides["outside"] == offer
            assert current["recommendation"] == decision["recommendation"]
            assert original == before
            row = acc.compare(_actual("invoice", price), {**RECORD, "result_json": out})
            assert row["cost"]["estimate"] == price
            assert row["cost"]["error_pct"] == 0
            assert row["cost"]["inside"] is True
            assert "at a job shop" in row["compared_with"]
            assert acc.proposal([row])["processes"] == []


def test_an_invoice_tracks_the_original_outside_price_when_a_regular_route_was_adjusted():
    from src.services.calibration_service import overlay

    outside = _est("sls", 500, 10.0, .2)
    outside["confidence"].update(low_usd=9.9, high_usd=10.1, point_usd=10.0, validated=True, method="measured-residual")
    outside["est_error_band_pct"] = 35
    result = deepcopy(RECORD["result_json"])
    result["estimates"].append(outside)
    result["decision"]["options"]["500"]["outside"] = {
        "process": "sls", "material": "SS316L", "unit_cost_usd": 10.0, "low_usd": 9.9, "high_usd": 10.1,
    }
    adjusted = overlay(result, {"sls": {"cost": 1.5, "cost_parts": 8}}, calibration_id="C", applied_at=None)
    before = deepcopy(adjusted)
    assert adjusted["decision"]["options"]["500"]["outside"]["unit_cost_usd"] == 15
    invoice = {**_actual("invoice", 10.0), "process": "sls"}
    compared = acc.compare(invoice, {**RECORD, "result_json": adjusted})
    assert compared["cost"]["estimate"] == 10
    assert (compared["cost"]["low"], compared["cost"]["high"]) == (9.9, 10.1)
    assert compared["cost"]["error_pct"] == 0 and compared["calibrated_record"]
    assert adjusted == before
    for change in ("lost", "ambiguous", "other grade", "other lot", "other price", "other adjustment"):
        snapshot = deepcopy(adjusted)
        row = snapshot["estimates"][-1]
        if change == "lost":
            del row["calibration"]["before"]
        elif change == "ambiguous":
            snapshot["estimates"].append(deepcopy(row))
        elif change == "other grade":
            row["material"] = "PLA"
        elif change == "other lot":
            row["quantity"] = 250
        elif change == "other price":
            row["unit_cost_usd"] = 14.99
        else:
            row["calibration"]["id"] = "different"
        assert acc.buy_price_at(snapshot, 500) is None, change


def test_an_old_adjusted_job_shop_price_has_no_recoverable_original_for_an_invoice():
    result = deepcopy(RECORD["result_json"])
    result["calibration"] = {"id": "C", "processes": ["cnc_3axis"]}
    result["estimates"][0]["calibration"] = {"id": "C", "before": {"unit_cost_usd": 26.17}}
    result["decision"]["options"]["500"]["outside"]["unit_cost_usd"] = 46.26
    for source in ("invoice", "quote"):
        row = acc.compare(_actual(source, 38.55), {**RECORD, "result_json": result})
        assert row["cost"] is None
        assert "before calibration" in row["note"]
    # Removing the application summary cannot turn the adjusted offer into an original.
    del result["calibration"]
    assert acc.buy_price_at(result, 500) is None
