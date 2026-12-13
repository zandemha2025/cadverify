"""Every assembly estimate must explain the actual route and lot behind its price."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
import trimesh
from src.parsers.assembly_mesher import extract_assembly_from_bytes
from src.services.assembly_analysis_service import (
    analyze_assembly_sync,
    analyze_one_part,
)

from tests.cad_fixtures import as1_fixture_bytes


@pytest.fixture(scope="module")
def steel():
    return analyze_assembly_sync(
        extract_assembly_from_bytes(as1_fixture_bytes(), "as1-tu-203.stp"),
        material_class="steel",
        region="US",
        time_budget_sec=120,
    )


def test_the_priced_process_owns_its_review_even_when_another_route_passes(steel):
    rod = next(p for p in steel["per_part"] if p["name"] == "rod")
    cost = rod["should_cost"]
    chosen = next(r for r in cost["estimates"] if r["process"] == cost["make_now_process"])
    assert rod["dfm_summary"]["verdict"] == "pass"
    assert chosen["process"] == "wire_edm" and chosen["dfm_verdict"] == "issues"
    review = cost["route_review"]
    assert review["process"] == chosen["process"]
    assert review["sources"]["material_class"] == "declared"
    assert review["grade"] == chosen["material"]
    assert not cost["crossover_qty"] or any(e["process"] == cost["tooling_process"] for e in cost["estimates"])
    assert review["verdict"] == chosen["dfm_verdict"]
    assert any(
        i["code"] == "PRISMATIC_PROFILE_UNVERIFIED" and i["severity"] == "warning" and i["message"]
        for i in review["top_issues"]
    )
    assert len(review["rate_sha256"]) == 64
    assert review["machine_envelope"] and review["tolerance_class"]
    assert "machine" in review["included"]
    assert review["required"] and set(review["required"]) <= set(review["included"])


def test_incomplete_and_blocked_alternatives_never_have_a_finished_price(steel):
    for p in steel["per_part"]:
        cost = p["should_cost"]
        if p.get("cots"):
            assert "route_review" not in cost
            continue
        assert all(row["dfm_verdict"] != "fail" for row in cost["estimates"])
        withheld = cost["withheld_routes"]
        assert any("finish_machining" in r["reasons"] for r in withheld)
        assert all("unit_cost_usd" not in r for r in withheld)
        assert not {r["process"] for r in withheld}.intersection(r["process"] for r in cost["estimates"])


def panel():
    mesh = trimesh.creation.box(extents=[50, 70, 1])
    return SimpleNamespace(
        id="one",
        name="panel",
        tree_path="panel",
        mesh=mesh,
        world=SimpleNamespace(bbox_size=mesh.extents, volume=mesh.volume),
    )


def test_explicit_plastic_on_a_thin_panel_survives_material_inference():
    p = analyze_one_part(panel(), quantity=1, cost_quantity=2, material_class="polymer", region="US")
    sc = p["should_cost"]
    assert sc["make_now_material"] and "Aluminum" not in sc["make_now_material"]
    assert sc["route_review"]["material_class"] == "polymer"


@pytest.mark.parametrize(
    "change,reason",
    [
        ({"dfm_verdict": "fail", "dfm_ready": False}, "dfm"),
        ({"missing_operations": ["inspection"]}, "inspection"),
        ({"finish_machining_excluded": True}, "finish_machining"),
        ({"spec_excluded": True}, "specification"),
        ({"environment_excluded": True}, "environment"),
        ({"material": "Other grade"}, "grade"),
        ({"quantity": 3}, "quantity"),
        ({"operation_scope": {}}, "operation_scope"),
    ],
)
def test_failed_selected_route_cannot_fall_back_to_another_price(monkeypatch, change, reason):
    from src import costing

    original = costing.report_to_dict

    def altered(*args, **kwargs):
        report = original(*args, **kwargs)
        picked = report["decision"]["make_now_process"]
        next(row for row in report["estimates"] if row["process"] == picked).update(change)
        return report

    monkeypatch.setattr(costing, "report_to_dict", altered)
    result = analyze_one_part(panel(), quantity=1, cost_quantity=1, material_class="steel", region="US")
    cost = result["should_cost"]
    assert cost["status"] == "ROUTE_WITHHELD"
    assert not cost.get("make_now_process") and not cost.get("recommendation")
    assert cost["reason"] and any(reason in r["reasons"] for r in cost["withheld_routes"])


def test_explicit_us_prices_are_distinct_from_undisclosed_defaults(steel):
    assert steel["cost_context"]["material_source"] == "declared"
    assert steel["cost_context"]["region_source"] == "declared"
    empty = SimpleNamespace(parts=[], assembly_diag=0.0)
    default = analyze_assembly_sync(empty)
    assert default["cost_context"]["material_class"] == "aluminum"
    assert default["cost_context"]["region"] == "US"
    assert default["cost_context"]["material_source"] == "default"
    assert default["cost_context"]["region_source"] == "default"


def test_measured_warnings_travel_without_another_positions_coordinates():
    from src.analysis.models import Issue, Severity
    from src.services.assembly_pricing import findings

    rows = findings(
        [
            Issue(
                code="LOCAL_CHECK",
                severity=Severity.WARNING,
                message="Confirm measured thickness",
                process=None,
                measured_value=0.45,
                required_value=0.6,
                measurement_unit="mm",
                region_center=(1, 2, 3),
                affected_faces=[2, 4, 6],
            ),
        ]
    )
    item = rows["top_issues"][0]
    assert (item["measured_value"], item["required_value"], item["measurement_unit"]) == (0.45, 0.6, "mm")
    assert "region_center" not in item and "affected_faces_sample" not in item
