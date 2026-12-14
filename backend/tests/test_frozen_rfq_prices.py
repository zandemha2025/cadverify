"""The pre-scope RFQ copy kept the blank price and dropped its machining exclusion."""
from copy import deepcopy
from types import SimpleNamespace

import pytest

from src.services import outbound, rfq_package_service as rfq


def snapshot(process, **scope):
    pick = {"process": process, "material": "Aluminum", "unit_cost_usd": 0.42}
    return {
        "decision": {"id": "housing", "filename": "housing.step", "unvalidated_confidence": False},
        "request": {"process": process, "quantity": 10000},
        "cost_decision": {
            "estimates": [
                {**pick, "quantity": 10000, **scope},
                {"process": "cnc_3axis", "material": "Aluminum", "quantity": 10000, "unit_cost_usd": 8.95},
            ],
            "decision": {
                "recommendation": {"10000": pick},
                "make_now_process": process, "tooling_process": process,
                "crossover_qty": 8500, "note": "Switch above 8,500 parts for $0.42 each.",
            },
        },
    }


def supplier_line(item):
    package = SimpleNamespace(metadata_json={"include_cost_estimate": True})
    return rfq.supplier_view(package, [item])["parts"][0]


@pytest.mark.parametrize("process", ["sand_casting", "investment_casting", "forging"])
def test_frozen_blank_neither_reaches_the_supplier_nor_switches_to_a_mill(process):
    stored = snapshot(process)
    before = deepcopy(stored)
    item = outbound.rfq_item(stored)
    line = supplier_line(item)
    assert line["estimate"] is None
    assert line["quantity"] == 10000 and item["request"]["process"] == process
    assert item["cost_decision"]["decision"] is None
    assert [e["unit_cost_usd"] for e in item["cost_decision"]["estimates"]] == [8.95]
    assert outbound.rfq_item(item) == item
    assert stored == before


def test_excluded_alternative_does_not_take_the_finished_pick_with_it():
    stored = snapshot("forging")
    cost = stored["cost_decision"]
    decision = cost["decision"]
    decision["if_redesigned"] = decision["recommendation"]
    decision["make_now_process"] = "cnc_3axis"
    decision["recommendation"] = {"10000": cost["estimates"][1]}
    item = outbound.rfq_item(stored)
    assert supplier_line(item)["estimate"]["unit_cost_usd"] == 8.95
    projected = item["cost_decision"]["decision"]
    assert projected["if_redesigned"]["10000"] is None
    assert not projected.get("tooling_process") and not projected.get("crossover_qty")
    assert not projected.get("note")
    assert outbound.rfq_item(item) == item


def test_a_finished_lot_does_not_validate_another_lot_for_the_same_process():
    stored = snapshot("forging")
    cost = stored["cost_decision"]
    finished = {**cost["decision"]["recommendation"]["10000"], "unit_cost_usd": 3.17}
    cost["estimates"].append({**finished, "quantity": 20000, "route_complete": True})
    cost["decision"]["recommendation"]["20000"] = finished
    item = outbound.rfq_item(stored)
    assert supplier_line(item)["estimate"] is None
    assert item["cost_decision"]["decision"]["recommendation"] == {"20000": finished}
    assert outbound.rfq_item(item) == item


@pytest.mark.parametrize("restriction", [
    {"finish_machining_excluded": {"once_usd": 42}},
    {"operation_scope": {"output": "near_net_blank"}},
    {"missing_operations": ["finish_machining"]},
])
def test_a_complete_flag_cannot_overrule_an_explicit_omission(restriction):
    item = outbound.rfq_item(snapshot("forging", route_complete=True, **restriction))
    assert supplier_line(item)["estimate"] is None
    assert [e["process"] for e in item["cost_decision"]["estimates"]] == ["cnc_3axis"]


@pytest.mark.parametrize("process,scope", [
    ("die_casting", {}),
    ("sand_casting", {"route_complete": True}),
    ("investment_casting", {
        "operation_scope": {
            "output": "finished_part",
            "required": ["material", "machine", "labor", "amortized_fixed", "tooling", "finish_machining"],
            "sources": {"private": 73},
        },
        "line_items": {
            "material": 0.1, "machine": 0.08, "labor": 0.03, "amortized_fixed": 0.03,
            "tooling": 0.05, "finish_machining": 0.13,
        },
    }),
    ("forging", {"line_items": {"finish_machining": 0.13}}),
])
def test_a_finished_price_survives_storage_and_reopening(process, scope):
    item = outbound.rfq_item(snapshot(process, **scope))
    reopened = outbound.rfq_item(item)
    assert supplier_line(reopened)["estimate"]["unit_cost_usd"] == 0.42
    assert "operation_scope" not in reopened["cost_decision"]["estimates"][0]
    assert reopened == item


def test_finished_label_on_an_incomplete_operation_register_does_not_restore_a_price():
    for scope in (
        {"operation_scope": {"output": "finished_part", "sources": {"private": 73}}},
        {"operation_scope": {"output": "finished_part", "required": ["material"]},
         "line_items": {"material": 0.1, "machine": 0.08, "labor": 0.03, "amortized_fixed": 0.03, "tooling": 0.05}},
    ):
        stored = snapshot("investment_casting", route_complete=True, **scope)
        assert supplier_line(outbound.rfq_item(stored))["estimate"] is None
