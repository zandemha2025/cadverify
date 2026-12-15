"""Focused regression for the History -> analysis detail browser contract."""
import asyncio
from datetime import datetime, timezone
from inspect import unwrap
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from src.api.history import (
    _serialize_analysis_detail,
    _serialize_analysis_summary,
    get_analysis,
)


def _analysis():
    return SimpleNamespace(
        ulid="01ANALYSIS",
        org_id="org-history",
        mesh_hash="mesh-history",
        filename="cube.step",
        file_type="step",
        verdict="issues",
        face_count=120,
        duration_ms=42.5,
        created_at=datetime(2026, 7, 13, 1, 2, 3, tzinfo=timezone.utc),
        result_json={
            "filename": "cube.step",
            "file_type": "step",
            "overall_verdict": "issues",
            "best_process": "cnc_3axis",
            "geometry": {"bounding_box_mm": [20, 15, 10]},
            "universal_issues": [{"code": "U1"}],
            "process_scores": [{"process": "cnc_3axis", "issues": []}],
        },
        is_public=False,
        share_short_id=None,
    )


def _decision():
    return SimpleNamespace(
        ulid="01DECISION",
        filename="cube.step",
        make_now_process="cnc_3axis",
        approval_status="unreviewed",
        created_at=datetime(2026, 7, 13, 1, 3, 4, tzinfo=timezone.utc),
    )


def test_history_summary_matches_fields_consumed_by_browser_table():
    row = _serialize_analysis_summary(_analysis())

    assert row["id"] == row["ulid"] == "01ANALYSIS"
    assert row["verdict"] == row["overall_verdict"] == "issues"
    assert row["duration_ms"] == row["analysis_time_ms"] == 42.5
    assert row["process_count"] == 1


def test_analysis_detail_preserves_result_and_links_exact_cost_decision():
    detail = _serialize_analysis_detail(_analysis(), [_decision()])

    assert detail["id"] == detail["ulid"] == "01ANALYSIS"
    assert detail["result"] == detail["result_json"]
    assert detail["result_json"]["geometry"]["bounding_box_mm"] == [20, 15, 10]
    assert detail["decision_links"] == [
        {
            "id": "01DECISION",
            "url": "/cost-decisions/01DECISION",
            "filename": "cube.step",
            "make_now_process": "cnc_3axis",
            "approval_status": "unreviewed",
            "created_at": "2026-07-13T01:03:04+00:00",
        }
    ]


def test_analysis_links_flag_only_previous_approvals_without_copying_private_terms():
    current, old, changed = _decision(), _decision(), _decision()
    for record in current, old, changed:
        record.approval_status = "approved"
        record.approval_note = "Private"
    old.ulid = "PREVIOUS"
    old.stale_at = datetime(2025, 1, 1, tzinfo=timezone.utc)
    old.stale_reason = "part_specs_changed"
    changed.ulid = "SUPPLIER"
    changed.user_disposition = "supplier"
    changed.disposition_basis = {"supplier": True, "quantity": 50, "usd_each": 0.004}
    current.stale_at = datetime(2099, 1, 1, tzinfo=timezone.utc)
    result = _serialize_analysis_detail(_analysis(), [current, old, changed], {"SUPPLIER"})
    links = result["decision_links"]
    assert [row["approval_status"] for row in links] == ["approved"] * 3
    assert [row.get("is_stale", False) for row in links] == [False, True, False]
    assert [row.get("supplier_basis_changed", False) for row in links] == [False, False, True]
    assert all("approval_note" not in row and "disposition_basis" not in row for row in links)


def test_analysis_checks_one_page_of_signed_choices_against_the_current_price():
    analysis = _analysis()
    previous, latest = _decision(), _decision()
    latest.ulid = "01LATEST"
    for decision, amount in ((previous, 0.004), (latest, 0.05)):
        decision.org_id = analysis.org_id
        decision.mesh_hash = analysis.mesh_hash
        decision.user_disposition = "supplier"
        decision.approval_status = "approved"
        decision.disposition_basis = {
            "supplier": True, "quantity": 50, "usd_each": amount, "price_source": "you",
        }
    header, page, prices = Mock(), Mock(), Mock()
    header.scalar_one_or_none.return_value = analysis
    page.scalars.return_value.all.return_value = [latest, previous]
    prices.all.return_value = [(analysis.mesh_hash, {"usd_each": 0.05, "source": "you"})]
    session = Mock(execute=AsyncMock(side_effect=[header, page, prices]))
    result = asyncio.run(unwrap(get_analysis)(analysis.ulid, None, None, SimpleNamespace(user_id=1), session))
    assert session.execute.await_count == 3
    assert [r.get("supplier_basis_changed", False) for r in result["decision_links"]] == [False, True]
