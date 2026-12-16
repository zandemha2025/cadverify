"""Periodic STEP regression for the tracked NIST AP203 CTC 05 solid.

The adaptive primary mesh, whole-body retry and specific read errors share
the same direct reader used by offline callers. The route has an additional
CPU-bound worker regression in test_step_mesher_periodic_budget.py.
"""
from __future__ import annotations

from pathlib import Path

import pytest

from src.parsers.step_mesher import is_step_supported, step_to_trimesh_from_bytes

_PERIODIC_STEP = Path(__file__).parent / "assets" / "nist_periodic_ctc05.stp"
_STEP_MAGIC = b"ISO-10303-21;"


@pytest.mark.slow
def test_periodic_surface_part_now_meshes_to_valid_shell():
    """Check actual topology and dimensions against the independent STEP solid."""
    if not is_step_supported():
        pytest.skip("gmsh not installed; STEP path unavailable")

    data = _PERIODIC_STEP.read_bytes()
    mesh = step_to_trimesh_from_bytes(data, "nist_periodic_ctc05.stp")

    assert len(mesh.faces) > 0, "recovered shell must have triangles"
    assert len(mesh.vertices) > 0
    assert mesh.volume > 0, "recovered shell must have positive volume"
    # sane, real 3D bounding box (this part is a few hundred mm on a side)
    assert all(e > 1.0 for e in mesh.extents), f"degenerate bbox: {mesh.extents}"
    # MeshAdapt recovers a closed, watertight shell within the triangle budget so
    # the route's enforce_triangle_cap (default 2M) does not reject it.
    assert mesh.is_watertight
    assert 100 < len(mesh.faces) < 2_000_000
    # OCP STEPControl + BRepGProp on the source solid, in mm and mm³.
    # These are regression limits on this fixture, never a manufacturing tolerance.
    assert mesh.is_volume and mesh.body_count == 1
    assert mesh.euler_number == -18
    assert mesh.extents == pytest.approx([527.05, 558.8, 482.6], abs=0.01)
    assert mesh.volume == pytest.approx(12_694_921.7301, rel=0.0005)
    assert mesh.center_mass == pytest.approx([-0.00441, -1.01060, 99.72354], abs=0.1)


def test_unmeshable_input_raises_specific_error_not_generic():
    """A truly un-tessellatable input yields a SPECIFIC ValueError that names the
    cause, never a bare/generic failure.

    We monkeypatch the single-rung tessellation to always raise the gmsh periodic
    error, so EVERY rung of the ladder fails. The mesher must then raise a
    ValueError whose message names the periodic-surface cause (the route maps this
    ValueError to a 400 carrying this specific detail, not "Failed to parse mesh
    file").
    """
    if not is_step_supported():
        pytest.skip("gmsh not installed; STEP path unavailable")
    import src.parsers.step_mesher as sm

    calls = {"n": 0}

    def _always_periodic(path, algorithm, curvature_pts, heal):
        calls["n"] += 1
        raise Exception("Impossible to mesh periodic surface 103")

    orig = sm._tessellate_once
    sm._tessellate_once = _always_periodic
    try:
        with pytest.raises(ValueError) as ei:
            sm.step_to_trimesh_from_bytes(_STEP_MAGIC + b"\nX;\n", "x.step")
    finally:
        sm._tessellate_once = orig

    msg = str(ei.value).lower()
    assert "periodic" in msg, f"error must name the periodic cause, got: {ei.value}"
    assert "could not tessellate" in msg
    assert "failed to parse mesh file" not in msg  # never the generic route text
    # every rung was attempted before giving up
    assert calls["n"] == len(sm._MESH_RUNGS)


def test_read_error_is_not_retried_across_rungs():
    """An UNreadable STEP (OCC reader rejects it) must NOT trigger the retry ladder
    — a different mesh algorithm cannot fix an invalid file. It raises the read
    ValueError after a single attempt."""
    if not is_step_supported():
        pytest.skip("gmsh not installed; STEP path unavailable")
    import src.parsers.step_mesher as sm

    calls = {"n": 0}

    def _always_read_error(path, algorithm, curvature_pts, heal):
        calls["n"] += 1
        raise sm._StepReadError("bad step")

    orig = sm._tessellate_once
    sm._tessellate_once = _always_read_error
    try:
        with pytest.raises(ValueError) as ei:
            sm.step_to_trimesh_from_bytes(_STEP_MAGIC + b"\nX;\n", "x.step")
    finally:
        sm._tessellate_once = orig

    assert "could not read step geometry" in str(ei.value).lower()
    assert calls["n"] == 1, "read errors must not be retried across rungs"
