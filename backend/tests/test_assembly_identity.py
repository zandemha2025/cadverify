"""Repeated labels in a real multi-body STEP export must not set order quantities."""

from __future__ import annotations

import re

import pytest
from src.parsers.assembly_mesher import extract_assembly_from_bytes
from src.services.assembly_analysis_service import analyze_assembly_sync


@pytest.fixture
def shared_label(tmp_path):
    gmsh = pytest.importorskip("gmsh")
    path = tmp_path / "repeat.step"
    gmsh.initialize(interruptible=False)
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        gmsh.model.add("equal-volume")
        # A rigid rotation of the first block, then a different block with
        # the same label, face count and volume of 600 cubic millimetres.
        for i, (x, y, z) in enumerate([(10, 12, 5), (12, 5, 10), (6, 10, 10)]):
            gmsh.model.occ.addBox(20 * i, 0, 0, x, y, z)
        gmsh.model.occ.synchronize()
        gmsh.write(str(path))
    finally:
        gmsh.finalize()
    data = re.sub(rb"Open CASCADE STEP translator [\d.]+ \d+\.[123](?=')", b"PLATE", path.read_bytes())
    model = extract_assembly_from_bytes(data, path.name)
    assert [p.name for p in model.parts] == ["PLATE"] * 3
    assert [p.world.volume for p in model.parts] == pytest.approx([600.0] * 3)
    return model


def test_costing_follows_physical_groups_even_when_every_label_and_volume_agrees(shared_label):
    result = analyze_assembly_sync(shared_label, assemblies_per_year=9)
    a, b, c = result["per_part"]
    assert result["designs_analyzed"] == 2
    assert [p["quantity"] for p in (a, b, c)] == [2, 2, 1]
    assert [p["should_cost"]["cost_quantity"] for p in (a, b, c)] == [18, 18, 9]
    assert a["design_id"] == b["design_id"] != c["design_id"]
    assert a["id"] != b["id"]


def test_partial_processing_retains_identity_and_price_basis_without_assigning_other_results(shared_label):
    result = analyze_assembly_sync(shared_label, max_parts=1)
    (a,) = result["per_part"]
    b, c = result["not_analyzed"]
    assert a["quantity"] == 2
    assert a["design_id"] == b["design_id"] != c["design_id"]
    assert b["reason"] and c["reason"] and "should_cost" not in b and "should_cost" not in c


def test_unknown_shape_invariant_does_not_borrow_another_body_price(shared_label):
    shared_label.parts[1].world.principal_moments = None
    result = analyze_assembly_sync(shared_label)
    assert [p["quantity"] for p in result["per_part"]] == [1, 1, 1]
    assert len({p["design_id"] for p in result["per_part"]}) == 3
