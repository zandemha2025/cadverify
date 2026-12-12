"""One-factor changes and exclusion ledgers for planner and controller workflows."""

from copy import deepcopy

import pytest
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.samples import inputs_for


def exercise(data):
    sector = "tooling" if "tooling" in data else "spares"
    inputs = Preview.model_validate({"sector": sector, "inputs": data}).inputs.model_dump(exclude_unset=True)
    return evaluate(sector, inputs)


def trial():
    data = inputs_for("spares")
    plan = data["portfolio"]
    plan["trial"] = {
        "job_id": "order-2",
        "outage": {"resource": "workstation", "start": 330, "end": 480},
    }
    return data


def test_shared_window_cannot_take_both_jobs_and_alternate_does_not_consume_original_slot():
    data = trial()
    before = deepcopy(data)
    result = exercise(data)["portfolio"]
    assert result["sequence"] == ["order-1"]
    rows = {r["id"]: r for r in result["comparison"]["routes"]}
    assert rows["alternate"]["available"] == 450
    assert rows["alternate"]["count"] == 2 and rows["expired"]["available"] is None
    assert data == before
    data["portfolio"]["trial"]["route"] = "alternate"
    result = exercise(data)["portfolio"]
    assert result["sequence"] == ["order-1", "order-2"]
    assert "alternate station" in result["assignments"][1]["resources"]
    assert result["comparison"]["changed"] == []
    data["portfolio"]["trial"]["route"] = "expired"
    assert not exercise(data)["portfolio"]["comparison"]["routes"][-1]["available"]
    assert exercise(data)["portfolio"]["sequence"] == ["order-1"]


def test_delayed_material_missing_worker_and_unknown_route():
    data = trial()
    plan = data["portfolio"]
    plan["trial"].update(route="alternate", ready=310)
    assert exercise(data)["portfolio"]["sequence"] == ["order-1"]
    plan["trial"]["ready"] = 200
    assert exercise(data)["portfolio"]["sequence"] == ["order-1", "order-2"]
    plan["jobs"][1]["material_ready"] = 350
    assert exercise(data)["portfolio"]["sequence"] == ["order-1"]
    plan["trial"]["outage"]["resource"] = "operator"
    assert not any(row["available"] for row in exercise(data)["portfolio"]["comparison"]["routes"])
    plan["trial"]["route"] = "unlisted"
    with pytest.raises(ValueError, match="alternate"):
        exercise(data)


def test_shift_move_explains_displacement_without_comparing_unrelated_plans():
    data = trial()
    plan = data["portfolio"]
    plan["trial"] = {"job_id": "order-1", "ready": 150}
    result = exercise(data)["portfolio"]
    assert result["comparison"]["changed"] == [
        {"id": "order-1", "was": 270, "now": 330},
        {"id": "order-2", "was": 450, "now": None},
    ]
    assert result["booked_count"] == 1


def test_spend_cannot_mix_currencies_or_count_two_assignments():
    data = inputs_for("tooling")
    portfolio = data["portfolio"]
    original = exercise(data)["portfolio"]
    assert original["finance"]["addressable_cents"] == 10000
    assert original["finance"]["opportunity_cents"] == 30000
    assert sum(r["amount_cents"] for r in original["finance"]["orders"] if not r["reason"]) == 30000
    assert original["finance"]["orders"][-1]["reason"]
    portfolio["suppliers"][1]["currency"] = "EUR"
    report = exercise(data)
    assert report["status"] == "hold"
    mixed = report["portfolio"]
    assert mixed["finance"]["addressable_cents"] is None
    assert len([r for r in mixed["finance"]["suppliers"] if r["reason"]]) == 2
    assert mixed["exposure"]["site"]["spend"]["hhi"] is None
    assert mixed["exposure"]["site"]["spend"]["denominator"] is None
    assert mixed["exposure"]["site"]["demand"]["hhi"] == 0.5
    portfolio["ledger"]["charges"] = [{"id": "charge", "amount": 1000, "currency": "EUR"}]
    result = exercise(data)["portfolio"]
    assert result["simulated_benefit_cents"] is None
    assert "currency" in result["ledger_hold"]


def test_scope_specific_inventory_exposure_and_documented_origin():
    data = preview_body("spares-replay")["inputs"]
    result = exercise(data)["sector"]
    assert result["finance"]["inventory_exposure_cents"] == 1000
    assert result["finance"]["documented_local_cents"] == 3000
    assert result["finance"]["excluded_origin_cents"] == 7000
    content = data["spares"]["content"]["rows"]
    content[0].pop("reference")
    assert exercise(data)["sector"]["finance"]["documented_local_cents"] == 0
    data["spares"]["scope"]["duty"] = "unknown"
    assert not exercise(data)["sector"].get("finance")


def test_missing_supplier_proof_and_unplaced_order_are_explained():
    data = trial()
    data["portfolio"]["suppliers"][0]["spend"] = None
    report = exercise(data)["portfolio"]["finance"]
    assert report["addressable_cents"] is None
    assert report["opportunity_cents"] == 18000
    assert any("scheduled" in row["reason"] for row in report["orders"] if row["id"] == "order-2")
