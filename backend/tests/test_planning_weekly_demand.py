"""An eventual pair total cannot erase a missed weekly delivery."""

from copy import deepcopy

from src.planning.contracts import ToolPlan
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.samples import inputs_for
from src.planning.tooling import needs_tooling_review


def sample():
    return preview_body("tooling-ramp")["inputs"]


def run(inputs):
    checked = ToolPlan.model_validate(inputs).model_dump(exclude_unset=True)
    return evaluate("tooling", checked)["sector"]


def test_later_production_cannot_erase_the_first_missed_week():
    inputs = sample()
    case = inputs["tooling"]
    original = run(inputs)
    assert original["plan"] == "review" and original["options"][0]["calendar"]["arrival_min"] == 582
    case["demand"][1]["week"] = 1
    held = run(inputs)
    assert held["ramp"]["accepted_pairs"] == 180
    assert held["plan"] == "hold", "Later production hid a shortfall of 120 pairs in week one"
    assert held["ramp"]["first_gap"] == {"week": 1, "due": 180, "accepted": 60, "short": 120}
    assert held["ramp"]["hold"]
    assert needs_tooling_review(case, original)
    assert not needs_tooling_review(case, held)
    assert all(row["calendar"]["arrival_min"] is None for row in held["options"])
    assert all(not row["calendar"]["assignments"] for row in held["options"])
    case["demand"][1]["week"] = 2
    assert run(inputs) == original


def test_a_missing_week_and_replayed_demand_cannot_shift_the_due_date():
    inputs = sample()
    case = inputs["tooling"]
    case["ramp"][0]["week"] = 3
    case["demand"] += [deepcopy(case["demand"][0])]
    held = run(inputs)
    assert held["ramp"]["first_gap"] == {"week": 1, "due": 60, "accepted": 0, "short": 60}
    case["ramp"].reverse()
    case["demand"].reverse()
    assert run(inputs) == held
    case["demand"][0]["week"] = 4
    case["demand"][1]["week"] = 4
    case["demand"][2]["week"] = 4
    assert run(inputs)["plan"] == "review"


def test_count_paired_pieces_once_per_week():
    inputs = sample()
    case = inputs["tooling"]
    for use in case["uses"]:
        use.update(unit="piece", pieces_per_pair=2)
    case["demand"] = [
        {**row, "id": row["id"] + side, "use_id": row["id"] + side + "NA", "unit": "piece"}
        for row in case["demand"]
        for side in "LR"
    ]
    assert run(inputs)["plan"] == "review"
    for row in case["demand"]:
        row["week"] = 1
    assert run(inputs)["ramp"]["first_gap"]["short"] == 120


def test_a_partial_weekly_plan_cannot_fall_back_to_the_undated_starter():
    starter = inputs_for("tooling")
    assert run(starter)["ramp"] is None
    for removed in ["ramp", "demand"]:
        inputs = sample()
        inputs["tooling"].pop(removed)
        held = run(inputs)
        assert held["plan"] == "hold" and held["ramp"]["hold"]
        assert held["options"][0]["calendar"]["arrival_min"] is None
