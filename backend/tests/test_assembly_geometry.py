"""Known solid intersections and coverage, independent of any tessellation count."""

from time import monotonic
from types import SimpleNamespace

import numpy as np
import pytest
import trimesh
from src.services.assembly_analysis_service import detect_interference


def box(size, offset=(0, 0, 0)):
    mesh = trimesh.creation.box(extents=size)
    mesh.apply_translation(offset)
    return mesh


def scene(*meshes):
    parts = []
    for i, m in enumerate(meshes):
        origin, end = m.bounds
        parts.append(
            SimpleNamespace(
                id=str(i),
                name=f"Solid {i}",
                tree_path=str(i),
                mesh=m,
                world=SimpleNamespace(bbox_min=origin, bbox_max=end),
            )
        )
    return SimpleNamespace(parts=parts, assembly_diag=40.0)


def test_crossing_ribs_without_an_interior_vertex_have_a_cubic_mm_of_overlap():
    a = box((12, 1, 1))
    b = box((1, 12, 1))
    report = detect_interference(scene(a, b))
    assert report["pairs_checked"] == 1
    (pair,) = report["pairs"]
    assert pair["type"] == "interpenetration"
    assert pair["overlap_volume_mm3"] == pytest.approx(1.0)
    assert pair["penetration_vertices"] == 0
    assert pair["min_gap_mm"] == 0.0


@pytest.mark.parametrize("gap", [0.0, 0.125, 0.25])
def test_contact_in_the_middle_of_a_face_uses_the_surface_gap(gap):
    a = box((10.0, 10.0, 2.0))
    b = box((2.0, 2.0, 1.0), (0, 0, 1.5 + gap))
    report = detect_interference(scene(a, b))
    (pair,) = report["pairs"]
    assert pair["type"] == "contact"
    assert pair["overlap_volume_mm3"] == 0.0
    assert pair["penetration_vertices"] == 0
    assert pair["min_gap_mm"] == pytest.approx(gap)


def test_a_larger_clearance_is_not_called_contact():
    a = box((10.0, 10.0, 2.0))
    b = box((2.0, 2.0, 1.0), (0, 0, 1.751))
    report = detect_interference(scene(a, b))
    assert not report["pairs"]
    assert not report["pairs_unresolved"]


def test_nested_parts_and_tiny_overlaps_keep_real_units_away_from_origin():
    a = box((10.0, 10.0, 10.0))
    b = box((2.0, 2.0, 2.0))
    c = box((1.0, 1.0, 1.0), (5.4999, 0, 0))
    for mesh in (a, b, c):
        mesh.apply_translation([1_000_000.0, -100_000.0, 200_000.0])
    report = detect_interference(scene(a, b, c))
    enclosed, edge = report["pairs"]
    assert enclosed["overlap_volume_mm3"] == pytest.approx(8.0)
    assert enclosed["penetration_vertices"] == 8
    assert edge["type"] == "interpenetration"
    assert edge["overlap_volume_mm3"] == pytest.approx(0.0001, abs=1e-8)
    assert edge["penetration_vertices"] == 4


def test_a_bad_solid_leaves_an_explicit_gap_and_other_pairs_still_run():
    shell = box((3.0, 3.0, 3.0))
    shell.update_faces(np.arange(len(shell.faces) - 1))
    report = detect_interference(scene(shell, box((4.0, 4.0, 4.0)), box((1.0, 1.0, 1.0))))
    assert report["candidate_pairs"] == 3
    assert report["pairs_unresolved"] == 2
    assert report["pairs_checked"] == 1
    (pair,) = report["pairs"]
    assert pair["part_a"]["id"] == "1" and pair["part_b"]["id"] == "2"


def test_capped_and_timed_out_scans_never_claim_complete_coverage(monkeypatch):
    fixture = scene(box((3.0, 3.0, 3.0)), box((4.0, 4.0, 4.0)), box((1.0, 1.0, 1.0)))
    monkeypatch.setenv("MAX_INTERFERENCE_PAIRS", "1")
    some = detect_interference(fixture)
    assert some["pairs_capped"] and some["pairs_checked"] == 1
    assert some["candidate_pairs"] == 3
    none = detect_interference(fixture, deadline=monotonic() - 1)
    assert none["deadline_reached"] and none["pairs_checked"] == 0 and not none["pairs"]


def test_over_budget_surface_is_unresolved_not_clear(monkeypatch):
    monkeypatch.setenv("FIT_MAX_PAIR_FACES", "1000")
    a = trimesh.creation.icosphere(subdivisions=3, radius=2.0)
    b = box((2.0, 3.0, 2.0))
    out = detect_interference(scene(a, b))
    assert out["pairs_unresolved"] == 1 and out["pairs_checked"] == 0 and out["pairs"] == []
