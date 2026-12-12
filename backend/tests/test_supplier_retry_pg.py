"""Requests are durable across late acknowledgements and stale tabs."""
import asyncio
from datetime import timedelta

import pytest

from src.services import supplier_inbox
from src.services.usage_access import now
from tests.test_supplier_access_lifecycle_pg import denied
from tests.test_supplier_evidence_pg import OFFER, client, invite, plant, pytestmark, success  # noqa: F401


@pytest.mark.parametrize("action", ["decline", "withdraw"])
async def test_terminal_action_can_recover_only_its_own_acknowledgement(plant, action, monkeypatch):
    w = plant
    key = await invite(w, "alfa")
    url = f"/inbox/{key}"
    msg = {"action": action, "message": "At capacity", "idempotency_key": "close-1"}
    async with client(w, "alfa") as supplier, client(w, "bravo") as other, client(w, "buyer") as buyer:
        if action == "withdraw":
            success(await supplier.post(url + "/offers", json=OFFER))
        first, second = await asyncio.gather(*(supplier.post(url + "/actions", json=msg) for _ in range(2)))
        assert success(first) == success(second)
        await denied(supplier, key)
        events = success(await buyer.get(f"/invitations/{key}"))["actions"]
        assert len(events) == 1 and events[0]["id"] == first.json()["id"]
        for account, body in ((other, msg), (supplier, {**msg, "message": "changed"}),
                              (supplier, {**msg, "expected_offer_id": None}),
                              (supplier, {**msg, "idempotency_key": "different"})):
            assert (await account.post(url + "/actions", json=body)).status_code == 404
        expired = now() + timedelta(days=12)
        with monkeypatch.context() as patch:
            patch.setattr(supplier_inbox, "now", lambda: expired)
            assert (await supplier.post(url + "/actions", json=msg)).status_code == 404
        success(await buyer.delete(f"/invitations/{key}"))
        assert (await supplier.post(url + "/actions", json=msg)).status_code == 404


@pytest.mark.parametrize("action", ["withdraw", "dispute"])
async def test_late_or_legacy_action_cannot_target_a_correction(plant, action):
    w = plant
    key = await invite(w, "alfa")
    bids = f"/inbox/{key}/offers"
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer:
        account, url = ((supplier, f"/inbox/{key}/actions") if action == "withdraw" else
                        (buyer, f"/invitations/{key}/actions"))
        first = success(await supplier.post(bids, json=OFFER))
        second = success(await supplier.post(bids, json={**OFFER, "amount": "19", "previous_id": first["id"],
                                                       "idempotency_key": "correction"}))
        msg = {"action": action, "message": "Check scope", "idempotency_key": "opened-on-old-bid"}
        for extra in ({}, {"expected_offer_id": first["id"]}, {"expected_offer_id": None}):
            result = await account.post(url, json={**msg, **extra})
            assert result.status_code == 409
        visible = success(await buyer.get(f"/invitations/{key}"))
        assert visible["invitation"]["status"] == "quoted" and visible["actions"] == []
        target = {**msg, "expected_offer_id": second["id"]}
        event = success(await account.post(url, json=target))
        assert event["expected_offer_id"] == second["id"]
        assert success(await account.post(url, json=target)) == event


async def test_already_replaced_request_cannot_duplicate_the_active_recipient_or_offer_preview(plant):
    w = plant
    first = await invite(w, "alfa")
    spec = {**w["alfa_spec"], "previous_id": first, "permissions": ["preview"]}
    async with client(w, "buyer") as buyer:
        second = success(await buyer.post("/invitations", json=spec))
        assert success(await buyer.post("/invitations", json=spec)) == second
        prior = success(await buyer.get(f"/invitations/{first}"))["invitation"]
        assert prior["status"] == "superseded"
        changed = {**spec, "permissions": ["preview", "zip"]}
        assert (await buyer.post("/invitations/preview", json=changed)).status_code == 409
        assert (await buyer.post("/invitations", json=changed)).status_code == 409
        assert len(success(await buyer.get("/invitations"))["invitations"]) == 2


async def test_renewal_of_older_revoked_request_cannot_fork_an_active_invitation(plant):
    w = plant
    first = await invite(w, "alfa")
    async with client(w, "buyer") as buyer, client(w, "alfa") as supplier:
        success(await buyer.delete(f"/invitations/{first}"))
        active = success(await buyer.post("/invitations", json={**w["alfa_spec"], "permissions": ["preview"]}))
        renewal = {**w["alfa_spec"], "previous_id": first, "permissions": ["preview", "reply"]}
        assert (await buyer.post("/invitations/preview", json=renewal)).status_code == 409
        assert (await buyer.post("/invitations", json=renewal)).status_code == 409
        visible = success(await supplier.get("/inbox"))["invitations"]
        assert [r["id"] for r in visible] == [active["id"]]
        next_request = success(await buyer.post("/invitations", json={**renewal, "previous_id": active["id"]}))
        visible = success(await supplier.get("/inbox"))["invitations"]
        assert [r["id"] for r in visible] == [next_request["id"]]


async def test_concurrent_renewal_and_new_issue_cannot_fork_an_active_invitation(plant):
    w = plant
    first = await invite(w, "alfa")
    async with client(w, "buyer") as buyer, client(w, "alfa") as supplier:
        success(await buyer.delete(f"/invitations/{first}"))
        fresh = {**w["alfa_spec"], "permissions": ["preview"]}
        renewal = {**w["alfa_spec"], "previous_id": first, "permissions": ["preview", "reply"]}
        attempts = await asyncio.gather(*(buyer.post("/invitations", json=data) for data in (fresh, renewal)))
        assert sorted(r.status_code for r in attempts) == [200, 409]
        assert len(success(await supplier.get("/inbox"))["invitations"]) == 1
