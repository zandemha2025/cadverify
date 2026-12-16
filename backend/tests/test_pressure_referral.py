"""Trials carry measurements to review, never into release, ranking or a supplier copy."""
import math

import pytest
from fastapi.testclient import TestClient

from src.analysis.pressure_screen import run_pressure_screen
from src.services import analysis_service, outbound
from tests.test_part_bodies_api import _app, _memberships, store  # noqa: F401
from tests.test_pressure_screen import _ctx_for, _screen_input, _tube_mesh
from tests.test_stored_pressure_screen import REQUEST, _path


def _assert_referral(data):
    assert data["review_status"] == "unreviewed" and data["referral_required"] is True
    assert {"verified_material_grade", "applicable_edition", "duty", "design_limits", "temperature", "corrosion",
            "joining", "inspection", "independent_review"} <= set(data["review_gaps"])
    issue = data["issue"]
    assert issue["code"] == "PRESSURE_SCREEN_UNAVAILABLE" and issue["severity"] == "warning"
    assert "specialist" in issue["message"] and "required_value" not in issue
    assert not ({"release", "approval", "fit_for_service", "recommendation", "decision", "price"} & data.keys())
    assert all(b["label"] in {"bore_radius_mm", "outer_diameter_mm", "measured_min_wall_mm",
                              "measured_min_wall_upper_bound_mm"} for b in issue.get("breakdown", []))


def test_stored_trial_refers_complete_geometry_even_when_a_caller_asserts_review(store):
    path = _path(_tube_mesh(100, 80, 40))
    with TestClient(_app(1)) as client:
        for field in ("verified_grade", "approval", "review_status", "specialist", "required_value"):
            assert client.post(path, json={**REQUEST, field: "approved"}).status_code == 422
        for pressure in (100, 300):
            response = client.post(path, json={**REQUEST, "rated_pressure_bar": pressure})
            assert response.status_code == 200, response.text
            result = response.json()
            _assert_referral(result)
            assert result["issue"]["measured_value"] == pytest.approx(10, abs=0.1)
            assert result["issue"]["measurement_unit"] == "mm"


def test_upload_trial_is_disjoint_from_manufacturability_and_cost_cache():
    mesh = _tube_mesh(100, 80, 40)
    from src.analysis.processes import base

    processes = [p for p in base._REGISTRY if analysis_service.get_analyzer(p)]
    args = (mesh, processes, None, None, ".stl", "trial.stl", "key")
    _, ctx, _, universal, scores, _, _, entry, _ = analysis_service._analysis_core(*args, pressure_in=_screen_input(100))
    _assert_referral(ctx.metadata["pressure_trial"])
    assert not any(i.code.startswith("PRESSURE_") for i in universal)
    assert len(scores) == len(processes) and entry is not None
    assert not any(i.code.startswith("PRESSURE_") for i in entry.result.universal_issues)
    assert "pressure_trial" not in analysis_service._analysis_core(*args)[1].metadata


@pytest.mark.parametrize("code", ["PRESSURE_SCREEN_PASS", "PRESSURE_SCREEN_FAIL", "PRESSURE_SCREEN_MARGIN_UNRESOLVED"])
def test_historical_pressure_issue_is_preserved_locally_and_held_back_from_copies(code):
    source = {"universal_issues": [{"code": code, "severity": "info", "message": "old trial",
                                   "required_value": 4.14, "measured_value": 10}]}
    source["priority_fixes"] = [{"code": code, "fix": "withdrawn suggestion"}]
    copy = outbound.check_record(source)
    assert copy["universal_issues"] == [] and copy["priority_fixes"] == []
    assert source["universal_issues"][0]["measured_value"] == 10


@pytest.mark.parametrize("value", [-1, 0, math.inf, math.nan])
def test_bad_grade_strength_or_pressure_abstains_without_a_threshold(value):
    ctx = _ctx_for(_tube_mesh(100, 80, 40))
    for config in (_screen_input(value), _screen_input(100, yield_mpa=value), _screen_input(100, tensile_mpa=value)):
        issue, = run_pressure_screen(ctx, config)
        assert issue.code == "PRESSURE_SCREEN_UNAVAILABLE" and issue.required_value is None
        assert "specialist" in issue.message


def test_missing_or_unreliable_geometry_never_supplies_a_measurement(monkeypatch):
    from src.analysis import pressure_screen

    ctx = _ctx_for(_tube_mesh(100, 80, 40))
    for value in ((None, None), (10.0, None), (math.nan, 10.0), (10.0, math.inf), (10.0, 9.0), (0, 1)):
        monkeypatch.setattr(pressure_screen, "_measured_min_wall_mm", lambda ctx: value)
        result = pressure_screen.pressure_trial(ctx, _screen_input(100))
        _assert_referral(result)
        assert "geometry" in result["review_gaps"] and "measured_value" not in result["issue"]
    ctx.metadata["decimation"] = {"succeeded": True}
    monkeypatch.setattr(pressure_screen, "_measured_min_wall_mm", lambda ctx: (10.0, 10.0))
    result = pressure_screen.pressure_trial(ctx, _screen_input(100))
    assert "geometry" in result["review_gaps"] and "measured_value" not in result["issue"]
