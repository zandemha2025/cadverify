"""A signature belongs to the supplier terms actually recorded."""
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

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


@pytest.mark.parametrize("source", ["you", "parts_list"])
async def test_saved_supplier_lot_survives_equivalent_repricing_and_rounds_once(saved, source):
    decision, ctx, db = saved
    ctx.buy_price = pcs.normalize_buy_price({"price_usd": 1.005, "per": 7}, source=source)
    unit = ctx.buy_price["usd_each"]
    terms = {"usd_each": unit, "source": source}
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=7, expected_supplier=terms)
    assert decision.disposition_basis == {
        "supplier": True, "quantity": 7, "usd_each": unit, "price_source": source,
        "lot": {"price_usd": 1.005, "per": 7}, "order_usd": "1.01",
    }
    await cd.approve_owned(db, "check", 9)
    ctx.buy_price.update(price_usd=2.01, per=14)
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=7, expected_supplier=terms)
    assert decision.approval_status == "approved"
    assert decision.disposition_basis["lot"] == {"price_usd": 1.005, "per": 7}
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=14, expected_supplier=terms)
    assert decision.approval_status == "unreviewed"
    assert decision.disposition_basis["order_usd"] == "2.01"
    assert decision.disposition_basis["lot"] == {"price_usd": 2.01, "per": 14}


async def test_supplier_lot_is_never_invented_or_backfilled(saved):
    decision, ctx, db = saved
    ctx.buy_price = {"price_usd": 0.4, "per": 100, "usd_each": 0.004, "source": "you"}
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=100, note="Keep")
    db.commit.assert_not_awaited()
    assert "lot" not in decision.disposition_basis
    decision.user_disposition = None
    ctx.annual_volume = None
    unknown = await cd._supplier_basis(db, decision, None)
    assert unknown["lot"] == {"price_usd": 0.4, "per": 100} and "order_usd" not in unknown
    for per in (1, 99):
        ctx.buy_price["per"] = per
        assert await cd._supplier_basis(db, decision, 100) == decision.disposition_basis


async def test_first_supplier_recording_can_use_declared_volume(saved):
    decision, _, db = saved
    decision.user_disposition = None
    decision.disposition_basis = None
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier")
    assert decision.disposition_basis == {"supplier": True, "quantity": 200, "usd_each": 0.05, "price_source": "you"}


@pytest.mark.parametrize("amount,source", [(0.05, "you"), (0.004, "parts_list"), (None, None)])
async def test_approval_does_not_move_a_signature_to_new_supplier_terms(saved, amount, source):
    decision, ctx, db = saved
    ctx.buy_price = {"usd_each": amount, "source": source} if amount else None
    original = (decision.approved_at, decision.approved_by_user_id, decision.approval_note)
    with pytest.raises(HTTPException) as exc:
        await cd.approve_owned(db, "check", 9, note="Change review")
    assert exc.value.status_code == 409 and exc.value.detail["code"] == "supplier_basis_changed"
    assert (decision.approved_at, decision.approved_by_user_id, decision.approval_note) == original
    db.commit.assert_not_awaited()

    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=100)
    assert decision.approval_status == "unreviewed"
    assert decision.disposition_basis["usd_each"] == amount
    await cd.approve_owned(db, "check", 9, note="Reviewed these terms")
    assert decision.approval_status == "approved" and decision.approved_by_user_id == 9
    assert decision.approval_note == "Reviewed these terms"


@pytest.mark.parametrize("basis", [None, {}, {"supplier": True}, {"supplier": True, "quantity": 100}])
async def test_missing_terms_cannot_be_signed_as_an_explicit_unpriced_choice(saved, basis):
    decision, ctx, db = saved
    ctx.buy_price = None
    decision.disposition_basis = basis
    with pytest.raises(HTTPException) as exc:
        await cd.approve_owned(db, "check", 9)
    assert exc.value.status_code == 409
    db.commit.assert_not_awaited()


async def test_approval_rechecks_the_locked_record_after_a_context_update(saved):
    decision, ctx, db = saved
    ctx.buy_price = {"usd_each": 0.004, "source": "you"}
    decision.stale_at = datetime(2026, 10, 2, tzinfo=timezone.utc)
    decision.stale_reason = "part_specs_changed"
    with pytest.raises(HTTPException) as exc:
        await cd.approve_owned(db, "check", 9)
    assert exc.value.status_code == 409 and exc.value.detail["code"] == "decision_stale"
    db.commit.assert_not_awaited()


async def test_record_detail_marks_a_previous_signature_without_expiring_the_engine_price(saved, monkeypatch):
    from src.api.cost_decisions import _signoff_fields
    from src.services import signoff_service as so

    decision, ctx, db = saved
    monkeypatch.setattr(so, "names_for", AsyncMock(return_value={8: "Reviewer"}))
    fields = await _signoff_fields(db, decision)
    assert fields["signoff"]["stale"] is True
    assert fields["supplier_basis_changed"] is True
    assert fields["signoff"]["stale_reason"] == "supplier_basis_changed"
    assert fields["signoff"]["by"] == "Reviewer"
    assert not cd.governance_fields(decision)["is_stale"]
    ctx.buy_price = {"usd_each": 0.004, "source": "you"}
    fields = await _signoff_fields(db, decision)
    assert not fields["supplier_basis_changed"] and not fields["signoff"]["stale"]


async def test_supplier_history_checks_each_price_on_a_page_with_one_context_read(saved):
    decision, _, db = saved
    other = CostDecision(
        ulid="other", org_id=decision.org_id, mesh_hash=decision.mesh_hash, user_disposition="supplier",
        disposition_basis={**decision.disposition_basis, "usd_each": 0.05},
    )
    unsigned = CostDecision(ulid="setup", org_id="shop", user_disposition="inhouse")
    assert await cd.changed_supplier_records(db, [unsigned]) == set()
    db.execute.assert_not_awaited()
    data = Mock()
    data.all.return_value = [(decision.mesh_hash, {"usd_each": 0.05, "source": "you"})]
    db.execute.return_value = data
    changed = await cd.changed_supplier_records(db, [decision, other, unsigned])
    assert changed == {"check"}
    for record in [decision, other, unsigned]:
        record.created_at = decision.approved_at
        listed = cd._list_item(record, supplier_changed=record.ulid in changed)
        assert ("supplier_basis_changed" in listed) == (record is decision)
    db.execute.assert_awaited_once()


@pytest.mark.parametrize("price,changed", [
    ({"usd_each": 0.004, "source": "you"}, False),
    ({"usd_each": 0.0049, "source": "you"}, True),
    ({"usd_each": 0.004, "source": "parts_list"}, True),
    (None, True),
])
async def test_private_exports_keep_signed_terms_but_flag_a_supplier_change(saved, monkeypatch, price, changed):
    import csv
    import io
    import json
    from inspect import unwrap

    from src.api.cost_decisions import export_cost_csv, export_cost_json
    from src.services import rate_card_basis

    decision, ctx, db = saved
    ctx.buy_price = price
    decision.filename = "plate.step"
    decision.result_json = {"estimates": [{
        "quantity": 100, "process": "cnc_3axis", "material": "AL", "unit_cost_usd": 1.5,
        "line_items": {"machine": 1.5}, "drivers": [],
    }]}
    fields = dict(decision_id=decision.ulid, request=None, user=SimpleNamespace(user_id=8), session=db)
    for stale in (False, True):
        rates = {"out_of_date": stale, "text": "Rates changed."}
        monkeypatch.setattr(rate_card_basis, "basis_for", AsyncMock(return_value={decision.ulid: rates}))
        reply = await unwrap(export_cost_json)(**fields, response=None)
        gov = json.loads(reply.body)["governance"]
        assert gov.get("supplier_basis_changed", False) is changed
        assert gov["disposition_basis"] == decision.disposition_basis
        assert gov["approval_status"] == "approved" and gov["is_stale"] is False
        reply = await unwrap(export_cost_csv)(**fields)
        row, = csv.DictReader(io.StringIO(reply.body.decode("utf-8-sig")))
        assert row["out_of_date"] == str(changed or stale)
        assert ("supplier price" in row["out_of_date_reason"].lower()) is changed
        assert ("Rates changed." in row["out_of_date_reason"]) is stale
        assert json.loads(row["disposition_basis"]) == decision.disposition_basis
        assert row["approval_status"] == "approved" and row["unit_cost_usd"] == "1.5"
    db.commit.assert_not_awaited()


async def test_private_pdf_cache_follows_supplier_review_and_recovers_the_original_after_restore(saved, monkeypatch):
    from src.services import cost_pdf_service as pdf, length_units, rate_card_basis, signoff_service

    decision, ctx, db = saved
    decision.filename = "plate.step"
    decision.file_type = "step"
    decision.created_at = decision.approved_at
    decision.result_json = {}
    found = Mock()
    found.scalar_one_or_none.return_value = decision
    db.execute.return_value = found
    monkeypatch.setattr(rate_card_basis, "basis_for", AsyncMock(return_value={}))
    monkeypatch.setattr(length_units, "length_unit_for", AsyncMock(return_value="mm"))
    monkeypatch.setattr(signoff_service, "names_for", AsyncMock(return_value={8: "Reviewer"}))
    cache = {}
    store = SimpleNamespace(exists=cache.__contains__, get=cache.__getitem__,
                            put=lambda key, value, **kwargs: cache.__setitem__(key, value))
    monkeypatch.setattr(pdf, "_pdf_store", lambda: store)
    render = AsyncMock(side_effect=lambda _, html: html.encode())
    monkeypatch.setattr(pdf, "generate_cost_pdf", render)

    async def read(price):
        ctx.buy_price = price
        raw, _ = await pdf.get_or_generate_cost_pdf(decision.ulid, 8, db)
        return raw.decode()

    price = {"usd_each": 0.004, "source": "you"}
    original = await read(price)
    changed = await read({"usd_each": 0.05, "source": "you"})
    assert changed != original and "Prior approval" in changed and "Out of date." in changed
    assert "Out of date." not in original and "Prior approval" not in original
    assert "Review the supplier price" in changed and "$0.05" not in changed
    assert all("100 parts" in page and "$0.004 each" in page and "entered manually" in page
               for page in (original, changed))
    assert await read(None) == changed
    assert await read(price) == original
    assert len(cache) == render.await_count == 2


@pytest.mark.parametrize("current", [
    None, {"usd_each": 0.0049, "source": "you"}, {"usd_each": 0.004, "source": "parts_list"},
])
async def test_recording_requires_the_supplier_terms_the_buyer_reviewed(saved, current):
    decision, ctx, db = saved
    before = cd.governance_fields(decision)
    ctx.buy_price = current
    with pytest.raises(HTTPException) as exc:
        await cd.set_disposition_owned(db, "check", 7, disposition="supplier", note="Revised", quantity=100,
                                       expected_supplier={"usd_each": 0.004, "source": "you"})
    assert exc.value.status_code == 409 and exc.value.detail["code"] == "supplier_price_changed"
    db.commit.assert_not_awaited()
    audit_service.emit_event.assert_not_awaited()
    assert cd.governance_fields(decision) == before

    reviewed = current or {"usd_each": None, "source": None}
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", note="Revised", quantity=100,
                                   expected_supplier=reviewed)
    assert decision.approval_status == "unreviewed"
    assert decision.disposition_basis["usd_each"] == reviewed["usd_each"]
    assert decision.disposition_basis["price_source"] == reviewed["source"]
    db.commit.assert_awaited_once()


async def test_an_unpriced_choice_does_not_pick_up_a_price_entered_in_another_tab(saved):
    decision, _, db = saved
    decision.user_disposition = None
    decision.disposition_basis = None
    with pytest.raises(HTTPException) as exc:
        await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=100,
                                       expected_supplier={"usd_each": None, "source": None})
    assert exc.value.status_code == 409 and exc.value.detail["code"] == "supplier_price_changed"
    assert decision.user_disposition is None and decision.disposition_basis is None
    db.commit.assert_not_awaited()


def _review(decision):
    fields = cd.governance_fields(decision)
    return {key: fields[key] for key in ("disposition_updated_at", "approved_at")}


@pytest.fixture
def reviewer(saved, monkeypatch):
    from inspect import unwrap

    from fastapi import Request

    from src.api import cost_decisions as routes
    from src.services import signoff_service

    decision, ctx, db = saved
    ctx.buy_price = {"usd_each": 0.004, "source": "you"}
    monkeypatch.setattr(routes, "_require_signoff_role", AsyncMock())
    monkeypatch.setattr(signoff_service, "names_for", AsyncMock(return_value={9: "Buyer"}))

    async def write(action, body, *, headers=("account", "workspace"), prefix="session"):
        request = Request({"type": "http", "headers": [
            (f"x-scalecad-{name}-id".encode(), b"shop" if name == "workspace" else b"9") for name in headers
        ]})
        user = SimpleNamespace(user_id=9, key_prefix=prefix)
        handler, model = {
            "approve": (routes.approve_cost_decision, routes.ApprovalBody),
            "reopen": (routes.reopen_cost_decision_approval, routes.ReviewBody),
            "record": (routes.set_cost_decision_disposition, routes.DispositionBody),
        }[action]
        return await unwrap(handler)(decision_id=decision.ulid, body=model(**body) if body is not None else None,
                                     request=request, response=None, session=db, user=user)

    return write


@pytest.mark.parametrize("action,method,body", [("approve", "POST", {"note": "OK"}), ("reopen", "DELETE", None)])
async def test_open_part_screen_receives_the_refresh_instruction(reviewer, action, method, body):
    import json

    from fastapi import Request
    from src.api.errors import structured_http_error_handler

    with pytest.raises(HTTPException) as exc:
        await reviewer(action, body)
    request = Request({"type": "http", "method": method, "path": "/api/v1/cost-decisions/check/approve", "headers": []})
    response = await structured_http_error_handler(request, exc.value)
    error = json.loads(response.body)
    assert response.status_code == 409 and error["code"] == "decision_review_required"
    assert error.get("detail") == error["message"]
    assert "Refresh" in error["detail"]


async def test_tab_open_before_update_cannot_approve_a_different_quantity(saved, reviewer):
    decision, _, db = saved
    assert decision.disposition_basis["quantity"] == 100
    viewed = _review(decision)
    await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=200, note="Keep")
    assert decision.disposition_basis["quantity"] == 200 and decision.approved_at is None
    db.commit.reset_mock()

    for body, reason in [({"note": "Approved"}, "decision_review_required"),
                         ({"expected_review": viewed}, "decision_changed")]:
        with pytest.raises(HTTPException) as exc:
            await reviewer("approve", body)
        assert exc.value.status_code == 409 and exc.value.detail["code"] == reason
        assert decision.approved_at is None
        db.commit.assert_not_awaited()

    refreshed = await reviewer("approve", {"expected_review": _review(decision)})
    assert refreshed["disposition_basis"]["quantity"] == 200 and refreshed["approved_at"]
    db.commit.assert_awaited_once()


@pytest.mark.parametrize("action,body", [
    ("record", {"disposition": None}),
    ("record", {"disposition": "supplier", "quantity": 200}),
    ("reopen", None),
    ("reopen", {"expected_review": None}),
])
async def test_old_tab_cannot_change_a_reviewed_order(saved, reviewer, action, body):
    decision, _, db = saved
    before = cd.governance_fields(decision)
    with pytest.raises(HTTPException) as exc:
        await reviewer(action, body)
    assert exc.value.status_code == 409 and exc.value.detail["code"] == "decision_review_required"
    assert "Refresh" in exc.value.detail["message"]
    assert cd.governance_fields(decision) == before
    db.commit.assert_not_awaited()


@pytest.mark.parametrize("prefix,headers", [("integration", ("workspace",)), ("session", ())])
async def test_other_clients_can_still_use_the_original_review_contract(reviewer, prefix, headers):
    reopened = await reviewer("reopen", None, prefix=prefix, headers=headers)
    assert reopened["approved_at"] is None
    approved = await reviewer("approve", {"note": "Checked"}, prefix=prefix, headers=headers)
    assert approved["approval_status"] == "approved" and approved["approval_note"] == "Checked"


@pytest.mark.parametrize("change", ["price", "source", "quantity", "note", "withdraw"])
async def test_a_signer_must_review_a_replacement_decision_even_at_the_same_price(saved, change):
    decision, ctx, db = saved
    decision.approval_status = "unreviewed"
    decision.approved_by_user_id = decision.approved_at = None
    decision.disposition_updated_at = datetime(2026, 1, 1, microsecond=101, tzinfo=timezone.utc)
    reviewed = _review(decision)
    if change != "price":
        ctx.buy_price = {"usd_each": 0.004, "source": "parts_list" if change == "source" else "you"}
    await cd.set_disposition_owned(db, "check", 7, disposition=None if change == "withdraw" else "supplier",
                                   quantity=500 if change == "quantity" else 100,
                                   note="Updated" if change == "note" else "Keep")
    actual = cd.governance_fields(decision)
    assert actual["disposition_updated_at"] != reviewed["disposition_updated_at"]
    db.commit.reset_mock()
    with pytest.raises(HTTPException) as exc:
        await cd.approve_owned(db, "check", 9, expected_review=reviewed)
    assert exc.value.status_code == 409 and exc.value.detail["code"] == "decision_changed"
    db.commit.assert_not_awaited()
    assert cd.governance_fields(decision) == actual
    if change != "withdraw":
        await cd.approve_owned(db, "check", 9, expected_review=_review(decision))
        assert decision.approved_by_user_id == 9


@pytest.mark.parametrize("action", ["sign", "reopen", "withdraw", "replace", "note"])
async def test_a_new_signature_survives_an_action_from_an_older_tab(saved, action):
    decision, ctx, db = saved
    ctx.buy_price = {"usd_each": 0.004, "source": "you"}
    reviewed = _review(decision)
    decision.approved_at = decision.approved_at.replace(microsecond=1)
    decision.approved_by_user_id = 10
    current = cd.governance_fields(decision)
    with pytest.raises(HTTPException) as exc:
        if action == "sign":
            await cd.approve_owned(db, "check", 9, expected_review=reviewed)
        elif action == "reopen":
            await cd.reopen_owned(db, "check", 9, expected_review=reviewed)
        else:
            await cd.set_disposition_owned(db, "check", 9, disposition=None if action == "withdraw" else "supplier",
                                           note="Updated", quantity=500 if action == "replace" else None,
                                           expected_review=reviewed)
    assert exc.value.status_code == 409 and exc.value.detail["code"] == "decision_changed"
    db.commit.assert_not_awaited()
    audit_service.emit_event.assert_not_awaited()
    assert cd.governance_fields(decision) == current


async def test_replaying_an_identical_choice_after_a_lost_reply_writes_only_once(saved):
    decision, _, db = saved
    reviewed = _review(decision)
    for _ in range(2):
        await cd.set_disposition_owned(db, "check", 7, disposition="supplier", quantity=50, note="Keep",
                                       expected_review=reviewed, expected_supplier={"usd_each": 0.05, "source": "you"})
    db.commit.assert_awaited_once()
    audit_service.emit_event.assert_awaited_once()


@pytest.mark.parametrize("action", ["reopen", "edit_note"])
async def test_changing_a_signed_review_retires_the_existing_record_link(saved, action):
    decision, _, db = saved
    decision.share_short_id = "open"
    decision.is_public = True
    decision.share_created_by = 14
    if action == "reopen":
        await cd.reopen_owned(db, "check", 7)
    else:
        await cd.set_disposition_owned(db, "check", 7, disposition="supplier", note="New internal note")
    assert decision.approval_status == "unreviewed"
    assert not decision.is_public and decision.share_short_id == "open"
    assert decision.share_revoked_at is not None


@pytest.mark.parametrize("action,status", [
    ("approve", "off"), ("sign_again", "off"), ("reopen", "off"),
    ("withdraw", "off"), ("note", "off"), ("retry", "active"),
    ("legacy", "active"), ("never_shared", None), ("expired", "expired"),
])
async def test_review_writes_return_the_saved_link_state_without_share_options(saved, monkeypatch, action, status):
    from inspect import unwrap

    from src.api import cost_decisions as api
    from src.services import share_links, signoff_service, supplier_links

    decision, ctx, db = saved
    ctx.buy_price = {"usd_each": 0.004, "source": "you"}
    monkeypatch.setattr(api, "_require_signoff_role", AsyncMock())
    monkeypatch.setattr(signoff_service, "names_for", AsyncMock(return_value={}))
    if action in ("approve", "legacy", "never_shared"):
        decision.approval_status = "unreviewed"
        decision.approved_at = decision.approved_by_user_id = None
    if action != "never_shared":
        options = {"note": "Supplier only", "request_v1": {"quantity": 100}}
        if action != "legacy":
            options["review_v1"] = supplier_links.review_stamp(decision)
        share_links.open_link(decision, 8, 7, "synthetic", shows=options)
    if action == "expired":
        decision.share_expires_at = datetime(2025, 1, 1, tzinfo=timezone.utc)
    prior = share_links.fields(decision)
    stamp = _review(decision)
    if action in ("withdraw", "note", "retry"):
        route = api.set_cost_decision_disposition
        body = api.DispositionBody(disposition=None if action == "withdraw" else "supplier",
                                   note="Edit" if action == "note" else "Keep", expected_review=stamp)
    elif action in ("reopen", "expired"):
        route, body = api.reopen_cost_decision_approval, api.ReviewBody(expected_review=stamp)
    else:
        route, body = api.approve_cost_decision, api.ApprovalBody(expected_review=stamp)
    reply = await unwrap(route)(decision_id="check", body=body, request=None, response=None,
                                session=db, user=SimpleNamespace(user_id=8))
    if action == "sign_again":
        assert reply["approved_at"] != stamp["approved_at"]
    expected = share_links.fields(decision)
    assert expected.pop("share_shows") == prior["share_shows"]
    assert expected["share_status"] == status
    if status == "off":
        assert not expected["is_public"] and expected["share_url"] is None
        assert expected["share_ended_at"] == decision.share_revoked_at.isoformat()
    else:
        assert expected == {k: v for k, v in prior.items() if k != "share_shows"}
    assert {k: v for k, v in reply.items() if k == "is_public" or k.startswith("share_")} == expected
    assert not {"request_v1", "review_v1", "note"} & reply.keys()


async def test_unknown_price_is_not_an_explicit_unpriced_choice(saved):
    decision, _, db = saved
    decision.disposition_basis.update(usd_each=None, price_source=None)
    rows = Mock()
    db.execute.return_value = rows
    for value in ["corrupt", [], False, 0]:
        rows.all.return_value = [(decision.mesh_hash, value)]
        assert await cd.changed_supplier_records(db, [decision]) == {"check"}
    rows.all.return_value = [(decision.mesh_hash, None)]
    assert await cd.changed_supplier_records(db, [decision]) == set()
