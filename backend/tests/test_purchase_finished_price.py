"""A purchase must compare against a finished price at the same lot."""
from copy import deepcopy
from types import SimpleNamespace

import pytest

from src.costing.quantity_model import new
from src.services import accuracy_service as accuracy
from src.services import rfq_package_service as rfq


def estimate(process, amount, **fields):
    return {"process": process, "material": "Aluminum", "quantity": 10, "unit_cost_usd": amount,
            "dfm_ready": True, **fields}


def pick(row, **fields):
    return {key: row[key] for key in ("process", "material", "unit_cost_usd")} | fields


def actual(result, process, source="invoice"):
    return accuracy.compare({"source_type": source, "quantity": 10, "process": process,
                             "actual_unit_cost_usd": 20.0}, {"result_json": result})


def supplier_price(result, include=True):
    package = SimpleNamespace(metadata_json={"include_cost_estimate": include})
    item = {"cost_decision": result, "request": {"quantity": 10}}
    return rfq.supplier_view(package, [item])["parts"][0].get("estimate")


@pytest.mark.parametrize("restriction", [
    {"finish_machining_excluded": {"per_part_usd": 7.25}},
    {"spec_excluded": True},
    {"environment_excluded": True},
    {"route_complete": False},
    {"missing_operations": ["tooling"]},
    {"operation_scope": {"required": ["tooling"]}, "line_items": {"machine": 8.25}},
])
def test_excluded_pick_is_unavailable_at_the_asked_and_default_lot(restriction):
    rejected = estimate("forging", 8.25, **restriction)
    later = estimate("forging", 7.42, quantity=100)
    result = {"quantities": [10, 100], "estimates": [rejected, later],
              "decision": {"recommendation": {"10": pick(rejected), "100": pick(later)}}}
    original = deepcopy(result)
    assert rfq.price_at(result, 10) is None
    assert rfq.price_at(result, None, fallback=True) is None
    assert supplier_price(result) is None
    assert accuracy.buy_price_at(result, 10) is None
    assert actual(result, "forging")["cost"] is None
    assert rfq.price_at(result, 100)["unit_cost_usd"] == 7.42
    assert accuracy.buy_price_at(result, 100)["cost"] == 7.42
    assert result == original


def test_invoice_fallback_compares_only_a_finished_outside_route():
    mill = estimate("cnc_3axis", 27.84)
    result = {"estimates": [mill, estimate("forging", 19.03, finish_machining_excluded=True),
                            estimate("wire_edm", 6.32, spec_excluded=True),
                            estimate("fdm", 4.57, environment_excluded=True)],
              "decision": {"recommendation": {"10": pick(mill)}}}
    assert accuracy.buy_price_at(result, 10)["cost"] == 27.84
    assert actual(result, "cnc_3axis")["cost"]["estimate"] == 27.84
    assert actual(result, "fdm")["cost"] is None
    assert supplier_price(result)["unit_cost_usd"] == 27.84
    assert supplier_price(result, include=False) is None


def test_restriction_on_only_one_copy_blocks_the_same_outside_price():
    row = estimate("cnc_5axis", 8.25)
    result = {"estimates": [row], "decision": {"recommendation": {"10": pick(row, spec_excluded=True)}}}
    assert accuracy.buy_price_at(result, 10) is None
    result["decision"] = {"options": {"10": {"outside": pick(row)}}}
    assert accuracy.buy_price_at(result, 10)["cost"] == 8.25
    row["environment_excluded"] = True
    assert accuracy.buy_price_at(result, 10) is None


def twins():
    mill = estimate("cnc_3axis", 27.84, drivers=[{"name": "owned_in_house", "value": 1}])
    outside = pick(mill, unit_cost_usd=19.73, same_process=True)
    pair = {"in_house": pick(mill, machine="Mill"), "outside": outside, "pick": "outside"}
    chosen = pick(outside, same_process_outside=True, in_house=False)
    return {"estimates": [mill, estimate("cnc_5axis", 55.0)],
            "decision": {"options": {"10": pair}, "recommendation": {"10": chosen}}}


@pytest.mark.parametrize("blocked", ["estimate", "inside", "both"])
def test_healthy_job_shop_price_survives_a_held_owned_machine(blocked):
    result = twins()
    if blocked in ("estimate", "both"):
        result["estimates"][0]["environment_excluded"] = True
    if blocked in ("inside", "both"):
        result["decision"]["options"]["10"]["in_house"]["spec_excluded"] = True
    assert rfq.price_at(result, 10)["unit_cost_usd"] == 19.73
    invoice = actual(result, "cnc_3axis")
    assert invoice["cost"]["estimate"] == 19.73 and "job shop" in invoice["compared_with"]
    assert actual(result, "cnc_3axis", "actual")["cost"] is None


@pytest.mark.parametrize("blocked", ["recommendation", "option"])
def test_held_job_shop_cannot_fall_back_to_owned_price_or_another_process(blocked):
    result = twins()
    decision = result["decision"]
    row = decision["recommendation"]["10"] if blocked == "recommendation" else decision["options"]["10"]["outside"]
    row["spec_excluded"] = True
    assert accuracy.buy_price_at(result, 10) is None
    assert actual(result, "cnc_3axis")["cost"] is None
    assert rfq.price_at(result, 10) is None
    assert actual(result, "cnc_3axis", "actual")["cost"]["estimate"] == 27.84


@pytest.mark.parametrize("amount", [0, -1, True, float("inf"), float("nan")])
def test_invalid_amount_is_not_a_price(amount):
    result = twins()
    result["decision"]["options"]["10"]["outside"]["unit_cost_usd"] = amount
    result["decision"]["recommendation"]["10"]["unit_cost_usd"] = amount
    assert rfq.price_at(result, 10) is None
    assert supplier_price(result) is None
    assert accuracy.buy_price_at(result, 10) is None
    assert accuracy.buy_price_at({"estimates": [estimate("cnc_3axis", amount)]}, 10) is None


def test_made_cost_model_cannot_replace_a_held_lot_or_use_an_excluded_source():
    mill = estimate("cnc_3axis", 12.0, quantity=100, qty_model={**new(), "per_part_usd": 12.0})
    result = {"estimates": [mill]}
    assert actual(result, "cnc_3axis", "actual")["cost"]["basis"] == "model"
    result["decision"] = {"recommendation": {"10": pick(mill, spec_excluded=True)}}
    assert actual(result, "cnc_3axis", "actual")["cost"] is None
    del result["decision"]
    result["estimates"].append(estimate("cnc_3axis", 10.0, environment_excluded=True))
    assert actual(result, "cnc_3axis", "actual")["cost"] is None
    result["estimates"] = [mill]
    mill["environment_excluded"] = True
    assert actual(result, "cnc_3axis", "actual")["cost"] is None
