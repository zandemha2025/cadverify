"""The shift calendar needs operating evidence, even when a time window would fit."""

import pytest
from src.planning.contracts import ToolPlan
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.tooling import needs_tooling_review


def sample():
    return preview_body("tooling-ramp")["inputs"]


def run(inputs):
    checked = ToolPlan.model_validate(inputs).model_dump(exclude_unset=True)
    return evaluate("tooling", checked)["sector"]


def test_omitted_readiness_cannot_become_material_available_at_minute_zero():
    inputs = sample()
    case = inputs["tooling"]
    original = run(inputs)
    case["calendar"].pop("material_ready")
    absent = run(inputs)
    assert absent["options"][0]["calendar"]["arrival_min"] is None, "Missing lot supplied an arrival"
    assert absent["plan"] == "hold" and not absent["options"][0]["calendar"]["assignments"]
    assert absent["options"][0]["calendar"]["unbooked"][0]["reason"] == "material readiness unknown"
    assert needs_tooling_review(case, original) and not needs_tooling_review(case, absent)
    case["calendar"]["material_ready"] = None
    assert run(inputs) == absent
    case["calendar"]["material_ready"] = 0
    assert run(inputs) == original


@pytest.mark.parametrize("status", ["revoked", "suspended", "unknown"])
def test_an_ineligible_plant_cannot_book_any_route(status):
    inputs = sample()
    case = inputs["tooling"]
    case["facility"]["status"] = status
    result = run(inputs)
    assert result["plan"] == "hold"
    assert all(not row["calendar"]["assignments"] for row in result["options"])
    assert all(row["calendar"]["arrival_min"] is None for row in result["options"])
    assert not needs_tooling_review(case, result)


def test_a_held_reuse_offer_cannot_show_an_arrival_for_unavailable_cycles():
    inputs = sample()
    case = inputs["tooling"]
    result = run(inputs)
    offers = {row["action"]: row for row in result["options"]}
    assert offers["refurbish"]["calendar"]["arrival_min"] == 582
    assert offers["reuse"]["cycles_short"] == 41
    assert offers["reuse"]["calendar"]["arrival_min"] is None
    assert not needs_tooling_review(case, result)
    offers["reuse"]["calendar"]["arrival_min"] = 462
    assert needs_tooling_review(case, result)


def test_a_conflicting_commitment_keeps_the_diagnostic_without_promising_an_arrival():
    inputs = sample()
    case = inputs["tooling"]
    case["calendar"]["commitments"] = [{"resource": "machine", "start": 595, "end": 601}]
    result = run(inputs)
    window = result["options"][0]["calendar"]
    assert window["conflicts"] == 1 and window["reservation_conflicts"][0]["blocked_start"] == 600
    assert result["plan"] == "hold" and window["arrival_min"] is None
    assert not needs_tooling_review(case, result)
    window["arrival_min"] = 582
    assert needs_tooling_review(case, result)


@pytest.mark.parametrize("change", ["short shift", "more committed", "longer downtime"])
def test_one_missing_shift_minute_withholds_only_the_affected_arrival(change):
    inputs = sample()
    case = inputs["tooling"]
    if change == "short shift":
        case["shift_min"] -= 1
    elif change == "more committed":
        case["committed_min"] += 1
    else:
        case["options"][0]["stop_min"] += 1
    held = run(inputs)
    repair, replace = held["options"][:2]
    assert repair["short_min"] == 1 and repair["plan"] == "hold"
    assert not repair["calendar"]["assignments"]
    assert repair["calendar"]["arrival_min"] is None
    assert replace["short_min"] == 0 and replace["calendar"]["arrival_min"] == 462
    assert not needs_tooling_review(case, held)
    repair["calendar"]["arrival_min"] = 582
    assert needs_tooling_review(case, held)

    case["shift_min"] += 1
    if change == "longer downtime":
        case["calendar"]["due"] += 1
    corrected = run(inputs)
    repair = corrected["options"][0]
    assert repair["short_min"] == 0 and repair["plan"] == "review"
    assert repair["calendar"]["arrival_min"] == case["calendar"]["due"]
    assert not needs_tooling_review(case, corrected)
