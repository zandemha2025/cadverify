"""An adjustment reference identifies a saved application, never the validity of the price."""
from copy import deepcopy
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from src.services import calibration_service, supplier_impact
from src.services.calibration_service import overlay
from src.services.supplier_impact import _calibrated_routes

AT = "2026-01-01T00:00:00+00:00"
FACTORS = {"cnc_3axis": {"cost": 1.35, "hours": None}}
ADJUSTMENTS = {"local": {"applied_at": AT, "sources_current": True, "factors": FACTORS}}
BASE = {"estimates": [{"process": "cnc_3axis", "quantity": 250, "unit_cost_usd": 10.0}]}


def saved():
    return overlay(BASE, FACTORS, calibration_id="local", applied_at=AT)


def test_saved_route_preserves_the_recorded_id_without_copying_the_original_price():
    result = saved()
    before = deepcopy(result)
    route, = _calibrated_routes(result, ADJUSTMENTS)
    assert route == {"adjustment_id": "local", "link": "recorded", "process": "cnc_3axis",
                     "quantity": 250, "basis": None}
    assert before == result


@pytest.mark.parametrize("change", ["process", "factor", "timestamp", "header", "process_list"])
def test_mismatched_metadata_stays_visible_as_a_conflict(change):
    result = saved()
    estimate = result["estimates"][0]
    if change == "process":
        estimate["process"] = "fdm"
    if change == "factor":
        estimate["calibration"]["cost_factor"] = 99
    if change == "timestamp":
        estimate["calibration"]["applied_at"] = "2024-06-01"
    if change == "header":
        result["calibration"]["id"] = "other"
    if change == "process_list":
        result["calibration"]["processes"] = []
    route, = _calibrated_routes(result, ADJUSTMENTS)
    assert route["link"] == "conflict" and route["adjustment_id"] == "local"
    assert "other" not in str(route)


@pytest.mark.parametrize("calibration", [{"id": "other"}, {"id": []}, {"factor": 1.35}, True])
def test_matching_process_and_header_cannot_fill_in_a_missing_route_reference(calibration):
    result = saved()
    result["estimates"][0]["calibration"] = calibration
    route, = _calibrated_routes(result, ADJUSTMENTS)
    assert route["link"] == "unresolved" and route["adjustment_id"] is None
    assert "other" not in str(route) and "1.35" not in str(route)


def test_summary_without_route_and_measured_range_both_need_review_but_unused_overlay_does_not():
    no_change = overlay(BASE, {"fdm": {"cost": 2}}, calibration_id="local", applied_at=AT)
    assert _calibrated_routes(no_change, ADJUSTMENTS) == []
    result = saved()
    estimate = result["estimates"][0]
    del estimate["calibration"]
    estimate["confidence"] = {"method": "measured-residual"}
    routes = _calibrated_routes(result, ADJUSTMENTS)
    assert [r["link"] for r in routes] == ["measured", "summary_only"]
    assert all(r["adjustment_id"] is None for r in routes)


@pytest.mark.asyncio
async def test_undo_removes_only_the_current_hold_and_preserves_the_decision_blocker(monkeypatch):
    application = SimpleNamespace(
        ulid="local", org_id="shop", status="applied", applied_at=datetime.fromisoformat(AT),
        undone_at=None, factors=FACTORS, basis={},
    )
    price = SimpleNamespace(ulid="saved", engine_version="test", stale_at=None, result_json=saved())
    monkeypatch.setattr(calibration_service, "history", AsyncMock(return_value=[application]))
    monkeypatch.setattr(supplier_impact, "inspect_calibration", AsyncMock(return_value=(None, "absent")))
    monkeypatch.setattr(supplier_impact, "scoped_fits", AsyncMock(return_value=[]))
    monkeypatch.setattr(supplier_impact, "_pdf_counts", lambda _: {})
    db = AsyncMock()
    db.execute.return_value = []
    db.scalars.return_value = [price]

    async def read(status):
        report = await supplier_impact.impact(db, SimpleNamespace(org_id="shop"))
        assert "unverified_decision_lineage" in report["promotion_blockers"]
        assert ("unverified_shop_adjustment" in report["promotion_blockers"]) == (status == "held")
        assert not report["validated"]
        legacy = report["legacy"]
        trace, = legacy["shop_adjustments"]
        assert trace["status"] == status and trace["factors"] == {}
        decision, = legacy["decisions"]
        assert decision["impact"] == "unknown" and not decision["quarantined"]
        route, = decision["calibrated_routes"]
        assert route["adjustment_id"] == trace["id"] == "local"
        assert "cost_factor" not in route and "factor" not in route
        return legacy["fingerprint"]

    before = await read("held")
    application.status = "undone"
    assert await read("undone") != before
    assert price.result_json == saved()
