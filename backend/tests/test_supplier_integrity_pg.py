"""Controlled comparison must preserve approval, observation basis and study separation."""

import os
from datetime import timedelta

import pytest

from src.services.supplier_receipts import Receipt, parse_csv
from src.services.usage_access import now
from tests.test_supplier_evidence_pg import client, plant, receipt, success  # noqa: F401

pg = pytest.mark.skipif(not os.environ.get("DATABASE_URL", "").startswith("postgresql"),
                        reason="Needs disposable migrated PostgreSQL")


def test_duplicate_json_keys_never_select_a_price_inside_csv():
    from fastapi import HTTPException

    raw = b'fx\r\n"{""usd_rate"":""1"",""usd_rate"":""2"",""source"":""demo"",""as_of"":""2026-01-01""}"\r\n'
    with pytest.raises(HTTPException) as refused:
        parse_csv(raw)
    assert refused.value.status_code == 422


def test_receipt_price_basis_and_exchange_authority_cannot_be_assumed():
    w = dict(usage_id="A", decision_id="D", snapshot_hash="2" * 64, cad="3" * 64)
    line = receipt(w, kind="receipt", quantity_received=250, quantity_accepted=245)
    prior = (now().date() - timedelta(days=90)).isoformat()
    fx = {"usd_rate": "1.25", "source": "Synthetic period", "as_of": prior}
    for changes in (
        {"quantity_received": 245},
        {"quantity_received": 275, "quantity_accepted": 260},
        {"currency": "CAD", "fx": fx},
        {"currency": "CAD", "fx": dict(fx, valid_through=prior)},
    ):
        with pytest.raises(ValueError):
            Receipt.model_validate(line | changes).check_observation()
    for conversion in (dict(fx, as_of=line["quoted_at"]), dict(fx, valid_through=line["quoted_at"])):
        record = Receipt.model_validate(dict(line, currency="CAD", fx=conversion))
        record.check_observation()
        assert record.price() == record.lot() * record.rate() / 245


async def stage(buyer, line):
    batch = success(await buyer.post("/imports/preview", json={"rows": [line]}))
    return success(await buyer.post(f"/imports/{batch['id']}/commit"))["rows"][0]["evidence_id"]


async def accept(buyer, reviewer, line):
    saved = await stage(buyer, line)
    path = f"/register/{saved}/review"
    success(await reviewer.post(path, json={"decision": "accepted", "reason": "Synthetic local check"}))
    return saved


@pytest.mark.asyncio
@pg
@pytest.mark.parametrize("invalidate", ["withdrawal", "evaluation"])
async def test_private_fit_never_republishes_ineligible_input_or_reuses_evaluation(plant, invalidate):  # noqa: F811
    w = plant
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer:
        row = receipt(w, kind="actual", quantity_accepted=250, purposes=["training"], amount="151.25")
        saved = await accept(buyer, reviewer, row)
        request = dict(evidence_ids=[saved], reason="Synthetic comparison")
        fit = success(await buyer.post("/fits", json=request))
        assert fit["inputs"][0]["actual"] == "151.25"
        if invalidate == "withdrawal":
            success(await reviewer.post(f"/register/{saved}/review", json={
                "decision": "withdrawn", "reason": "Training permission withdrawn"}))
        else:
            sample = dict(row, split="evaluation", purposes=["comparison"], drawing_sha256="4" * 64,
                          source_doc_sha256="5" * 64)
            await stage(buyer, dict(sample, reference="exercise-1", kind="test"))
            assert success(await buyer.get(f"/fits/{fit['id']}"))["status"] == "pending"
            reserved = await accept(buyer, reviewer, dict(sample, reference="blind-1"))
            assert (await buyer.post("/fits", json=request)).status_code == 409
            success(await reviewer.post(f"/register/{reserved}/review", json={
                "decision": "withdrawn", "reason": "The evaluation result was already visible"}))
        assert (await buyer.post("/fits", json=request)).status_code == 409
        held = success(await buyer.get(f"/fits/{fit['id']}"))
        assert held["status"] == "quarantined" and held["inputs"] == [] and held["factor"] is None
        assert success(await buyer.get("/impact"))["fits"][0]["inputs"] == []
        assert success(await reviewer.get("/fits"))["fits"][0]["inputs"] == []
        closed = success(await reviewer.post(f"/fits/{fit['id']}/review", json={
            "decision": "rollback", "reason": "Remove private comparison", "fingerprint": fit["fingerprint"]}))
        assert closed["status"] == "rolled_back" and closed["inputs"] == []


@pytest.mark.parametrize("key", ["supplier_group", "permission_ref", "terms", "material", "spec_revision"])
def test_observed_receipts_require_specific_provenance(key):
    w = dict(usage_id="A", decision_id="D", snapshot_hash="2" * 64, cad="3" * 64)
    line = receipt(w, **{key: "Unknown"})
    with pytest.raises(ValueError):
        Receipt.model_validate(line).check_observation()
    Receipt.model_validate(dict(line, kind="test")).check_observation()


def test_daily_fx_roundtrip_preserves_original_receipt_for_idempotence():
    w = dict(usage_id="A", decision_id="D", snapshot_hash="2" * 64, cad="3" * 64)
    conversion = {"usd_rate": "0.75", "source": "Illustrative spot", "as_of": now().date().isoformat()}
    line = Receipt.model_validate(receipt(w, currency="CAD", fx=conversion))
    assert line.model_dump(mode="json")["fx"] == conversion


@pytest.mark.asyncio
@pg
@pytest.mark.parametrize("plant", ["weldment"], indirect=True)
async def test_buyer_worksheet_cannot_stand_in_for_an_independent_estimate(plant):  # noqa: F811
    w = plant
    job = receipt(w, kind="actual", process="weldment_fab", material_class="steel", material="A36",
                  quantity=10, quantity_accepted=10, amount="21", purposes=["training", "comparison"],
                  weldment={**w["fab"], **w["costs"], "material": "11"})
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer:
        key = await accept(buyer, reviewer, job)
        report = success(await buyer.get("/report"))
        assert report["lots"][0]["basis"] == "buyer_declared_usd_per_assembly"
        refused = await buyer.post("/fits", json={"evidence_ids": [key], "reason": "Synthetic study"})
        assert refused.status_code == 409 and "worksheet" in refused.json()["detail"]
        assert success(await buyer.get("/fits"))["fits"] == []
