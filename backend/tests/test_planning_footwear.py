"""Adversarial synthetic family, qualification and report combinations."""

import pytest
from src.planning.contracts import ToolPlan
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.tooling import needs_tooling_review


def example():
    return preview_body("tooling-ramp")["inputs"]


def result(data):
    inputs = ToolPlan.model_validate(data).model_dump(exclude_unset=True)
    return evaluate("tooling", inputs)["sector"]


def test_size_labels_are_not_interchangeable_across_size_systems():
    data = example()
    t = data["tooling"]
    t["bid"] = None
    t["uses"] += [dict(row, id="EU-" + row["id"], size_system="EU") for row in t["uses"]]
    for row in t["uses"]:
        row.update(unit="piece", pieces_per_pair=2)
    for report in t["evidence"]:
        report["applies_to"] = [row["id"] for row in t["uses"]]
    t["demand"] = [
        dict(row, id=row["id"] + side, use_id=row["id"] + side + "NA", unit="piece")
        for row in t["demand"]
        for side in "LR"
    ]
    assert result(data)["plan"] == "review"
    t["demand"][1]["use_id"] = "EU-SRNA"
    check = result(data)
    assert check["plan"] == "hold"
    assert check["demand_by_size"]["S"] == 0 and "unmatched pieces" in check["demand_conflicts"]


def test_pieces_need_explicit_conversion_on_both_sides():
    data = example()
    data["tooling"]["uses"][3]["unit"] = "piece"
    check = result(data)
    assert not check["pairs_possible"] and check["plan"] == "hold"


@pytest.mark.parametrize(
    "field",
    ["external_id", "role", "permissions", "reviewer", "evidence_digest", "order_day", "transfer_day"],
)
def test_complete_site_review_cannot_fall_back_to_bare_sample(field):
    data = example()
    data["tooling"]["facility"].pop(field)
    check = result(data)
    assert check["facility_status"] == "unknown" and check["plan"] == "hold"


@pytest.mark.parametrize(
    "status", [{"expires": 9}, {"review_day": 11}, {"reviewed": False}, {"result": None}]
)
def test_effective_replacement_counts_only_on_covered_uses(status):
    data = example()
    reports = data["tooling"]["evidence"]
    reports.append(dict(reports[1], reference="prior", **status))
    check = result(data)
    assert check["missing_evidence"] == [] and check["plan"] == "review"
    reports[1]["applies_to"] = reports[1]["applies_to"][:-1]
    check = result(data)
    assert check["missing_evidence"] == ["MRSL"] and check["plan"] == "hold"
    coverage = check["material_review"]["MRSL"]
    assert coverage["uncovered"] == ["MREU"] and coverage["covered"] == 7 and coverage["required"] == 8


def test_a_passing_report_cannot_hide_failure_or_conflicting_reference():
    data = example()
    reports = data["tooling"]["evidence"]
    reports.append(dict(reports[1], reference="prior", expires=9, result="fail"))
    assert result(data)["missing_evidence"] == ["MRSL"]
    reports[2].update(reference=reports[1]["reference"], result="pass", expires=10)
    assert result(data)["missing_evidence"] == ["MRSL"]
    reports[2] = dict(reports[1])
    assert result(data)["missing_evidence"] == []


def test_market_specific_records_cover_the_explicit_intersection_only():
    data = example()
    reports = data["tooling"]["evidence"]
    reports[1]["market"] = "NA"
    check = result(data)
    assert check["missing_evidence"] == ["MRSL"] and check["plan"] == "hold"
    coverage = check["material_review"]["MRSL"]
    assert coverage["uncovered"] == ["MLEU", "MREU", "SLEU", "SREU"]
    reports.append(dict(reports[1], reference="EU-01", market="EU", review_day=10, expires=10))
    assert result(data)["plan"] == "review"
    reports[-1]["lot"] = "another lot"
    assert result(data)["plan"] == "hold"


def test_a_different_market_cannot_cover_the_ordered_use_on_another_fixture():
    data = example()
    case = data["tooling"]
    original = result(data)
    for row in case["uses"]:
        if row["size"] == "M" and row["market"] == "NA":
            row["fixture"] = "F-03"

    held = result(data)
    assert held["plan"] == held["transfer_status"] == "hold"
    assert held["fixture_gap"] == {"fixture": "F-02", "uses": ["MLNA"], "sizes": []}
    assert held["pairs_possible"] is False and held["scope_eligible"] is False
    assert not held["bid_comparable"] and held["converted_bid_cents"] is None
    assert held["demand_by_size"] == {"S": 60, "M": 120}
    assert held["ramp"] == original["ramp"] and held["affected_uses"] == []
    for option in held["options"]:
        assert not option["calendar"]["assignments"] and option["calendar"]["arrival_min"] is None
    assert needs_tooling_review(case, original)
    assert not needs_tooling_review(case, held)

    case["demand"][1]["use_id"] = "MLEU"
    restored = result(data)
    assert restored["plan"] == restored["transfer_status"] == "review"
    assert restored["options"][0]["calendar"]["arrival_min"] == 582
    assert restored["pairs_possible"] and restored["bid_comparable"] and "fixture_gap" not in restored
    assert not needs_tooling_review(case, restored)


def test_an_order_without_demand_lines_still_needs_every_size_on_the_selected_tool():
    data = example()
    case = data["tooling"]
    del case["demand"], case["ramp"]
    for row in case["uses"]:
        if row["size"] == "M":
            row["fixture"] = "F-03"
    held = result(data)
    assert not held["pairs_possible"] and held["transfer_status"] == "hold"
    assert held["fixture_gap"] == {"fixture": "F-02", "uses": [], "sizes": ["M"]}
    assert all(option["calendar"]["arrival_min"] is None for option in held["options"])
    assert not needs_tooling_review(case, held)


def test_other_pairs_can_remain_on_another_fixture_during_the_transfer():
    data = example()
    case = data["tooling"]
    for row in case["uses"]:
        if row["market"] == "EU":
            row["fixture"] = "F-03"
    before = result(data)
    assert before["transfer_status"] == "review" and before["pairs_possible"]
    assert before["options"][0]["calendar"]["arrival_min"] == 582
    assert before["use_count"] == 8 and "fixture_gap" not in before
    case["transfer"]["insert"] = "C"
    after = result(data)
    assert after["affected_uses"] == ["MLNA", "MRNA", "SLNA", "SRNA"]
    assert after["transfer_status"] == "hold" and "fixture_gap" not in after


def test_the_demanded_left_use_cannot_borrow_a_right_side_from_another_fixture():
    data = example()
    case = data["tooling"]
    next(row for row in case["uses"] if row["id"] == "MRNA")["fixture"] = "F-03"
    held = result(data)
    assert held["transfer_status"] == "hold" and not held["pairs_possible"]
    assert held["fixture_gap"]["uses"] == ["MLNA"]
    assert held["scope_eligible"] is False and not held["bid_comparable"]
    assert all(not option["calendar"]["assignments"] for option in held["options"])
    assert not needs_tooling_review(case, held)


def test_matching_a_single_variant_cannot_validate_the_entire_usage_reference():
    data = example()
    case = data["tooling"]
    for row in case["uses"]:
        if row["size"] == "M":
            row["fixture"] = "F-03"
    use = case["uses"][0]
    basis = {"usage": {
        "site": case["facility"]["site"], "active": True, "version": 1,
        "revision": use["revision"], "mesh_hash": use["mesh"],
        "requirements": {"process": case["process"], "quantity": 180},
    }}
    checked = ToolPlan.model_validate(data).model_dump(exclude_unset=True)
    report = evaluate("tooling", checked, basis)
    assert not report["sector"]["reference_matches"]
    assert {issue["code"] for issue in report["blockers"]} >= {"pair", "scope"}


def test_another_fixture_uses_its_own_revision_approval():
    data = example()
    case = data["tooling"]
    previous = result(data)
    other = [use for use in case["uses"] if use["market"] == "EU"]
    for use in other:
        use.update(fixture="F-03", fixture_revision="C", approved_fixtures=["C"])
    valid = result(data)
    assert valid["plan"] == "review" and valid["conflict_ids"] == []
    assert valid["options"][0]["calendar"]["arrival_min"] == 582
    assert not needs_tooling_review(case, valid)

    other[0]["approved_fixtures"] = ["B"]
    held = result(data)
    assert held["conflict_ids"] == [other[0]["id"]] and not held["affected_uses"]
    assert held["plan"] == "hold" and held["options"][0]["calendar"]["arrival_min"] is None
    assert needs_tooling_review(case, previous)
    assert not needs_tooling_review(case, held)
    other[0]["approved_fixtures"] = ["C"]
    assert needs_tooling_review(case, held)
    assert not needs_tooling_review(case, result(data))


def test_mismatched_uses_keep_the_invoice_but_cannot_measure_the_forecast():
    data = preview_body("tooling-actuals")["inputs"]
    case = data["tooling"]
    for use in case["uses"]:
        if use["size"] == "M" and use["market"] == "NA":
            use["fixture"] = "F-03"
    held = result(data)
    assert held["invoice_cents"] == 27180 and held["target_gap_cents"] == 180
    assert held["error_each_cents"] is None and "fixture" in held["invoice_comparison_hold"]
    assert not needs_tooling_review(case, held)
    assert needs_tooling_review(case, {**held, "error_each_cents": 1})
    case["demand"][1]["use_id"] = "MLEU"
    restored = result(data)
    assert restored["error_each_cents"] == 1 and "invoice_comparison_hold" not in restored
