"""Adversarial synthetic family, qualification and report combinations."""

import pytest
from src.planning.contracts import ToolPlan
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body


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
