"""Negative controls for a fictional noncritical storage fixture."""

import pytest
from src.planning.contracts import SparePlan
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body


def example():
    return preview_body("spares-replay")["inputs"]


def result(data):
    return evaluate("spares", SparePlan.model_validate(data).model_dump(exclude_unset=True))["sector"]


@pytest.mark.parametrize(
    "key", ["tolerance_um", "bom", "inspection", "instructions", "specification", "drawing"]
)
def test_an_unchanged_shape_does_not_preserve_the_inspection(key):
    data = example()
    case = data["spares"]
    prior = result(data)
    assert prior["lot_reviewed"]
    case["baseline"][key] = 20 if key == "tolerance_um" else "changed"
    if key == "drawing":
        case["usages"][0]["revision"] = case["source"]["revision"] = "changed"
    held = result(data)
    assert not held["lot_reviewed"] and held["baseline_sha256"] != prior["baseline_sha256"]
    assert not held["packet_current"] and held["plan"] == "hold"


@pytest.mark.parametrize("key", ["geometry", "part", "program", "equipment", "site", "occurrence", "variant"])
def test_other_use_cannot_keep_evidence_or_commercial_terms(key):
    data = example()
    case = data["spares"]
    case["usages"][0][key] = "another"
    held = result(data)
    assert not held["lot_reviewed"] and not held["reconciled"]
    assert held["break_even_each_cents"] is None and held["simulated_delta_cents"] is None
    assert not held["replenishment_scenarios"]
    assert not any(row["total_cents"] is not None for row in held["alternatives"])


def test_empty_checks_or_a_failed_unmapped_result_cannot_become_accepted():
    data = example()
    case = data["spares"]
    case["evidence"]["checks"].append(
        {**case["evidence"]["checks"][0], "id": "width", "disposition": "rejected"}
    )
    assert not result(data)["lot_reviewed"]
    case["baseline"]["checks"].clear()
    case["evidence"].update(site="X", checks=[])
    held = result(data)
    assert not held["lot_reviewed"]
    assert not held["on_demand_review"]


def test_a_partial_plant_record_cannot_downgrade_to_the_simple_example():
    data = example()
    case = data["spares"]
    case.pop("item")
    case["plants"][1].pop("qualification")
    assert result(data)["eligible_plants"] == []


def test_unreconciled_original_cost_suppresses_the_difference_and_price_ceiling():
    data = example()
    data["spares"]["source"]["total_cents"] -= 1
    held = result(data)
    assert not held["reconciled"] and held["simulated_delta_cents"] is None
    assert held["break_even_each_cents"] is None
    assert all(
        row["ceiling_cents"] is None and row["estimated_delta_cents"] is None for row in held["alternatives"]
    )


def test_missing_horizon_and_inadequate_staffing_exclude_only_affected_routes():
    data = example()
    case = data["spares"]
    case["alternatives"][2].pop("horizon_day")
    case["free_minutes"]["mill"] = 1
    output = result(data)
    assert not output["supplier_lead_days"]
    routes = {r["route"]: r for r in output["alternatives"]}
    assert routes["local"]["reason"] == "terms differ"
    assert routes["on_demand"]["reason"] == "delivery unconfirmed"
    assert routes["stock"]["total_cents"] is not None


@pytest.mark.parametrize(
    "key", ["opening_units", "closing_units", "movement_count", "currency", "total_cents"]
)
def test_missing_controls_are_not_derived_from_the_result_being_checked(key):
    data = example()
    data["spares"]["source"].pop(key)
    held = result(data)
    assert not held["reconciled"] and held["simulated_delta_cents"] is None
    assert held["finance"]["documented_local_cents"] is None


def test_no_default_identifier_for_an_unmatched_occurrence():
    data = example()
    data["spares"]["usages"][0].pop("match")
    held = result(data)
    assert not held["scope_eligible"] and not held["replenishment_scenarios"]
    assert all(row["status"] == "hold" for row in held["uses"])


def test_denied_scope_cannot_present_an_individual_use_for_review():
    data = example()
    data["spares"]["scope"]["criticality"] = None
    held = result(data)
    assert not held["scope_eligible"] and all(row["status"] == "hold" for row in held["uses"])


def test_offline_workbook_matches_browser_bytes_and_decision(tmp_path):
    import hashlib
    import json
    import subprocess
    import sys
    from pathlib import Path

    from src.planning.worksheets import worksheet

    script = Path(__file__).resolve().parents[2] / "scripts/enterprise/planning_examples.py"

    def run(*args, success=True):
        response = subprocess.run(
            [sys.executable, "-B", str(script), "spares-replay", *args], capture_output=True, check=False
        )
        assert response.returncode == (0 if success else 2), response.stderr
        return response.stdout

    opts = []
    inputs = example()
    for table in ("usages", "movements", "plants", "inspections", "offers"):
        raw = run("--template", table)
        assert raw == worksheet("spares", inputs, table)["csv"].encode()
        if table == "inspections":
            raw = raw.replace(b",30000,", b",30051,")
        if table == "offers":
            raw = raw.replace(b",920,", b",,")
        path = tmp_path / (table + ".csv")
        path.write_bytes(raw)
        opts.extend(["--worksheet", table, str(path)])
        source = {"csv": raw.decode(), "file_sha256": hashlib.sha256(raw).hexdigest()}
        inputs = worksheet("spares", inputs, table, source)
    assert json.loads(run(*opts))["inputs"] == inputs
    report = json.loads(run("--evaluate", *opts))
    assert report == evaluate("spares", inputs)
    assert not report["sector"]["lot_reviewed"]
    assert report["sector"]["alternatives"][2]["ceiling_cents"] == 957
    assert run("--template", "uses", success=False) == b""
    assert run(*opts, *opts[:3], success=False) == b""
    assert run("--worksheet", "usages", str(path), success=False) == b""
    assert run("--template", "usages", *opts[:3], success=False) == b""
