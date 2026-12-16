"""A commercial offer needs a route and exact family scope before comparison."""

from copy import deepcopy

import pytest
from src.planning.contracts import ToolPlan
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.samples import inputs_for
from src.planning.tooling import needs_tooling_review


def run(inputs):
    checked = ToolPlan.model_validate(inputs).model_dump(exclude_unset=True)
    return evaluate("tooling", checked)["sector"]


def test_omission_of_a_scoped_route_withholds_the_converted_bid():
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    original = run(inputs)
    assert original["bid_comparable"] and original["converted_bid_cents"] == 27000
    case["bid"].pop("route")
    held = run(inputs)
    assert held["converted_bid_cents"] is None, "A route-free bid kept its full matched amount"
    assert not held["bid_comparable"] and held["bid_missing"] == ["process route"]
    assert held["plan"] == "hold" and held["options"][0]["calendar"]["arrival_min"] == 582
    assert needs_tooling_review(case, original) and not needs_tooling_review(case, held)
    case["bid"]["route"] = case["process"]
    assert run(inputs) == original


@pytest.mark.parametrize("removed", [["uses"], ["uses", "route"]])
def test_scoped_prices_cannot_inherit_the_requested_uses(removed):
    inputs = preview_body("tooling-ramp")["inputs"]
    for key in removed:
        inputs["tooling"]["bid"].pop(key)
    held = run(inputs)
    assert "covered use IDs" in held["bid_missing"]
    assert held["converted_bid_cents"] is None and not held["bid_comparable"]


def test_starter_preserves_currency_arithmetic_but_cannot_rank_an_unscoped_bid():
    inputs = inputs_for("tooling")
    case = inputs["tooling"]
    case["shift_min"] = 642
    case["options"][0]["fee_cents"] = 7920
    source = preview_body("tooling-ramp")["inputs"]["tooling"]["bid"]
    case["bid"] = {key: value for key, value in source.items() if key not in ("uses", "route")}
    held = run(inputs)
    assert held["converted_bid_cents"] == 27000
    assert held["bid_missing"] == ["process route", "covered use IDs"]
    assert not held["bid_comparable"] and held["plan"] == "hold"
    legacy = deepcopy(held)
    legacy.pop("bid_missing")
    legacy["bid_comparable"] = True
    assert needs_tooling_review(case, legacy)
    case["bid"]["route"] = case["process"]
    assert run(inputs)["converted_bid_cents"] is None
    case["bid"]["uses"] = [row["id"] for row in case["uses"]]
    assert run(inputs)["bid_comparable"]


def test_unpriced_exercise_still_reports_an_independent_fee_limit():
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    case["bid"] = None
    result = run(inputs)
    del case["bid"]
    assert run(inputs) == result
    assert result["plan"] == "review" and not result["bid_comparable"]
    assert result["converted_bid_cents"] is None and "bid_missing" not in result
    assert result["options"][0]["fee_ceiling_cents"] == 7920
