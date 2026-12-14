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


@pytest.mark.parametrize("planned,start,end", [(5, 3, 4), (4, 5, 6), (5, 6, 7), (5, 8, 9), (5, 6, 9)])
def test_recorded_transfer_during_site_suspension_withholds_all_arrivals(planned, start, end):
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    site = case["facility"]
    site["transfer_day"] = planned
    original = run(inputs)
    assert original["plan"] == "review" and original["options"][0]["calendar"]["arrival_min"] == 582

    site["suspensions"] = [[start, end]]
    held = run(inputs)
    assert all(row["calendar"]["arrival_min"] is None for row in held["options"])
    assert all(not row["calendar"]["assignments"] for row in held["options"])
    assert held["facility_status"] == "denied" and held["transfer_status"] == held["plan"] == "hold"
    assert needs_tooling_review(case, original) and not needs_tooling_review(case, held)


def test_suspension_ending_on_installation_day_preserves_the_review():
    inputs = preview_body("tooling-ramp")["inputs"]
    original = run(inputs)
    inputs["tooling"]["facility"]["suspensions"] = [[7, 8]]
    assert run(inputs) == original


def test_recorded_packing_before_permission_takes_effect_requires_review():
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    case["facility"]["effective_day"] = 1
    case["transfer"]["packing_day"] = 0
    held = run(inputs)
    assert held["facility_status"] == "unknown"
    assert held["plan"] == "hold" and held["options"][0]["calendar"]["arrival_min"] is None


def test_transfer_to_a_different_site_does_not_change_the_selected_site_scope():
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    case["transfer"]["to"] = "Y-2"
    case["facility"]["suspensions"] = [[6, 9]]
    held = run(inputs)
    assert held["facility_status"] == "review"
    assert held["transfer_status"] == held["plan"] == "hold"


def test_old_review_must_recheck_an_unavailable_destination():
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    case["facility"]["suspensions"] = [[5, 6]]
    held = run(inputs)
    assert held["facility_status"] == "denied"
    assert needs_tooling_review(case, {**held, "transfer_status": "review"})
    assert not needs_tooling_review(case, held)


def test_prior_inspection_hold_does_not_hide_a_suspended_site():
    inputs = preview_body("tooling-ramp")["inputs"]
    case = inputs["tooling"]
    case["transfer"]["inspection"] = "fail"
    original = run(inputs)
    assert original["transfer_status"] == "hold" and original["facility_status"] == "review"
    case["facility"]["suspensions"] = [[6, 9]]
    assert needs_tooling_review(case, original)
    assert not needs_tooling_review(case, run(inputs))
