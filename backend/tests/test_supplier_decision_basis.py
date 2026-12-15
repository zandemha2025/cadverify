"""A signature belongs to the supplier terms actually recorded."""
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from src.db.models import CostDecision
from src.services import audit_service, cost_decision_service as cd, part_context_service as pcs

pytestmark = pytest.mark.asyncio


@pytest.fixture
def saved(monkeypatch):
    decision = CostDecision(
        ulid="check", org_id="shop", mesh_hash="f" * 64, user_disposition="supplier", disposition_note="Keep",
        approval_status="approved", approved_by_user_id=8, approved_at=datetime(2026, 10, 1, tzinfo=timezone.utc),
        disposition_basis={"supplier": True, "quantity": 100, "usd_each": 0.004, "price_source": "you"},
    )
    context = SimpleNamespace(buy_price={"usd_each": 0.05, "source": "you"}, annual_volume=200)
    monkeypatch.setattr(cd, "get_owned", AsyncMock(return_value=decision))
    monkeypatch.setattr(pcs, "get_context", AsyncMock(return_value=context))
    monkeypatch.setattr(audit_service, "emit_event", AsyncMock())
    return decision, context, AsyncMock()


@pytest.mark.parametrize("was,now", [(0.004, 0.05), (0.004, None), (None, 0.05), (None, None)])
async def test_retry_and_note_edit_preserve_the_earlier_supplier_terms(saved, was, now):
    decision, ctx, db = saved
    ctx.buy_price = {"usd_each": now, "source": "you"} if now else None
    decision.disposition_basis.update(usd_each=was, price_source="you" if was else None)
    original = decision.disposition_basis.copy()
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", note="Keep")
    assert decision.disposition_basis == original and decision.approval_status == "approved"
    db.commit.assert_not_awaited()
    audit_service.emit_event.assert_not_awaited()

    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", note="Updated note")
    assert decision.disposition_basis == original and decision.approval_status == "unreviewed"
    assert decision.approved_at is None and decision.approved_by_user_id is None
    assert decision.disposition_note == "Updated note"
    db.commit.assert_awaited_once()
    audit_service.emit_event.assert_awaited_once()
    event = audit_service.emit_event.await_args.kwargs["detail"]
    assert event["previous_basis"] == event["disposition_basis"] == original and event["approval_reopened"]


async def test_explicit_supplier_recording_takes_the_new_price_and_reopens_review(saved):
    decision, _, db = saved
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=100, note="Keep")
    assert decision.approval_status == "unreviewed"
    assert decision.disposition_basis == {"supplier": True, "quantity": 100, "usd_each": 0.05, "price_source": "you"}
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=100, note="Keep")
    db.commit.assert_awaited_once()
    audit_service.emit_event.assert_awaited_once()


async def test_first_supplier_recording_can_use_declared_volume(saved):
    decision, _, db = saved
    decision.user_disposition = None
    decision.disposition_basis = None
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier")
    assert decision.disposition_basis == {"supplier": True, "quantity": 200, "usd_each": 0.05, "price_source": "you"}
