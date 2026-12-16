"""One finished part, a blank, and two ineligible routes on the same order."""
from copy import deepcopy
from csv import DictReader
from datetime import datetime, timezone
from io import StringIO
from types import SimpleNamespace

import pytest


def row(process, amount, **flags):
    return {"quantity": 10000, "process": process, "material": "Aluminum",
            "unit_cost_usd": amount, "line_items": {"machine": amount}, "dfm_ready": True, **flags}


def pick(e):
    return {k: e[k] for k in ("process", "material", "unit_cost_usd")}


def report():
    mill = row("cnc_3axis", 27.84)
    blank = row("forging", 19.03, finish_machining_excluded={"per_part_usd": 15.25})
    spec = row("wire_edm", 6.32, spec_excluded=True, spec_exclusion_reason="Finish is out of range")
    service = row("fdm", 4.57, environment_excluded=True, environment_exclusion_reason="Outside temperature range")
    return {
        "quantities": [10000], "estimates": [mill, blank, spec, service],
        "decision": {
            "make_now_process": "cnc_3axis", "make_now_material": "Aluminum",
            "tooling_process": "forging", "crossover_qty": 5000, "tooling_dfm_ready": True,
            "note": "Forging beats milling above 5000 units",
            "recommendation": {"10000": pick(mill)},
            "if_redesigned": {"10000": pick(blank)},
        },
    }


def record(r):
    return SimpleNamespace(result_json=r, filename="housing.step", file_type="step", ulid="housing",
                           created_at=datetime(2026, 1, 1, tzinfo=timezone.utc), engine_version="test",
                           mesh_hash="a" * 64, share_short_id=None, is_public=False, label="Housing", quantities=[10000], crossover_qty=5000,
                           make_now_process="cnc_3axis")


def check_headline(decision):
    assert decision["recommendation"]["10000"]["unit_cost_usd"] == 27.84
    assert not decision.get("tooling_process")
    assert decision.get("crossover_qty") is None
    assert decision.get("note") is None
    assert decision["if_redesigned"].get("10000") is None


def test_supplier_sees_a_finished_estimate_and_reasons_without_ineligible_prices():
    from src.services.outbound import cost_record

    source = report()
    before = deepcopy(source)
    copy = cost_record(source)
    check_headline(copy["decision"])
    rows = {e["process"]: e for e in copy["estimates"]}
    assert rows["cnc_3axis"]["unit_cost_usd"] == 27.84
    assert "forging" not in rows
    assert rows["wire_edm"]["spec_exclusion_reason"] == "Finish is out of range"
    assert rows["fdm"]["environment_exclusion_reason"] == "Outside temperature range"
    for proc in ("fdm", "wire_edm"):
        assert not ({"unit_cost_usd", "fixed_cost_usd", "confidence", "line_items", "drivers"} & rows[proc].keys())
    assert source == before


def test_price_columns_withhold_the_total_and_inputs_but_keep_the_audit_rows():
    from src.services.cost_decision_service import build_cost_inputs_csv, build_estimates_csv
    from src.services.outbound import cost_record

    source = report()
    rows = list(DictReader(StringIO(build_estimates_csv(source))))
    assert len(rows) == 4 and rows[0]["unit_cost_usd"] == "27.84"
    assert all(not r["unit_cost_usd"] and not r["line_items"] for r in rows[1:])
    assert [r["excluded_from_price"] for r in rows] == ["", "finish_machining", "specification", "environment"]
    public = list(DictReader(StringIO(build_estimates_csv(cost_record(source), outbound=True))))
    assert [r["process"] for r in public] == ["cnc_3axis"]
    assert "excluded_from_price" not in public[0]
    inputs = list(DictReader(StringIO(build_cost_inputs_csv(record(source)))))
    assert {r["process"] for r in inputs} == {"cnc_3axis"}


def test_report_pdf_and_revision_comparison_do_not_restate_stale_quotes():
    from src.services.cost_decision_service import build_comparison
    from src.services.cost_pdf_service import build_cost_pdf_context, render_cost_html

    source = report()
    d = record(source)
    before = deepcopy(source)
    r = build_cost_pdf_context(d)["result"]
    check_headline(r["decision"])
    assert [e["process"] for e in r["estimates"]] == ["cnc_3axis"]
    html = render_cost_html(d)
    assert "27.84" in html and "19.03" not in html
    assert "make-as-is stays cheapest" not in html and "finished-part total is unavailable" in html
    comparison = build_comparison(d, d)
    assert comparison["a"]["crossover_qty"] is None and comparison["b"]["tooling_process"] is None
    assert "19.03" not in str(comparison)
    assert source == before


@pytest.mark.parametrize("flag", ["spec_excluded", "environment_excluded", "finish_machining_excluded"])
def test_an_exclusion_at_one_order_cannot_be_cured_by_another_order(flag):
    from src.costing.price_scope import priced_result

    source = report()
    source["estimates"] = [source["estimates"][0], row("forging", 19.03, **{flag: True}),
                           row("forging", 45.56, quantity=100)]
    safe = priced_result(source)
    check_headline(safe["decision"])
    assert [e["quantity"] for e in safe["estimates"]] == [10000, 100]
    assert priced_result(safe) == safe


def test_finished_options_survive_when_an_unrelated_route_is_excluded():
    from src.costing.price_scope import priced_result

    source = report()
    del source["estimates"][1]["finish_machining_excluded"]
    result = priced_result(source)
    assert result["decision"] == source["decision"]
    assert result["estimates"] == source["estimates"][:2]
    assert priced_result(result) == result


def test_a_blocked_top_pick_gets_a_new_supplier_choice_but_no_invented_owner_choice():
    from src.costing.price_scope import display_decision
    from src.services.outbound import cost_record

    source = report()
    source["decision"]["recommendation"]["10000"] = pick(source["estimates"][1])
    source["decision"]["make_now_process"] = "forging"
    assert display_decision(source) is None
    copy = cost_record(source)
    assert copy["decision"]["make_now_process"] == "cnc_3axis"
    check_headline(copy["decision"])
    assert cost_record(copy) == copy
    source["estimates"].pop(0)
    assert cost_record(source)["decision"] is None


def test_old_listing_retains_a_supported_recommendation_without_a_stale_crossover():
    from src.services.cost_decision_service import _denormalize, _list_item

    source = report()
    d = record(source)
    assert _denormalize(source) == ("cnc_3axis", None, [10000])
    assert _list_item(d)["crossover_qty"] is None
    assert _list_item(d)["make_now_process"] == "cnc_3axis"
    del source["estimates"][1]["finish_machining_excluded"]
    assert _list_item(d)["crossover_qty"] == 5000


def test_order_size_is_resolved_before_price_eligibility():
    from src.services.cost_decision_service import _disposition_estimate

    source = report()
    source["estimates"].append(row("forging", 44, quantity=20000))
    assert _disposition_estimate(source, None, "forging") is None
    assert _disposition_estimate(source, 10000, "forging") is None
    assert _disposition_estimate(source, 20000, "forging")["unit_cost_usd"] == 44
    source["estimates"] = [source["estimates"][1], source["estimates"][-1]]
    assert _disposition_estimate(source, None, "forging") is None


def test_new_decision_excludes_an_unfinished_blank_before_ranking_processes():
    from src.costing.decision import make_vs_buy

    rows = {}
    for process, fixed, variable in (("cnc_3axis", 0, 20), ("forging", 150, 3)):
        for q in (1, 1000):
            rows[process, q] = SimpleNamespace(
                process=process, material="Aluminum", unit_cost_usd=fixed / q + variable,
                fixed_cost_usd=fixed, variable_cost_usd=variable, dfm_ready=True,
                dfm_verdict="pass", dfm_blockers=[], finish_excluded=None,
            )
    finished = make_vs_buy(rows, [1, 1000], {})
    assert finished is not None and finished.crossover_qty is not None
    assert finished.if_redesigned[1000]["process"] == "forging"
    rows["forging", 1000].finish_excluded = {"per_part_usd": 23, "once_usd": 180}
    blank = make_vs_buy(rows, [1, 1000], {})
    assert blank is not None and blank.crossover_qty is None and blank.tooling_process is None
    assert blank.if_redesigned[1000] is None
    assert blank.recommendation[1000]["process"] == "cnc_3axis"


@pytest.mark.parametrize("location", ["recommendation", "in_house", "outside"])
def test_explicit_exclusions_survive_denormalization_when_price_rows_lost_the_flag(location):
    from src.costing.price_scope import priced_result
    from src.services.cost_decision_service import build_estimates_csv
    from src.services.outbound import cost_record

    source = report()
    decision = source["decision"]
    mill = decision["recommendation"]["10000"]
    denied = {**mill, "spec_excluded": True}
    if location == "recommendation":
        decision["recommendation"]["10000"] = denied
    else:
        decision["options"] = {"10000": {location: denied, "pick": location}}
    original = deepcopy(source)
    safe = priced_result(source)
    assert safe["decision"] is None
    assert not safe["estimates"]
    assert cost_record(source)["decision"] is None
    assert "27.84" not in build_estimates_csv(source)
    assert source == original


def test_an_explicitly_different_shop_or_grade_keeps_its_own_price():
    from src.costing.price_scope import priced_result, saved_detail

    source = report()
    decision = source["decision"]
    mill = decision["recommendation"]["10000"]
    mill["in_house"] = True
    outside = {**pick(mill), "same_process": True, "environment_excluded": True}
    decision["options"] = {"10000": {"in_house": pick(mill), "outside": outside, "pick": "in_house"}}
    safe = priced_result(source)
    assert safe["decision"]["options"]["10000"] is None
    assert safe["decision"]["recommendation"]["10000"] == mill
    assert safe["estimates"] == source["estimates"][:1]
    source["estimates"].append(row("cnc_3axis", 15, material="Steel", spec_excluded=True))
    assert priced_result(source)["decision"]["recommendation"]["10000"] == mill
    reopened = saved_detail(source)
    assert reopened["decision"]["recommendation"]["10000"] == mill
    assert reopened["decision"]["options"]["10000"] is None
    assert reopened["estimates"][0] == source["estimates"][0]


def test_replayed_blank_markers_are_enough_even_without_the_legacy_flag():
    from src.costing.price_scope import priced_result

    source = report()
    blank = source["estimates"][1]
    del blank["finish_machining_excluded"]
    blank.update(route_complete=True, operation_scope={"required": ["machine"], "output": "near_net_blank"})
    safe = priced_result(source)
    check_headline(safe["decision"])
    assert not any(e["process"] == "forging" for e in safe["estimates"])


@pytest.mark.parametrize("blocked", ["owned", "shop", "recommendation"])
def test_priced_outside_twin_is_a_separate_offer_from_the_owned_machine(blocked):
    from src.costing.price_scope import eligible_pick, priced_result
    from src.services.cost_decision_service import build_comparison, build_cost_inputs_csv, build_estimates_csv
    from src.services.outbound import cost_record

    mill = row("cnc_3axis", 27.84, drivers=[{"name": "owned_in_house", "value": 0.65}])
    inside = {**pick(mill), "machine": "Mill", "spec_excluded": blocked == "owned"}
    outside = {**pick(mill), "unit_cost_usd": 19.73, "same_process": True, "spec_excluded": blocked == "shop"}
    chosen = {**pick(outside), "same_process_outside": True, "in_house": False,
              "spec_excluded": blocked == "recommendation"}
    source = {
        "quantities": [10000], "estimates": [mill],
        "decision": {
            "make_now_process": "cnc_3axis", "make_now_material": "Aluminum",
            "recommendation": {"10000": chosen},
            "options": {"10000": {"in_house": inside, "outside": outside, "pick": "outside"}},
        },
    }
    original = deepcopy(source)
    safe = priced_result(source)
    prices = build_comparison(record(source), record(source))["unit_costs_by_process"]["a"]
    assert ("27.84" in build_cost_inputs_csv(record(source))) == (blocked != "owned")
    assert ("27.84" in build_estimates_csv(source)) == (blocked != "owned")
    if blocked == "owned":
        assert safe["decision"]["recommendation"]["10000"]["unit_cost_usd"] == 19.73
        assert safe["decision"]["options"]["10000"] is None
        assert not prices
    else:
        assert safe["decision"] is None
        assert prices == {"cnc_3axis": {"10000": 27.84}}
    assert not cost_record(source)["estimates"]
    assert source == original

    assert eligible_pick(source, outside, 10000) == (blocked == "owned")
    assert eligible_pick(source, inside, 10000) == (blocked != "owned")
    assert eligible_pick(source, chosen, 10000) == (blocked == "owned")
    assert eligible_pick(source, pick(mill), 100)  # No order-wide veto from 10,000.


def test_the_parts_list_and_batch_use_the_selected_job_shop_rate_not_machine_inputs():
    from src.services.batch_service import cost_batch_fields
    from src.services.catalog_service import make_now_estimate

    mill = row("cnc_3axis", 27.84, confidence={"validated": True},
               drivers=[{"name": "owned_in_house", "value": 0.65}])
    outside = {**pick(mill), "unit_cost_usd": 19.73, "same_process": True}
    chosen = {**pick(outside), "same_process_outside": True, "in_house": False, "dfm_ready": True}
    source = {
        "quantities": [10000], "estimates": [mill],
        "decision": {
            "make_now_process": "cnc_3axis", "make_now_material": "Aluminum",
            "recommendation": {"10000": chosen},
            "options": {"10000": {"in_house": pick(mill), "outside": outside, "pick": "outside"}},
        },
    }
    original = deepcopy(source)
    for opening in (True, False):
        selected = make_now_estimate(source, at_opening_qty=opening)
        assert selected["unit_cost_usd"] == 19.73 and selected["quantity"] == 10000
        assert not {"confidence", "drivers", "line_items"} & selected.keys()
    fields, validated = cost_batch_fields(source)
    assert fields["unit_cost_usd"] == 19.73 and validated is False
    assert original == source


def test_a_missing_grade_cannot_take_another_material_price():
    from src.services.catalog_service import make_now_estimate

    source = report()
    source["estimates"][0]["material"] = "Steel"
    assert make_now_estimate(source, at_opening_qty=True) is None
    assert make_now_estimate(source) is None


@pytest.mark.parametrize("copy", ["recommendation", "in_house", "outside", "route"])
@pytest.mark.asyncio
async def test_reopening_saved_prices_checks_all_copies_without_rewriting_the_archive(monkeypatch, copy):
    from inspect import unwrap
    from unittest.mock import AsyncMock

    from src.api import cost_decisions as api
    from src.services import rate_card_basis

    source = report()
    source["quantities"] = [20, 10000]
    small = row("cnc_3axis", 43.75, quantity=20)
    source["estimates"].append(small)
    selected = source["decision"]["recommendation"]
    selected["20"] = pick(small)
    if copy == "recommendation":
        selected["10000"]["spec_excluded"] = True
    elif copy == "route":
        source["estimates"][0]["missing_operations"] = ["setup"]
    else:
        denied = {**selected["10000"], "environment_excluded": True}
        source["decision"]["options"] = {"10000": {copy: denied, "pick": copy}}
    before = deepcopy(source)
    saved = record(source)
    saved.org_id = "workshop"
    saved.quantities = source["quantities"]
    monkeypatch.setattr(api.svc, "get_owned", AsyncMock(return_value=saved))
    monkeypatch.setattr(rate_card_basis, "basis_for", AsyncMock(return_value={saved.ulid: {}}))
    monkeypatch.setattr(api, "_signoff_fields", AsyncMock(return_value={}))
    reply = await unwrap(api.get_cost_decision)(
        saved.ulid, None, None, user=SimpleNamespace(user_id=1), session=object(),
    )
    assert source == before
    detail = reply["result"]
    # Keep the excluded row visible with its reason. Its amount is not an offer.
    at_lot = detail["estimates"][0]
    if copy == "route":
        assert at_lot["route_complete"] is False and at_lot["missing_operations"] == ["setup"]
    else:
        assert at_lot["spec_excluded" if copy == "recommendation" else "environment_excluded"]
    assert detail["decision"]["recommendation"]["10000"] is None
    assert detail["decision"]["recommendation"]["20"] == pick(small)
    assert detail["estimates"][-1] == small
    assert detail["decision"]["crossover_qty"] is None and reply["crossover_qty"] is None


@pytest.mark.parametrize(("first", "second", "difference", "percent"), [
    (.004, .003, -.001, -25),
    (.003, .004, .001, 33.3),
    (4.51, 21.11, 16.60, 368.1),
    (100, 100.0001, .0001, .0001),
    (100, 99.9999, -.0001, -.0001),
    (.0149, .0149, 0, 0),
])
def test_comparison_keeps_the_signed_change_per_part(first, second, difference, percent):
    from src.services.cost_decision_service import build_comparison

    a, b = report(), report()
    for source, price in ((a, first), (b, second)):
        source["decision"]["recommendation"]["10000"]["unit_cost_usd"] = price
        source["estimates"][0]["unit_cost_usd"] = price
    before = deepcopy([a, b])
    result = build_comparison(record(a), record(b))
    change, = result["unit_cost_by_qty"]
    assert change["delta_usd"] == difference
    assert change["delta_pct"] == pytest.approx(percent)
    assert [a, b] == before


@pytest.mark.parametrize("price", [None, 0, -1, True, "0.01", float("nan"), float("inf")])
def test_comparison_withholds_an_unusable_price_on_both_surfaces(price):
    from src.services.cost_decision_service import build_comparison

    b = report()
    b["decision"]["recommendation"]["10000"]["unit_cost_usd"] = price
    b["estimates"][0]["unit_cost_usd"] = price
    result = build_comparison(record(report()), record(b))
    change, = result["unit_cost_by_qty"]
    assert change["b"]["unit_cost_usd"] is None
    assert result["unit_costs_by_process"]["b"]["cnc_3axis"]["10000"] is None
    assert change["delta_usd"] is change["delta_pct"] is None


def test_comparison_label_uses_the_method_and_grade_at_this_quantity():
    from src.services.cost_decision_service import build_comparison

    a, b = report(), report()
    pick = b["decision"]["recommendation"]["10000"]
    pick.update(process="binder_jetting", material="SS316L", unit_cost_usd=7.1636, same_process_outside=True)
    b["estimates"].append(row("binder_jetting", 8.121, material="SS316L", in_house=True))
    result = build_comparison(record(a), record(b))
    change, = result["unit_cost_by_qty"]
    assert change["b"] == {
        "process": "binder_jetting", "material": "SS316L", "unit_cost_usd": 7.1636, "same_process_outside": True,
    }
    assert result["unit_costs_by_process"]["b"]["binder_jetting"]["10000"] == 8.121
    assert result["b"]["make_now_process"] == "cnc_3axis"


@pytest.mark.parametrize(("unit", "machine", "after"), [
    (28.8837, 10.0123, 11.2138),
    (.004, .001, .0012),
])
def test_supplier_copy_replays_the_original_price_without_the_shop_adjustment(unit, machine, after):
    from src.services.outbound import cost_record

    material = round(unit - machine, 4)
    adjusted = round(unit + after - machine + .03, 4)
    e = row("sla", adjusted, variable_cost_usd=round(unit + after - machine, 4),
            calibration={"id": "workshop", "before": {"unit_cost_usd": unit, "machine_cost_usd": machine}},
            drivers=[{"name": "machine_cost", "unit": "$", "value": after}],
            line_items={"machine": after, "material": material, "your_actuals": .03})
    record = {"estimates": [e], "decision": {"recommendation": {"10000": pick(e)}}}
    original = deepcopy(record)
    result = cost_record(record)
    saved, = result["estimates"]
    assert saved["unit_cost_usd"] == result["decision"]["recommendation"]["10000"]["unit_cost_usd"] == unit
    assert saved["variable_cost_usd"] == unit
    assert saved["line_items"] == {"machine": machine, "material": material}
    assert "workshop" not in str(result) and "calibration" not in saved
    assert record == original
