"""Expiry checks never grant access. A held release must close and tell its own owner once."""
import asyncio
import os
from datetime import timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import select, update

from src.api import notifications, tenant_controls
from src.auth.rate_limit import limiter
from src.db.engine import get_session_factory
from src.db.models import Membership, Notification, User
from src.services import supplier_inbox, usage_access, usage_reviews, usage_service
from src.services.usage_access import now
from tests.test_tenant_controls_pg import ROOT, put
from tests.test_supplier_access_lifecycle_pg import RIGHTS, denied
from tests.test_supplier_evidence_pg import client, command, ctx, invite, plant, success  # noqa: F401

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires disposable PostgreSQL")]


def attach(w):
    w["app"].state.limiter = limiter
    w["app"].include_router(notifications.router, prefix="/notifications")


async def mailbox(w, who="buyer"):
    async with client(w, who) as account:
        return success(await account.get("/notifications"))["notifications"]


async def test_facility_revocation_closes_every_supplier_path_and_alerts_only_owner(plant):
    w = plant
    attach(w)
    key = await invite(w, "alfa", rights=RIGHTS)
    assert not await mailbox(w)
    async with client(w, "buyer") as buyer, client(w, "alfa") as supplier:
        url = "/contacts/" + w["alfa_contact"]
        for _ in range(2):
            assert (await buyer.delete(url)).status_code == 200
        await denied(supplier, key)
    alerts = await mailbox(w)
    assert len(alerts) == 1 and alerts[0]["source_id"] == w["usage_id"]
    assert "facility" in alerts[0]["body"].lower()
    assert not await mailbox(w, "engineering")


async def test_replacement_closes_open_invitation_and_notifies_owner(plant):
    w = plant
    attach(w)
    key = await invite(w, "alfa", rights=RIGHTS)
    async with get_session_factory()() as db:
        current = await usage_reviews.make_decision(db, ctx(w, "buyer"), w["usage_id"], command(
            rerun=True, expected_decision_id=w["decision_id"]))
        assert current["status"] == "blocked"
        await db.commit()
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer:
        await denied(supplier, key)
        assert success(await buyer.get("/invitations"))["invitations"][0]["status"] == "held"
    alerts = await mailbox(w)
    assert len(alerts) == 1 and alerts[0]["source_id"] == w["usage_id"]


@pytest.mark.parametrize("loss", ["approval", "reviewer_role", "invitation", "authority", "delivery_role", "recipient_identity"])
async def test_clock_or_authority_loss_notifies_once_without_supplier_traffic(plant, monkeypatch, loss):
    w = plant
    attach(w)
    if loss == "approval":
        async with get_session_factory()() as db:
            item = await usage_reviews.detail(db, ctx(w, "engineering"), w["usage_id"])
            latest = next(r for r in item["decision"]["reviews"] if r["seat"] == "engineering")
            await usage_reviews.review(db, ctx(w, "engineering"), w["usage_id"], w["decision_id"],
                command(seat="engineering", action="approve", snapshot_hash=w["snapshot_hash"],
                        expected_grant_id=latest["grant_id"], expected_review_id=latest["id"],
                        exception_scope="One internal fixture", valid_until=(now()+timedelta(minutes=15)).isoformat()))
            await db.commit()
    key = await invite(w, "alfa", rights=RIGHTS)
    assert not await mailbox(w)
    if loss == "recipient_identity":
        async with get_session_factory()() as db:
            await db.execute(update(User).where(User.id == w["alfa"]).values(full_name="Another person"))
            await db.commit()
    if loss == "delivery_role":
        from src.db.usages import UsageGrant
        async with get_session_factory()() as db:
            await db.execute(update(UsageGrant).where(UsageGrant.org_id == w["org"],
                             UsageGrant.action == "release").values(expires_at=now()+timedelta(minutes=5)))
            await db.commit()
    if loss == "reviewer_role":
        async with get_session_factory()() as db:
            await db.execute(update(Membership).where(Membership.org_id == w["org"],
                             Membership.user_id == w["quality"]).values(org_role="viewer"))
            await db.commit()
    moment = now() + timedelta(days={"invitation": 6, "authority": 21}.get(loss, 0), minutes=20)
    for module in (usage_reviews, supplier_inbox, usage_access):
        monkeypatch.setattr(module, "now", lambda: moment)
    from src.jobs.release_tasks import sweep_release_alerts

    checks = await asyncio.gather(*(sweep_release_alerts({}, limit=1) for _ in range(2)))
    assert sum(row["checked"] for row in checks) == 1
    assert sum(row["alerted"] for row in checks) == 1
    first = await mailbox(w)
    assert len(first) == 1 and first[0]["source_id"] == w["usage_id"]
    assert not await mailbox(w, "quality")
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer:
        await denied(supplier, key)
        entries = success(await buyer.get("/invitations"))["invitations"]
        if loss in {"authority", "delivery_role"}:
            assert entries == []
        else:
            assert entries[0]["status"] in {"expired", "held"}
    moment += timedelta(hours=1)
    repeated = await sweep_release_alerts({}, limit=1)
    assert repeated["checked"] == 1 and not repeated["alerted"]
    async with get_session_factory()() as db:
        records = list(await db.scalars(select(Notification).filter_by(org_id=w["org"], source_id=w["usage_id"])))
        assert len(records) == 1


async def configure(w, rules):
    w["app"].state.limiter = limiter
    w["app"].include_router(tenant_controls.router, prefix=ROOT)
    async with client(w, "buyer") as account:
        saved = await put(account, 0, {"legal_owner_id": w["buyer"], "review": rules})
        assert saved["version"] == 1


@pytest.mark.parametrize("rules", [{"max_delegation_days": 1}, {"separate_grantor": True},
                                    {"admin_seats": ["engineering"]}])
async def test_temporary_delegation_and_grantor_cannot_bypass_stricter_review_policy(plant, rules):
    w = plant
    buyer = ctx(w, "buyer")
    await configure(w, rules)
    async with get_session_factory()() as db:
        priced = await usage_reviews.make_decision(db, buyer, w["usage_id"], command(
            rerun=True, expected_decision_id=w["decision_id"]))
        with pytest.raises(HTTPException) as refused:
            await usage_reviews.review(db, ctx(w, "engineering"), w["usage_id"], priced["id"],
                command(seat="engineering", action="approve", snapshot_hash=priced["snapshot_hash"]))
        assert refused.value.status_code == 403


async def test_previous_editor_cannot_release_when_policy_requires_independence(plant):
    w = plant
    uid = w["usage_id"]
    owner = ctx(w, "buyer")
    other = ctx(w, "buyer2")
    await configure(w, {"separate_releaser": True})
    async with get_session_factory()() as db:
        for right in ("read", "write", "release"):
            await usage_service.grant_action(db, owner, uid, command(action=right, user_id=w["buyer2"]))
        await usage_service.edit_usage(db, other, uid, command(requirements={"annual_volume": 4}))
        await usage_service.edit_usage(db, owner, uid, command(expected_version=2, requirements={"annual_volume": 5}))
        current = await usage_reviews.make_decision(db, owner, uid, command(expected_version=3, rerun=True))
        for seat in usage_access.SEATS:
            current = await usage_reviews.review(db, ctx(w, seat), uid, current["id"],
                command(seat=seat, action="approve", expected_version=3, snapshot_hash=current["snapshot_hash"]))
        assert current["release_ready"]
        with pytest.raises(HTTPException) as refused:
            await usage_reviews.require_release(db, other, uid, current["id"], current["snapshot_hash"])
        assert refused.value.status_code == 403


@pytest.mark.parametrize("drift", ["program", "delegation"])
async def test_legacy_record_drift_cannot_reassign_a_signed_scope_or_seat(plant, drift):
    from src.db.usages import PartUsage, UsageReview

    w = plant
    key = await invite(w, "alfa", rights=RIGHTS)
    async with get_session_factory()() as db:
        if drift == "program":
            await db.execute(update(PartUsage).filter_by(org_id=w["org"], id=w["usage_id"]).values(
                program="Different program"))
        else:
            grant = await db.scalar(select(UsageReview.grant_id).filter_by(
                org_id=w["org"], decision_id=w["decision_id"], seat="quality"))
            await db.execute(update(UsageReview).filter_by(
                org_id=w["org"], decision_id=w["decision_id"], seat="engineering").values(grant_id=grant))
        await db.commit()
    async with get_session_factory()() as db:
        with pytest.raises(HTTPException) as exc:
            await usage_reviews.require_release(
                db, ctx(w, "buyer"), w["usage_id"], w["decision_id"], w["snapshot_hash"])
        assert exc.value.status_code == 409
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer:
        await denied(supplier, key)
        assert success(await buyer.get("/invitations"))["invitations"][0]["status"] == "held"


async def test_overlapping_seat_assignments_do_not_allow_two_signatures_by_one_reviewer(plant):
    w = plant
    async with get_session_factory()() as db:
        grant = await usage_service.grant_action(db, ctx(w, "buyer"), w["usage_id"], command(
            action="quality", user_id=w["engineering"], expires_at=(now() + timedelta(days=2)).isoformat()))
        item = await usage_reviews.detail(db, ctx(w, "engineering"), w["usage_id"])
        latest = next(r for r in item["decision"]["reviews"] if r["seat"] == "quality")
        with pytest.raises(HTTPException, match="403"):
            await usage_reviews.review(db, ctx(w, "engineering"), w["usage_id"], w["decision_id"],
                command(seat="quality", action="approve", snapshot_hash=w["snapshot_hash"],
                        expected_grant_id=grant["id"], expected_review_id=latest["id"]))
