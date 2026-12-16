"""One-factor changes and exclusion ledgers for planner and controller workflows."""

from copy import deepcopy

import pytest
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.portfolio import needs_recalculation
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


@pytest.mark.parametrize(
    "changes",
    [
        {"setup_min": 20},
        {"units": 2, "batch_size": 1, "minutes_per_unit": 30, "transfer_min": 10},
        {"material_ready": 20},
        {"external": True, "lead_min": 20},
    ],
)
def test_alternate_qualification_covers_the_scheduled_completion_including_delays(changes):
    data = trial()
    plan = data["portfolio"]
    plan["trial"] = {"job_id": "order-1", "route": "alternate"}
    job = plan["jobs"][0]
    job.update(minutes=60, due=120, **changes)
    route = job["alternates"][0]
    route["valid_until"] = 70
    result = exercise(data)["portfolio"]
    reason = "qualification expires before completion"
    assert result["first_conflict"] == {"id": "order-1", "reason": reason, "alternative_minute": 80}
    assert result["unbooked"] == [result["first_conflict"]]
    assert result["comparison"]["routes"][1]["reason"] == reason
    assert result["assignments"][0]["id"] == "order-2"

    route["valid_until"] = 80
    eligible = exercise(data)["portfolio"]
    assert eligible["comparison"]["routes"][1]["available"] == 80
    assert eligible["sequence"] == ["order-1", "order-2"]


def test_alternate_expiry_explains_a_shift_delay_but_never_invents_a_feasible_slot():
    data = trial()
    plan = data["portfolio"]
    plan["trial"] = {
        "job_id": "order-1",
        "route": "alternate",
        "outage": {"resource": "operator", "start": 0, "end": 20},
    }
    job = plan["jobs"][0]
    job.update(minutes=60, due=120)
    route = job["alternates"][0]
    route["valid_until"] = 70
    result = exercise(data)["portfolio"]
    assert result["first_conflict"]["alternative_minute"] == 80
    assert result["comparison"]["routes"][1]["reason"] == "qualification expires before completion"

    route["valid_until"] = 30
    job["due"] = 75
    late = exercise(data)["portfolio"]
    assert late["comparison"]["routes"][1]["reason"] == late["first_conflict"]["reason"] == "operator"
    job["skills"] = {"operator": "milling"}
    blocked = exercise(data)["portfolio"]
    assert blocked["first_conflict"]["alternative_minute"] is None
    assert blocked["comparison"]["routes"][1]["reason"] == "operator lacks milling"


def test_equal_priority_jobs_still_use_the_earlier_qualification_deadline():
    data = trial()
    plan = data["portfolio"]
    plan["trial"] = {"job_id": "order-2", "route": "alternate"}
    first, second = plan["jobs"]
    first.update(priority=1, due=400)
    second["alternates"][0]["valid_until"] = 180
    result = exercise(data)["portfolio"]
    assert result["sequence"] == ["order-2", "order-1"]
    assert [entry["available"] for entry in result["assignments"]] == [180, 360]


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


def test_reused_spend_reference_withholds_money_without_losing_demand_or_capacity():
    data = inputs_for("tooling")
    rows = data["portfolio"]["suppliers"]
    rows.append({**rows[0], "id": "One alias", "demand": 0, "reference": "DEMO-One line 2"})
    separate = exercise(data)
    prior = separate["portfolio"]
    assert prior["finance"]["addressable_cents"] == 16000

    rows[-1]["reference"] = rows[0]["reference"]
    result = exercise(data)
    current = result["portfolio"]
    assert current["finance"]["addressable_cents"] is None
    assert current["finance"]["currency"] == "USD"
    assert current["finance"]["opportunity_cents"] == 30000
    assert current["spend_conflicts"] == ["DEMO-One"]
    assert result["status"] == "hold"
    blocker = next(row for row in result["blockers"] if row["code"] == "spend_reference")
    assert blocker["owner"] == "Finance" and "line" in blocker["action"]
    metric = next(row for row in result["metrics"] if row["label"] == "Parent concentration")
    assert metric["value"] is None and "reference" in metric["reason"]
    assert "currency" not in metric["denominator"]
    reasons = {row["id"]: row["reason"] for row in current["finance"]["suppliers"]}
    assert reasons["Two"] is None
    for key in ["One", "One alias"]:
        assert "reference" in reasons[key] and "line" in reasons[key]
    assert current["parent_hhi"] is None
    for dimension, group in current["exposure"].items():
        assert group["spend"] == {"denominator": None, "unknown_rows": 3, "shares": {}, "top": None, "hhi": None}
        for measure in ["demand", "capacity"]:
            assert group[measure] == prior["exposure"][dimension][measure]
    assert current["allocation"] == {"One": 6, "Two": 4}
    assert needs_recalculation(data, separate)
    assert not needs_recalculation(data, result)


def test_supplier_replay_uses_one_line_and_missing_spend_preserves_known_amounts():
    data = inputs_for("tooling")
    rows = data["portfolio"]["suppliers"]
    rows.append(rows[0].copy())
    replayed = exercise(data)["portfolio"]
    assert replayed["finance"]["addressable_cents"] == 10000
    assert len(replayed["finance"]["suppliers"]) == 2
    assert replayed["exposure"]["site"]["spend"]["shares"] == {"X": 0.6, "Y": 0.4}
    rows[1]["spend"] = None
    incomplete = exercise(data)["portfolio"]
    assert incomplete["finance"]["addressable_cents"] is None
    assert incomplete["exposure"]["site"]["spend"]["denominator"] == 6000
    assert incomplete["exposure"]["site"]["spend"]["unknown_amounts"] == 1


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
