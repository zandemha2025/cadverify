"""A service option cannot lend reserved life to the next footwear order."""

from copy import deepcopy

import pytest
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.samples import inputs_for
from src.planning.tooling import needs_life_review


def fit():
    inputs = inputs_for("tooling")
    case = inputs["tooling"]
    case["shift_min"] = 642
    case["options"][0]["fee_cents"] = 7920
    return inputs


def trial(inputs):
    parsed = Preview.model_validate({"sector": "tooling", "inputs": inputs})
    return evaluate("tooling", parsed.inputs.model_dump(exclude_unset=True))["sector"]


@pytest.mark.parametrize("reserved, booked", [(150, 0), (0, 150), (90, 60)])
def test_refurbishment_respects_rating_after_distinct_reservations(reserved, booked):
    inputs = fit()
    tool = inputs["tooling"]["tool"]
    tool["reserved"] = reserved
    if booked:
        item = {"id": "prior", "start": 700, "end": 1200, "cycles": booked}
        tool["reservations"] = [item, deepcopy(item)]
    result = trial(inputs)
    repair, replace = result["options"]
    assert result["available_cycles"] == 10
    assert repair["cycles_short"] == 51
    assert repair["cycle_limit"] == {"rated": 300, "reserved": 150, "available": 150}
    assert repair["plan"] == result["plan"] == "hold"
    assert replace["cycles_short"] == 0 and "cycle_limit" not in replace


def test_a_single_new_reservation_breaks_an_exact_fit_without_counting_life_twice():
    inputs = fit()
    case = inputs["tooling"]
    case["tool"]["reserved"] = 99
    assert trial(inputs)["options"][0]["plan"] == "review"
    case["tool"]["reserved"] += 1
    assert trial(inputs)["options"][0]["cycles_short"] == 1, "A new reservation did not reduce available life"
    case["tool"]["reserved"] = 0
    case["options"][0]["restored_cycles"] = 40
    assert trial(inputs)["options"][0]["cycles_short"] == 1


def test_only_the_overstated_saved_result_needs_review_and_no_arrival_survives():
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    exact = trial(inputs)
    assert exact["options"][0]["calendar"]["arrival_min"] == 582
    assert not needs_life_review(case, exact)
    case["tool"]["reserved"] = 150
    held = trial(inputs)
    repair = held["options"][0]
    assert repair["calendar"]["arrival_min"] is None
    assert not repair["calendar"]["assignments"]
    assert not needs_life_review(case, held)
    assert needs_life_review(case, exact)
