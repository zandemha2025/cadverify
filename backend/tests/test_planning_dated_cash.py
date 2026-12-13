"""A dated cash estimate may count only the precise set of funded orders."""

from copy import deepcopy

import pytest
from pydantic import ValidationError
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.portfolio import needs_recalculation
from src.planning.samples import inputs_for


def dated():
    inputs = inputs_for("tooling")
    cash = inputs["portfolio"]["cash"]
    cash.update(
        annual_benefit_cents={"order-1": 100, "order-2": 200},
        annual_costs_cents=0,
        capital_cents=0,
        discount_bps=0,
        flows=[{"day": 365, "cents": 300}],
    )
    return inputs


def run(inputs):
    checked = Preview.model_validate({"sector": "tooling", "inputs": inputs})
    return evaluate("tooling", checked.inputs.model_dump(exclude_unset=True))


def assert_partial(result):
    assert result["annual_net_cents"] == 100
    assert result["npv_cents"] is None, "The missing second order kept its dated cash flow"
    assert result["discounted_schedule"] == []
    assert result["dated_flow_gap"] == {"unassigned": ["order-2"], "uncovered": []}


def test_partial_booking_withholds_the_full_dated_estimate_but_keeps_known_annual_net():
    inputs = dated()
    board = inputs["portfolio"]
    original = run(inputs)
    assert original["portfolio"]["npv_cents"] == 300 and not needs_recalculation(inputs, original)
    board["jobs"][1]["qualified"] = False
    held = run(inputs)
    assert_partial(held["portfolio"])
    assert not needs_recalculation(inputs, held)
    previous = deepcopy(held)
    previous["portfolio"]["npv_cents"] = 0
    assert needs_recalculation(inputs, previous)
    previous["portfolio"].pop("dated_flow_gap")
    previous["portfolio"].update(npv_cents=300, discounted_schedule=board["cash"]["flows"])
    assert needs_recalculation(inputs, previous)
    board["jobs"][1]["qualified"] = True
    assert run(inputs) == original


def test_route_comparisons_check_assignment_separately_from_the_selected_route():
    inputs = dated()
    cash = inputs["portfolio"]["cash"]
    full, partial = cash["candidates"]
    partial["orders"] = ["order-1"]
    cash["selected"] = full["id"]
    report = run(inputs)
    main = report["portfolio"]
    options = {row["id"]: row for row in main["capital_options"]}
    assert options[full["id"]]["npv_cents"] == main["npv_cents"] == 300
    assert_partial(options[partial["id"]])
    assert not needs_recalculation(inputs, report)
    options[partial["id"]].pop("dated_flow_gap")
    options[partial["id"]].update(npv_cents=300, discounted_schedule=cash["flows"])
    assert needs_recalculation(inputs, report)
    cash["selected"] = partial["id"]
    assert_partial(run(inputs)["portfolio"])


def test_annual_schedule_still_derives_only_from_booked_orders():
    inputs = dated()
    board = inputs["portfolio"]
    board["jobs"][1]["qualified"] = False
    board["cash"].update(flows=[], horizon_years=2)
    result = run(inputs)["portfolio"]
    assert result["npv_cents"] == 200 and "dated_flow_gap" not in result
    assert result["discounted_schedule"] == [{"day": 365, "cents": 100}, {"day": 730, "cents": 100}]


def test_explicit_subset_does_not_follow_a_changed_booking_or_a_different_order_with_the_same_total():
    inputs = dated()
    board = inputs["portfolio"]
    cash = board["cash"]
    cash.update(
        flow_orders=["order-1"],
        flows=[{"day": 0, "cents": -25}, {"day": 365, "cents": 110}],
        discount_bps=1000,
    )
    cash["annual_benefit_cents"]["order-2"] = 100
    board["jobs"][1]["qualified"] = False
    matched = run(inputs)["portfolio"]
    assert matched["npv_cents"] == 75 and matched["discounted_schedule"] == cash["flows"]
    board["jobs"][1]["qualified"] = True
    both = run(inputs)["portfolio"]
    assert both["npv_cents"] is None and both["dated_flow_gap"]["uncovered"] == ["order-2"]
    board["jobs"][0]["qualified"] = False
    other = run(inputs)["portfolio"]
    assert other["annual_net_cents"] == 100 and other["npv_cents"] is None
    assert other["dated_flow_gap"] == {"unassigned": ["order-1"], "uncovered": ["order-2"]}


@pytest.mark.parametrize("scope", [[], ["order-1", "order-1"], ["unknown"]])
def test_scope_must_name_distinct_orders_in_the_cash_case(scope):
    inputs = dated()
    inputs["portfolio"]["cash"]["flow_orders"] = scope
    with pytest.raises(ValidationError):
        run(inputs)


def test_a_scope_cannot_be_saved_without_a_dated_estimate():
    inputs = dated()
    inputs["portfolio"]["cash"].update(flows=[], flow_orders=["order-1"])
    with pytest.raises(ValidationError, match="only for dated cash flows"):
        run(inputs)
