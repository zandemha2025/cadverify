"""A buyer can inspect exactly what will leave the organization and compare only complete offers."""
from datetime import timedelta

import pytest

from src.services.usage_access import now
from tests.test_supplier_evidence_pg import OFFER, client, invite, plant, pytestmark, receipt, success  # noqa: F401


def scoped(**changes):
    return {**OFFER, "lead_basis": "business days", "terms": "EXW", "scope": {
        "process": "cnc_3axis", "quantity": 250, "revision": "B",
        "valid_until": (now().date() + timedelta(days=7)).isoformat(),
        "charges": {"setup": "50.25", "inspection": "20", "tax": "3.5", "freight": "0",
                    "tooling": "100", "minimum": "0"}, **changes}}


async def test_recipient_preview_creates_no_access_and_must_match(plant):
    w = plant
    prior = await invite(w, "alfa")
    spec = {**w["alfa_spec"], "previous_id": prior, "permissions": ["preview", "reply"]}
    async with client(w, "buyer") as buyer, client(w, "alfa") as supplier:
        preview = success(await buyer.post("/invitations/preview", json=spec))
        assert [x["id"] for x in success(await supplier.get("/inbox"))["invitations"]] == [prior]
        assert "estimate" not in preview["parts"][0] and not preview["parts"][0]["cad"]
        assert "approvals" not in str(preview) and "snapshot" not in str(preview)
        bound = {**spec, "preview_digest": preview["manifest_sha256"]}
        changed = {**bound, "permissions": ["preview", "reply", "price"]}
        assert (await buyer.post("/invitations", json=changed)).status_code == 409
        assert success(await supplier.get(f"/inbox/{prior}"))
        current = success(await buyer.post("/invitations", json=bound))
        assert success(await buyer.post("/invitations", json=bound)) == current
        got = success(await supplier.get("/inbox/" + current["id"]))
        assert got["parts"] == preview["parts"]
        assert all(got["invitation"][k] == v for k, v in preview["invitation"].items())
        assert got["invitation"]["manifest_sha256"] == preview["manifest_sha256"]
        assert (await supplier.post(f"/inbox/{prior}/offers", json=OFFER)).status_code == 404


async def test_matching_bids_keep_line_charges_distinct_and_separate_currencies(plant):
    w = plant
    a, b = await invite(w, "alfa"), await invite(w, "bravo")
    url = "/comparison/" + w["usage_id"]
    async with client(w, "buyer") as buyer, client(w, "alfa") as first, client(w, "bravo") as second:
        # A personal supplier session has no current buyer organization.
        assert (await first.get(url)).status_code == 403
        async with client(w, "buyer2") as colleague:
            assert (await colleague.get(url)).status_code == 404
        result = success(await buyer.get(url))
        assert len(result["excluded"]) == 2 and not result["groups"]
        offer = success(await first.post(f"/inbox/{a}/offers", json=scoped()))
        other = success(await second.post(f"/inbox/{b}/offers", json={**scoped(), "amount": "11.123456"}))
        group, = success(await buyer.get(url))["groups"]
        assert [r["offer"]["id"] for r in group["bids"]] == [other["id"], offer["id"]]
        assert [r["total"] for r in group["bids"]] == ["2954.614000", "3361.25"]
        correction = {**scoped(), "previous_id": other["id"], "currency": "SAR", "idempotency_key": "correct"}
        success(await second.post(f"/inbox/{b}/offers", json=correction))
        assert {g["currency"] for g in success(await buyer.get(url))["groups"]} == {"SAR", "USD"}
        success(await buyer.delete("/contacts/" + w["bravo_contact"]))
        result = success(await buyer.get(url))
        assert len(result["groups"]) == 1 and len(result["excluded"]) == 1
        assert result["excluded"][0]["invitation"]["id"] == b


@pytest.mark.parametrize("change", [{"quantity": 251}, {"revision": "C"}, {"process": "cnc_5axis"},
                                    {"charges": None}, {"valid_until": "2001-01-01"}])
async def test_incomparable_price_never_ranks_or_enters_receipts(plant, change):
    w = plant
    a = await invite(w, "alfa")
    async with client(w, "buyer") as buyer, client(w, "alfa") as supplier:
        bid = success(await supplier.post(f"/inbox/{a}/offers", json=scoped(**change)))
        result = success(await buyer.get("/comparison/" + w["usage_id"]))
        assert not result["groups"] and result["excluded"][0]["reasons"]
        row = receipt(w, supplier_group="alfa", offer_id=bid["id"], amount=bid["amount"],
                      lead_basis=bid["lead_basis"], lead_days=bid["lead_days"],
                      charges=scoped()["scope"]["charges"], valid_until=scoped()["scope"]["valid_until"])
        assert success(await buyer.post("/imports/preview", json={"rows": [row]}))["rows"][0]["status"] == "rejected"


async def test_receipt_protects_per_piece_basis_charges_and_expiry(plant):
    w = plant
    a = await invite(w, "alfa")
    async with client(w, "buyer") as buyer, client(w, "alfa") as supplier:
        bid = success(await supplier.post(f"/inbox/{a}/offers", json=scoped()))
        row = receipt(w, supplier_group="alfa", offer_id=bid["id"], amount=bid["amount"],
                      lead_basis=bid["lead_basis"], lead_days=bid["lead_days"],
                      charges=bid["scope"]["charges"], valid_until=bid["scope"]["valid_until"])
        invalid = [dict(row, reference="unit", unit="per_100"),
                   dict(row, reference="inspection", charges={**row["charges"], "inspection": "0"}),
                   dict(row, reference="late", valid_until=(now().date() + timedelta(days=8)).isoformat())]
        dry = success(await buyer.post("/imports/preview", json={"rows": [row, *invalid]}))
        assert [r["status"] for r in dry["rows"]] == ["ready", "rejected", "rejected", "rejected"]
