"""One-factor counterexamples to planning comparisons and resource feasibility."""

from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.samples import inputs_for


def exercise(inputs):
    sector = "spares" if "spares" in inputs else "tooling"
    model = Preview.model_validate({"sector": sector, "inputs": inputs})
    return evaluate(sector, model.inputs.model_dump(exclude_unset=True))


def fitting():
    data = inputs_for("tooling")
    data["tooling"]["options"][0]["fee_cents"] = 7920
    data["tooling"]["shift_min"] = 642
    return data


def test_partial_pair_and_unpermissioned_production_are_held():
    data = fitting()
    assert exercise(data)["status"] == "review"
    tool = data["tooling"]
    tool["pieces"] = {"S": {"left": 60, "right": 60}}
    assert exercise(data)["status"] == "hold"
    tool["pieces"]["M"] = {"left": 130, "right": 120}
    assert exercise(data)["status"] == "review"
    for item in tool["uses"]:
        item["intent"] = "production"
    assert exercise(data)["status"] == "hold"


def test_reuse_cannot_restore_cycles_or_count_future_service():
    data = fitting()
    tool = data["tooling"]
    tool["options"][0]["action"] = "reuse"
    tool["tool"]["events"] = [{"id": "next", "day": 11, "kind": "service", "record": "later", "cycles": 100}]
    result = exercise(data)["sector"]
    assert result["available_cycles"] == 160 and result["options"][0]["cycles_short"] == 41
    assert result["plan"] == "hold"


def test_competing_claims_cannot_fund_the_same_booking_twice():
    data = fitting()
    cash = data["portfolio"]["cash"]
    cash["candidates"] = [
        {"id": "X", "orders": ["first", "second"], "requires": {"first": "order-1", "second": "order-1"}}
    ]
    cash["annual_benefit_cents"] = {"first": 15000, "second": 15000}
    result = exercise(data)["portfolio"]
    assert result["annual_net_cents"] == 5000 and result["unassigned_orders"] == ["second"]


def test_plant_removed_or_expired_by_release_and_inventory_consistency():
    data = inputs_for("spares")
    spare = data["spares"]
    spare["plants"][0]["valid_through"] = 11
    spare["release_day"] = 12
    spare["source"]["movement_count"] = 2
    spare["movements"] *= 2
    result = exercise(data)["sector"]
    assert result["eligible_plants"] == [] and result["review_plants"] == ["X"]
    assert result["reconciled"] and result["movement_count"] == 2 and result["end_balance"] == 0
    spare["release_day"] = 11
    spare["outage_site"] = "X"
    result = exercise(data)["sector"]
    assert result["single_source"] and result["supplier_lead_days"] is None
    assert result["eligible_plants"] == [] and result["plant_holds"]["X"] == "outage"
    spare["source"]["movement_count"] = 3
    assert not exercise(data)["sector"]["reconciled"]


def test_change_in_location_or_missing_extract_cannot_reconcile():
    data = inputs_for("spares")
    spare = data["spares"]
    spare["stock"].update(location="A", missing_periods=["week-4"])
    spare["movements"][0]["location"] = "B"
    spare["movements"][1]["location"] = "A"
    result = exercise(data)["sector"]
    assert result["end_balance"] == 5 and not result["reconciled"]
    assert not result["replenishment_scenarios"]


def test_suspended_same_plant_and_unverified_queue_cannot_supply_on_demand():
    data = inputs_for("spares")
    spare = data["spares"]
    spare["plants"][0]["valid_through"] = 30
    spare["plants"].append({**spare["plants"][0], "name": "alias", "status": "suspended"})
    assert not exercise(data)["sector"]["eligible_plants"]


def test_idle_operation_cannot_take_shared_capacity():
    data = fitting()
    rows = data["portfolio"]["suppliers"]
    rows[0].update(operation="A", resource="shared", demand=0)
    rows[1].update(operation="B", resource="shared", demand=5)
    assert exercise(data)["portfolio"]["uncovered"] == {"A": 0, "B": 0}


def test_repeated_or_cyclic_bom_does_not_report_substitution_economics():
    data = fitting()
    plan = data["portfolio"]
    plan["parts"][1]["hand"] = "L"
    plan["occurrences"] = [
        {"id": "a", "child": "left", "parent": "part"},
        {"id": "b", "child": "part", "parent": "left"},
    ]
    result = exercise(data)
    assert result["status"] == "hold" and result["portfolio"]["bom_conflicts"]
    assert not result["portfolio"]["reviewable_family"]


def test_missing_or_duplicate_charges_and_committed_ledger_inputs():
    data = fitting()
    ledger = data["portfolio"]["ledger"]
    ledger.update(baseline_day=10, action_day=9, allocation={"slot": 0})
    assert exercise(data)["portfolio"]["simulated_benefit_cents"] is None
    ledger["baseline_day"] = 8
    result = exercise(data)
    assert result["portfolio"]["residual_cents"] == 2000 and result["status"] == "hold"
