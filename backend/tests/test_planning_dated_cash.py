"""A dated cash estimate applies to its funded orders and investment alternative."""

from copy import deepcopy

import pytest
from pydantic import ValidationError
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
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
    cash["flow_candidate"] = full["id"]
    report = run(inputs)
    main = report["portfolio"]
    options = {row["id"]: row for row in main["capital_options"]}
    assert options[full["id"]]["npv_cents"] == main["npv_cents"] == 300
    assert_partial(options[partial["id"]])
    assert options[partial["id"]]["dated_candidate_gap"] == {"expected": full["id"], "actual": partial["id"]}
    assert not needs_recalculation(inputs, report)
    options[partial["id"]].pop("dated_flow_gap")
    options[partial["id"]].update(npv_cents=300, discounted_schedule=cash["flows"])
    assert needs_recalculation(inputs, report)
    cash["selected"] = partial["id"]
    assert_partial(run(inputs)["portfolio"])


def compared():
    inputs = preview_body("portfolio-exception")["inputs"]
    cash = inputs["portfolio"]["cash"]
    del cash["horizon_years"]
    cash.update(selected="extra shift", discount_bps=0, flows=[{"day": 365, "cents": 25250}])
    contract = next(row for row in cash["candidates"] if row["id"] == "contract")
    contract["annual_extras"]["staffing"] = 60000
    return inputs


def test_unscoped_dated_estimate_cannot_price_any_option_even_with_identical_orders():
    inputs = compared()
    report = run(inputs)
    result = report["portfolio"]
    assert result["annual_net_cents"] == 25250 and result["initial_cents"] == 300
    assert result["npv_cents"] is None, "Unscoped estimate priced the selected investment"
    assert result["dated_candidate_gap"] == {"expected": None, "actual": "extra shift"}
    assert result["discounted_schedule"] == []
    for row in result["capital_options"]:
        assert row["orders"] == ["order-1", "order-2"]
        assert row["npv_cents"] is None and row["discounted_schedule"] == []
        assert row["dated_candidate_gap"] == {"expected": None, "actual": row["id"]}
    assert not needs_recalculation(inputs, report)
    legacy = deepcopy(report)
    for row in [legacy["portfolio"], *legacy["portfolio"]["capital_options"]]:
        row.pop("dated_candidate_gap")
        row.update(npv_cents=25250 - row["initial_cents"], discounted_schedule=[{"day": 365, "cents": 25250}])
    original = deepcopy(legacy)
    assert needs_recalculation(inputs, legacy) and legacy == original


def test_dated_estimate_stays_with_its_route_when_the_same_orders_change_hands():
    inputs = compared()
    cash = inputs["portfolio"]["cash"]
    cash["flow_candidate"] = "extra shift"
    matched = run(inputs)["portfolio"]
    assert matched["npv_cents"] == 24950 and "dated_candidate_gap" not in matched
    cash["selected"] = "contract"
    report = run(inputs)
    result = report["portfolio"]
    options = {row["id"]: row for row in result["capital_options"]}
    for row in (result, options["contract"]):
        assert row["annual_net_cents"] == -32150 and row["initial_cents"] == 600
        assert row["npv_cents"] is None, "Contract borrowed the extra shift's dated estimate"
        assert row["discounted_schedule"] == [] and "dated_flow_gap" not in row
        assert row["dated_candidate_gap"] == {"expected": "extra shift", "actual": "contract"}
    assert options["extra shift"]["npv_cents"] == 24950
    assert options["extra shift"]["discounted_schedule"] == cash["flows"]
    assert not needs_recalculation(inputs, report)
    options["contract"]["npv_cents"] = 24650
    assert needs_recalculation(inputs, report)
    cash.update(flow_candidate="contract", flows=[{"day": 365, "cents": -32150}])
    corrected = run(inputs)["portfolio"]
    assert corrected["npv_cents"] == -32750 and "dated_candidate_gap" not in corrected
    assert [r["id"] for r in corrected["capital_options"] if r["npv_cents"] is not None] == ["contract"]


def test_one_candidate_needs_no_extra_scope_and_a_scoped_pool_cannot_mix_contributors():
    inputs = dated()
    cash = inputs["portfolio"]["cash"]
    first, second = cash["candidates"]
    cash.update(selected=first["id"], candidates=[first])
    result = run(inputs)["portfolio"]
    assert result["npv_cents"] == result["capital_options"][0]["npv_cents"] == 300
    del cash["selected"]
    cash.update(flow_candidate=first["id"], candidates=[first, second])
    assert run(inputs)["portfolio"]["npv_cents"] == 300
    first["orders"] = ["order-1"]
    report = run(inputs)
    assert report["portfolio"]["dated_candidate_gap"] == {"expected": first["id"], "actual": None}
    assert report["portfolio"]["npv_cents"] is None and not needs_recalculation(inputs, report)


def test_dated_candidate_must_exist_and_have_a_dated_estimate():
    inputs = dated()
    cash = inputs["portfolio"]["cash"]
    cash["flow_candidate"] = "unknown"
    with pytest.raises(ValidationError, match="listed investment"):
        run(inputs)
    cash.update(flow_candidate=cash["candidates"][0]["id"], flows=[], horizon_years=1)
    with pytest.raises(ValidationError, match="only for dated cash flows"):
        run(inputs)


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
