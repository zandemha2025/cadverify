"""Signed-in supplier permissions after changes and while a ZIP is already rendering."""
import asyncio
import os
from datetime import timedelta
from threading import Event

import pytest
from sqlalchemy import select

from src.db.engine import get_session_factory
from src.db.supplier_evidence import SupplierContact, SupplierTransfer
from src.db.usages import UsageGrant
from src.services import supplier_inbox, usage_service
from src.services.usage_access import now
from tests.test_supplier_evidence_pg import OFFER, client, command, ctx, invite, plant, success  # noqa: F401

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.environ.get("DATABASE_URL", "").startswith("postgresql"), reason="Requires migrated PostgreSQL")]

RIGHTS = ["preview", "zip", "cad", "reply", "price"]


async def denied(account, key):
    url = f"/inbox/{key}"
    assert success(await account.get("/inbox"))["invitations"] == []
    for suffix in ("", "/cad/1", "/download.zip"):
        assert (await account.get(url + suffix)).status_code == 404
    assert (await account.post(url + "/offers", json=OFFER)).status_code == 404
    body = {"action": "question", "message": "Simulated timing", "idempotency_key": "denial"}
    assert (await account.post(url + "/actions", json=body)).status_code == 404


@pytest.mark.parametrize("change", ["facility", "quality", "issuer"])
async def test_expired_facility_or_reassigned_authority_closes_every_recipient_action(plant, change, monkeypatch):  # noqa: F811
    w = plant
    key = await invite(w, "alfa", rights=RIGHTS)
    async with client(w, "alfa") as recipient, client(w, "bravo") as other:
        assert (await recipient.get(f"/inbox/{key}")).status_code == 200
        await denied(other, key)
        async with get_session_factory()() as db, db.begin():
            if change == "facility":
                approval = await db.scalar(select(SupplierContact).filter_by(id=w["alfa_contact"]))
                deadline = approval.expires_at
                async with client(w, "buyer") as buyer:
                    invalid = {**w["alfa_spec"], "expires_at": (deadline + timedelta(seconds=1)).isoformat()}
                    assert (await buyer.post("/invitations/preview", json=invalid)).status_code == 404
                    monkeypatch.setattr(supplier_inbox, "now", lambda: deadline)
                    assert success(await buyer.get("/contacts"))["contacts"] == []
                    assert (await buyer.post("/invitations/preview", json=invalid)).status_code == 404
            else:
                action = "quality" if change == "quality" else "release"
                grant = await db.scalar(select(UsageGrant).filter_by(
                    org_id=w["org"], usage_id=w["usage_id"], action=action))
                buyer = ctx(w, "buyer")
                await usage_service.grant_action(db, buyer, w["usage_id"], command(), revoke_id=grant.id)
                for right in ("read", action):
                    await usage_service.grant_action(db, buyer, w["usage_id"], command(
                        action=right, user_id=w["buyer2"], expires_at=(now() + timedelta(days=7)).isoformat()))
        await denied(recipient, key)
        async with get_session_factory()() as db:
            outcomes = list(await db.scalars(select(SupplierTransfer.outcome).filter_by(invitation_id=key)))
            assert "released" not in outcomes


async def test_inflight_export_finishes_before_revocation_and_no_new_release_follows(plant, monkeypatch):  # noqa: F811
    w = plant
    key = await invite(w, "alfa", rights=RIGHTS)
    render = supplier_inbox._archive
    preparing = Event()
    proceed = Event()
    revoke_started = asyncio.Event()
    revoke = supplier_inbox.revoke

    def pause(*args):
        preparing.set()
        assert proceed.wait(15)
        return render(*args)

    async def track(*args, **kwargs):
        revoke_started.set()
        return await revoke(*args, **kwargs)

    monkeypatch.setattr(supplier_inbox, "_archive", pause)
    monkeypatch.setattr(supplier_inbox, "revoke", track)
    async with client(w, "alfa") as recipient, client(w, "buyer") as buyer:
        export = asyncio.create_task(recipient.get(f"/inbox/{key}/download.zip"))
        assert await asyncio.to_thread(preparing.wait, 10)
        try:
            stop = asyncio.create_task(buyer.delete(f"/invitations/{key}"))
            await asyncio.wait_for(revoke_started.wait(), 10)
            assert not stop.done()
        finally:
            proceed.set()
        archive, confirmation = await asyncio.wait_for(asyncio.gather(export, stop), 20)
        assert archive.status_code == confirmation.status_code == 200
        assert archive.content.startswith(b"PK")
        await denied(recipient, key)
        async with get_session_factory()() as db:
            history = list(await db.scalars(select(SupplierTransfer).filter_by(invitation_id=key)
                                            .order_by(SupplierTransfer.created_at, SupplierTransfer.id)))
            assert [e.outcome for e in history if e.outcome in ("released", "revoked")] == ["released", "revoked"]
            assert sum(e.outcome == "denied" for e in history) >= 5


async def test_one_geometry_two_sites_distinct_packets_and_scoped_withdrawal(plant, monkeypatch):
    import io
    import json
    from zipfile import ZipFile

    from src.services import usage_reviews
    from src.services.usage_access import SEATS
    from tests.test_supplier_evidence_pg import review

    w = plant
    rights = ["preview", "reply", "zip", "price"]
    first = await invite(w, "alfa", rights=rights)
    west = dict(w)
    buyer = ctx(w, "buyer")

    async def scoped_price(session, actor, item, inputs):
        assert inputs["quantity"] == 100 and item["site"] == "Site-02"
        return {"estimates": [{"process": inputs["process"], "quantity": 100, "unit_cost_usd": 88.7,
                               "dfm_ready": True}]}

    monkeypatch.setattr(usage_reviews, "_price", scoped_price)
    async with get_session_factory()() as db:
        uid = await usage_service.create_usage(db, buyer, command(
            mesh_hash=w["cad"], site="Site-02", duty="fixture", variant="small", program="pilot", occurrence="1",
            design=dict(source="fixture", part_number="ASSEMBLY-1", revision="B", iteration="1", units="mm",
                        configuration="default", representation="stl", lifecycle="released", evidence="fixture"),
            requirements=dict(quantity=100, process="cnc_3axis", material="aluminum", tolerance_class="precision",
                              valid_to=(now() + timedelta(days=15)).isoformat(),
                              part_specs={"inspection": ["fai_as9102"]})))
        west["usage_id"] = uid
        for name, actions in [("buyer", ["release"]), *[(seat, ["read", seat]) for seat in SEATS]]:
            for action in actions:
                await usage_service.grant_action(db, buyer, uid, command(
                    action=action, user_id=w[name], expires_at=(now() + timedelta(days=18)).isoformat()))
        saved = await usage_reviews.make_decision(db, buyer, uid, command(rerun=True))
        west.update(decision_id=saved["id"], snapshot_hash=saved["snapshot_hash"])
        for seat in SEATS:
            saved = await review(db, west, seat, "approve")
        assert saved["release_ready"]
        await db.commit()
    second = await invite(west, "bravo", rights=rights)
    async with client(w, "alfa") as alfa, client(w, "bravo") as bravo:
        async def packet(person, identifier):
            reply = await person.get(f"/inbox/{identifier}/download.zip")
            assert reply.status_code == 200
            with ZipFile(io.BytesIO(reply.content)) as z:
                return json.loads(z.read("request.json"))["part"]

        east, changed = await packet(alfa, first), await packet(bravo, second)
        assert east["quantity"] == 250 and east["estimate"]["unit_cost_usd"] == 193.18
        assert changed["quantity"] == 100 and changed["estimate"]["unit_cost_usd"] == 88.7
        assert changed["specs"]["inspection"] == ["fai_as9102"] and not east["specs"]
        assert (await bravo.get(f"/inbox/{first}/download.zip")).status_code == 404
        async with get_session_factory()() as db:
            await usage_service.edit_usage(db, buyer, uid, command(requirements={"quantity": 90}))
            await db.commit()
        assert (await bravo.get(f"/inbox/{second}/download.zip")).status_code == 404
        assert (await bravo.post(f"/inbox/{second}/offers", json=OFFER)).status_code == 404
        assert await packet(alfa, first) == east
        assert (await alfa.post(f"/inbox/{first}/offers", json=OFFER)).status_code == 200
