"""Detailed transfers cannot inherit the starter's illustrative receipt."""

import pytest
from src.planning.contracts import ToolPlan
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.samples import inputs_for
from src.planning.tooling import needs_tooling_review


def run(inputs):
    checked = ToolPlan.model_validate(inputs).model_dump(exclude_unset=True)
    return evaluate("tooling", checked)["sector"]


def test_removing_receipt_and_authorization_cannot_turn_a_recorded_transfer_into_a_starter():
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    original = run(inputs)
    receipt = case["transfer"].pop("receipts")
    owner = case["transfer"].pop("authorized_by")
    held = run(inputs)
    assert held["transfer_status"] == "hold", "A transfer lost its receipt and authorization without a hold"
    assert held["transfer_missing"] == ["owner authorization", "receipt"]
    assert all(row["calendar"]["arrival_min"] is None for row in held["options"])
    assert needs_tooling_review(case, original) and not needs_tooling_review(case, held)
    case["transfer"].update(authorized_by=owner, receipts=receipt)
    assert run(inputs) == original


@pytest.mark.parametrize(
    "field",
    [
        "fixture", "from_site", "authorized_by", "packing_day", "departed_day", "received_day",
        "installed_day", "state", "receipts", "inspection_plan", "inspection",
    ],
)
def test_one_missing_transfer_fact_withholds_delivery(field):
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    case["transfer"].pop(field)
    result = run(inputs)
    assert result["transfer_missing"] and result["plan"] == "hold"
    assert result["transfer_status"] == "hold"
    assert not result["options"][0]["calendar"]["assignments"]


def test_starter_remains_inspectable_but_cannot_replace_an_identified_transfer():
    starter = inputs_for("tooling")
    result = run(starter)
    assert "transfer_missing" not in result and not result["options"][0]["calendar"]
    annotated = preview_body("tooling-ramp")["inputs"]
    annotated["tooling"]["transfer"] = starter["tooling"]["transfer"]
    held = run(annotated)
    assert held["plan"] == "hold" and "receipt" in held["transfer_missing"]


def test_confirmation_flag_does_not_replace_an_empty_receipt_list_or_a_matching_receipt():
    inputs = preview_body("tooling-ramp")["inputs"]
    transfer = inputs["tooling"]["transfer"]
    receipt = transfer["receipts"].pop()
    assert "receipt" in run(inputs)["transfer_missing"]
    transfer["receipts"] = [{**receipt, "site": "Y-2"}]
    assert run(inputs)["transfer_status"] == "hold"
    transfer["receipts"] = [receipt, receipt]
    assert run(inputs)["transfer_status"] == "review"
