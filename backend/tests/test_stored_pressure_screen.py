"""Opt-in, kept-source pressure screen. No write to a part or cost record."""
from __future__ import annotations

import pytest
import trimesh
from fastapi.testclient import TestClient

from src.analysis.pressure_screen import run_pressure_screen
from src.services.analysis_service import _resolve_pressure_material
from tests.test_part_bodies_api import ORG_A, _app, _memberships, _save, store  # noqa: F401
from tests.test_pressure_screen import _ctx_for, _screen_input, _tube_mesh

REQUEST = {"rated_pressure_bar": 100, "material_grade": "316L", "units": "mm"}


def _path(mesh):
    digest = _save(ORG_A, "sample.stl", mesh.export(file_type="stl"))
    return f"/api/v1/parts/{digest}/pressure-screen"


def test_screen_from_kept_bytes_and_explicit_stl_units(store):
    path = _path(_tube_mesh(100, 80, 40))
    with TestClient(_app(1)) as client:
        r = client.post(path, json=REQUEST)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["mesh_hash"] in path and body["checks_used"] == 0
        assert body["inputs"] == REQUEST and body["review_status"] == "unreviewed"
        assert body["issue"]["code"] == "PRESSURE_SCREEN_UNAVAILABLE"
        assert body["issue"]["measured_value"] == pytest.approx(10, abs=0.1)
        assert "required_value" not in body["issue"]
        assert "temperature" in body["review_gaps"] and "inspection" in body["review_gaps"]
        assert r.headers["cache-control"] == "no-store"
        high = client.post(path, json={**REQUEST, "rated_pressure_bar": 300}).json()
        assert high["issue"] == body["issue"] and high["referral_required"] is True
        inches = client.post(path, json={**REQUEST, "units": "inch"}).json()
        assert inches["issue"]["measured_value"] == pytest.approx(body["issue"]["measured_value"] * 25.4, abs=0.2)
        assert inches["issue"]["measurement_unit"] == "mm" and "required_value" not in inches["issue"]


def test_pressure_requires_explicit_inputs_and_kept_source_in_active_org(store):
    path = _path(trimesh.creation.box())
    for uid, status in [(None, 401), (2, 404), (3, 403)]:
        assert TestClient(_app(uid)).post(path, json=REQUEST).status_code == status
    with TestClient(_app(1)) as client:
        for payload in [{}, {"pressure_bar": 100, "material_grade": "316L"},
                        {**REQUEST, "rated_pressure_bar": 0}, {**REQUEST, "rated_pressure_bar": 1001},
                        {**REQUEST, "material_grade": " "}, {**REQUEST, "units": "cm"}]:
            assert client.post(path, json=payload).status_code == 422
        assert client.post(path, json={**REQUEST, "units": None}).status_code == 400
        decline = client.post(path, json=REQUEST).json()["issue"]
        assert decline["code"] == "PRESSURE_SCREEN_UNAVAILABLE"


def test_parallel_offset_bore_is_not_coaxial():
    tube = trimesh.boolean.difference([
        trimesh.creation.cylinder(radius=50, height=40, sections=96),
        trimesh.creation.cylinder(radius=40, height=60, sections=96).apply_translation([1, 0, 0]),
    ])
    issue, = run_pressure_screen(_ctx_for(tube), _screen_input(100))
    assert issue.code == "PRESSURE_SCREEN_UNAVAILABLE"
    assert "concentric" in issue.message


def test_ambiguous_grade_and_missing_strength_cannot_get_a_positive_result():
    ctx = _ctx_for(_tube_mesh(100, 80, 40))
    for name in ["316", "not 316L", "316L or 4140", "ABS", "Mild Steel", "unknown"]:
        issue, = run_pressure_screen(ctx, _resolve_pressure_material(100, name))
        assert issue.code == "PRESSURE_SCREEN_UNAVAILABLE", name
    assert run_pressure_screen(ctx, _screen_input(100, yield_mpa=None))[0].code == "PRESSURE_SCREEN_UNAVAILABLE"


def test_pressure_fingerprint_keeps_distinct_nearby_ratings_and_strength_changes():
    from src.services.analysis_service import _pressure_fingerprint
    assert _pressure_fingerprint(_screen_input(100)) != _pressure_fingerprint(_screen_input(100.00001))
    assert _pressure_fingerprint(_screen_input(100)) != _pressure_fingerprint(_screen_input(100, yield_mpa=200))


def test_precise_inputs_do_not_turn_nearby_ratings_into_decisions(store):
    path = _path(_tube_mesh(100, 80, 40))
    with TestClient(_app(1)) as client:
        for bar in (0.00001, 100.00001, 222.99):
            response = client.post(path, json={**REQUEST, "rated_pressure_bar": bar}).json()
            assert response["inputs"]["rated_pressure_bar"] == bar
            assert response["referral_required"] is True and "required_value" not in response["issue"]


def test_unresolved_margin_is_never_a_pass():
    ctx = _ctx_for(_tube_mesh(100, 80, 40))
    issue, = run_pressure_screen(ctx, _screen_input(100))
    bore = next(item["value"] for item in issue.breakdown if item["label"] == "bore_radius_mm")
    thickness = issue.measured_value
    bar = 10 * thickness * (220 * 2 / 3) * 0.70 / (bore + 0.6 * thickness)
    assert run_pressure_screen(ctx, _screen_input(bar))[0].code == "PRESSURE_SCREEN_UNAVAILABLE"
