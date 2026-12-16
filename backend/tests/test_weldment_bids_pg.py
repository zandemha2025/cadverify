"""Approved assemblies, named fabricators and independent price reviewers on disposable PostgreSQL."""
from decimal import Decimal

import pytest
from src.db.engine import get_session_factory
from src.db.supplier_evidence import SupplierInvitation, SupplierReply
from src.services import supplier_inbox as inbox

from tests.test_buyer_comparison_pg import scoped
from tests.test_supplier_evidence_pg import (
    client,
    invite,
    plant,  # noqa: F401
    pytestmark,
    receipt,
    success,
)

pytestmark = [*pytestmark, pytest.mark.parametrize("plant", ["weldment"], indirect=True)]
SUPPLIED = {"material": "11.123456", "cutting": "2", "fit_up": "1", "joining": "3", "consumables": "1",
            "finishing": "0", "inspection_cost": "1", "overhead": "2"}
PRICE = "21.123456"


def bid(fingerprint, **changes) -> dict:
    return dict(scoped(process="weldment_fab", quantity=10, fabrication={
        "manifest_sha256": fingerprint, "breakdown": SUPPLIED}), amount=PRICE, **changes)


def observation(w, recorded, **costs):
    scope = recorded.get("scope") or {}
    return receipt(w, supplier_group="alfa", amount=recorded["amount"], offer_id=recorded["id"],
                   lead_basis=recorded["lead_basis"], lead_days=recorded["lead_days"],
                   charges=scope.get("charges"), valid_until=scoped()["scope"]["valid_until"],
                   process="weldment_fab", material_class="steel", material="A36",
                   quantity=10, weldment={**w["fab"], **SUPPLIED, **costs})


async def test_grade_in_preview_and_received_copy_keeps_the_buyer_worksheet_private(plant):  # noqa: F811
    w = plant
    previous = await invite(w, "alfa")
    spec = {**w["alfa_spec"], "permissions": ["preview", "reply"], "previous_id": previous}
    async with client(w, "buyer") as buyer, client(w, "alfa") as supplier:
        preview = success(await buyer.post("/invitations/preview", json=spec))
        part, = preview["parts"]
        assert part["fabrication"] == {
            "members": 4, "joints": 4, "shop_process": w["fab"]["shop_process"], "inspection": "FAI", "grade": "A36"}
        bound = {**spec, "preview_digest": preview["manifest_sha256"]}
        request = success(await buyer.post("/invitations", json=bound))
        received = success(await supplier.get("/inbox/" + request["id"]))
        assert received["parts"] == preview["parts"]
        assert received["invitation"]["manifest_sha256"] == preview["manifest_sha256"]
        assert not part["cad"] and "estimate" not in part
        assert all(k not in str(received) for k in ("snapshot_hash", "breakdown", "approvals", w["cad"]))


async def test_material_only_bid_cannot_supply_a_complete_assembly_price(plant):  # noqa: F811
    w = plant
    invitation = await invite(w, "alfa")
    path = "/inbox/" + invitation
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer:
        material = dict(scoped(process="weldment_fab", quantity=10), amount="11.123456")
        response = await supplier.post(path + "/offers", json=material)
        assert response.status_code == 422, "A material-only price was accepted"
        assert (await supplier.post(path + "/offers", json={**material, "scope": None})).status_code == 422
        detail = success(await supplier.get(path))
        assert detail["offers"] == []
        entry = bid(detail["invitation"]["manifest_sha256"])
        scope = entry["scope"]
        for change in ({"revision": "E"}, {"quantity": 100}, {"process": "saw_cut"}):
            wrong = dict(entry, scope={**scope, **change})
            response = await supplier.post(path + "/offers", json=wrong)
            assert response.status_code == 422, "A different assembly scope was accepted"
        response = await supplier.post(path + "/offers", json=bid("0" * 64))
        assert response.status_code == 422, "A different manifest was accepted"
        response = await supplier.post(path + "/offers", json={**entry, "amount": "21.123457"})
        assert response.status_code == 422, "A one-millionth price difference was accepted"
        for costs in (dict(SUPPLIED, joining="0", cutting="5"),
                      {key: value for key, value in SUPPLIED.items() if key != "overhead"}):
            wrong = dict(entry, scope={**scope, "fabrication": {**scope["fabrication"], "breakdown": costs}})
            assert (await supplier.post(path + "/offers", json=wrong)).status_code == 422
        assert success(await supplier.get(path))["offers"] == []
        assert not success(await buyer.get("/comparison/" + w["usage_id"]))["groups"]


async def test_receipt_requires_exact_operations_even_when_two_prices_have_the_same_total(plant):  # noqa: F811
    w = plant
    invitation = await invite(w, "alfa")
    path = "/inbox/" + invitation
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer, client(w, "purchasing") as reviewer:
        manifest = success(await supplier.get(path))["invitation"]["manifest_sha256"]
        entry = bid(manifest)
        submitted = success(await supplier.post(path + "/offers", json=entry))
        assert success(await supplier.post(path + "/offers", json=entry)) == submitted
        assert submitted["scope"]["fabrication"]["breakdown"] == SUPPLIED
        group, = success(await buyer.get("/comparison/" + w["usage_id"]))["groups"]
        assert group["bids"][0]["total"] == "384.984560"
        changed = observation(w, submitted, cutting="1", fit_up="2")
        matched = observation(w, submitted, cutting="2.000000")
        batch = success(await buyer.post("/imports/preview", json={"rows": [
            {**changed, "reference": "moved"}, matched]}))
        statuses = [item["status"] for item in batch["rows"]]
        assert statuses == ["rejected", "ready"], "Two operation splits were treated as equal"
        assert "operation" in batch["rows"][0]["errors"][0].lower()
        created = success(await buyer.post("/imports/" + batch["id"] + "/commit"))
        saved = created["rows"][1]["evidence_id"]
        accepted = success(await reviewer.post("/register/" + saved + "/review", json={
            "decision": "accepted", "reason": "Checked exact fixture breakdown"}))
        assert accepted["eligible"] and Decimal(accepted["price"]) == Decimal(PRICE)
        revised = {**entry, "previous_id": submitted["id"], "idempotency_key": "new"}
        revised["scope"]["fabrication"]["breakdown"] = dict(SUPPLIED, fit_up="2", cutting="1")
        corrected = success(await supplier.post(path + "/offers", json=revised))
        assert corrected["version"] == 2
        stale, = success(await buyer.get("/register"))["records"]
        assert not stale["eligible"], "A corrected price stayed eligible"
        old = observation(w, corrected, fit_up="2", cutting="1")
        old["reference"] = "Corrected"
        staged = success(await buyer.post("/imports/preview", json={"rows": [old]}))
        assert staged["rows"][0]["status"] == "ready"
        replacement = {**w["alfa_spec"], "previous_id": invitation}
        new = success(await buyer.post("/invitations", json=replacement))
        assert (await supplier.post("/inbox/" + new["id"] + "/offers", json=entry)).status_code == 422
        saved_after = success(await buyer.post("/imports/" + staged["id"] + "/commit"))
        assert saved_after["rows"][0]["status"] == "rejected"
        assert len(success(await buyer.get("/register"))["records"]) == 1
        assert not success(await buyer.get("/comparison/" + w["usage_id"]))["groups"]


async def test_correction_after_preview_rejects_the_previous_bid_at_commit(plant):  # noqa: F811
    w = plant
    path = "/inbox/" + await invite(w, "alfa")
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer:
        manifest = success(await supplier.get(path))["invitation"]["manifest_sha256"]
        first = success(await supplier.post(path + "/offers", json=bid(manifest)))
        draft = success(await buyer.post("/imports/preview", json={"rows": [observation(w, first)]}))
        assert draft["rows"][0]["status"] == "ready"
        changed = bid(manifest, previous_id=first["id"], idempotency_key="correction")
        changed["scope"]["fabrication"]["breakdown"] = dict(SUPPLIED, cutting="1", fit_up="2")
        corrected = success(await supplier.post(path + "/offers", json=changed))
        assert corrected["version"] == 2 and corrected["amount"] == first["amount"]
        committed = success(await buyer.post("/imports/" + draft["id"] + "/commit"))
        assert committed["rows"][0]["status"] == "rejected"
        assert success(await buyer.get("/register"))["records"] == []


@pytest.mark.parametrize("with_scope", [False, True])
async def test_historical_bid_stays_readable_and_retryable_but_cannot_rank_or_verify(
    plant, monkeypatch, with_scope,  # noqa: F811
):
    w = plant
    project = inbox._scope

    async def earlier(*args, **kwargs):
        values = await project(*args, **kwargs)
        values["part"]["fabrication"].pop("grade", None)
        return values

    with monkeypatch.context() as old:
        old.setattr(inbox, "_scope", earlier)
        invitation = await invite(w, "alfa")
    previous = dict(scoped(process="weldment_fab", quantity=10), amount=PRICE, previous_id=None)
    retry_key = previous.pop("idempotency_key")
    if not with_scope:
        del previous["scope"]
    async with get_session_factory()() as db:
        row = await db.get(SupplierInvitation, invitation)
        assert row
        original = row.manifest_sha256
        row.state = "quoted"
        db.add(SupplierReply(org_id=w["org"], actor_id=w["alfa"], invitation_id=invitation,
                             retry_key=retry_key, version=1, body=previous))
        await db.commit()
    path = "/inbox/" + invitation
    async with client(w, "buyer") as buyer, client(w, "alfa") as supplier:
        detail = success(await supplier.get(path))
        recorded, = detail["offers"]
        assert detail["invitation"]["manifest_sha256"] == original
        assert "grade" not in detail["parts"][0]["fabrication"]
        assert success(await supplier.post(path + "/offers", json={
            **previous, "idempotency_key": retry_key})) == recorded
        correction = bid(original, idempotency_key="correct", previous_id=recorded["id"])
        response = await supplier.post(path + "/offers", json=correction)
        assert response.status_code == 422, "An ungraded request accepted a correction"
        quote = observation(w, recorded)
        draft = success(await buyer.post("/imports/preview", json={"rows": [quote]}))
        assert draft["rows"][0]["status"] == "rejected" and "grade" in draft["rows"][0]["errors"][0].lower()
        summary = success(await buyer.get("/comparison/" + w["usage_id"]))
        assert not summary["groups"] and "grade" in summary["excluded"][0]["reasons"][0].lower()
        renewal = success(await buyer.post("/invitations", json={**w["alfa_spec"], "previous_id": invitation}))
        updated = success(await supplier.get("/inbox/" + renewal["id"]))
        assert updated["parts"][0]["fabrication"]["grade"] == "A36" and not updated["offers"]
        assert success(await buyer.get("/invitations/" + invitation))["offers"] == [recorded]
