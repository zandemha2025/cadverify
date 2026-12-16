"""Named delivery and evidence, with real PostgreSQL, signed sessions and synthetic prices."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import os
import zipfile
from datetime import timedelta
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete

from src.auth.dashboard_session import COOKIE_NAME, sign
from src.auth.rbac import OrgAuthContext
from src.db.engine import get_session_factory
from src.db.models import Membership, User
from src.services import usage_reviews, usage_service
from src.services.usage_access import SEATS, now
from tests.test_rfq_supplier_copy_pg import RESULT, SINGLE, _cleanup, _seed

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.environ.get("DATABASE_URL", "").startswith("postgresql"), reason="Requires migrated PostgreSQL")]


def command(**values):
    return {"command_id": uuid4().hex, "reason": "Synthetic workflow", "expected_version": 1, **values}


def ctx(w, name):
    return OrgAuthContext(user_id=w[name], role="analyst", api_key_id=0, key_prefix="session",
                          org_id=w["org"], org_role="admin" if name == "buyer" else "member", is_superadmin=False)


def client(w, name):
    cookies = {COOKIE_NAME: sign(w[name])} if name else {}
    return AsyncClient(transport=ASGITransport(app=w["app"]), base_url="http://t", cookies=cookies)


async def review(s, w, seat, action):
    return await usage_reviews.review(s, ctx(w, seat), w["usage_id"], w["decision_id"],
                                      command(seat=seat, action=action, snapshot_hash=w["snapshot_hash"]))


@pytest_asyncio.fixture
async def plant(tmp_path, monkeypatch, request):
    from src.api.supplier_evidence import router

    monkeypatch.setenv("SOURCE_ARTIFACT_BLOB_DIR", str(tmp_path / "kept"))
    monkeypatch.delenv("OBJECT_STORE_LOCAL_ROOT", raising=False)
    monkeypatch.delenv("OBJECT_STORE_BACKEND", raising=False)
    for key in ("DASHBOARD_SESSION_SECRET", "API_KEY_PEPPER"):
        monkeypatch.setenv(key, base64.b64encode(os.urandom(32)).decode())
    source = SINGLE
    weldment = getattr(request, "param", "") == "weldment"
    if weldment:
        from tests.part_type_cases import welded_frame

        source = welded_frame()
        monkeypatch.setattr("tests.test_rfq_supplier_copy_pg.SINGLE", source)
    w = await _seed()
    w["app"] = FastAPI()
    w["app"].include_router(router)
    names = [*SEATS, "buyer2", "alfa", "bravo"]
    w["buyer"] = w["user"]
    w["cad"] = hashlib.sha256(source).hexdigest()
    try:
        async def synthetic_price(*args):
            return RESULT

        requirements = dict(process="cnc_3axis", quantity=250, material="aluminum", tolerance_class="standard")
        if weldment:
            from src.services.supplier_inbox import digest

            components = dict(material="10", cutting="2", fit_up="1", joining="3", consumables="1",
                              finishing="0", inspection_cost="1", overhead="2")
            w["fab"] = dict(assembly_sha256=w["cad"], lot=10, shop_process="Declared assembly method",
                            inspection="FAI", breakdown_sha256=digest(components))
            w["costs"] = components
            requirements.update(process="weldment_fab", quantity=10, material="steel", grade="A36",
                                fabrication={**w["fab"], "breakdown": components})
        else:
            monkeypatch.setattr(usage_reviews, "_price", synthetic_price)
        async with get_session_factory()() as s:
            for name in names:
                email = f"{name}-{w['tag']}@example.com"
                user = User(email=email, email_lower=email, full_name=name.title(), auth_provider="password")
                s.add(user)
                await s.flush()
                w[name] = user.id
                if name in SEATS or name == "buyer2":
                    user.current_org_id = w["org"]
                    s.add(Membership(user_id=user.id, org_id=w["org"], org_role="member"))
            await s.flush()
            buyer = ctx(w, "buyer")
            w["usage_id"] = await usage_service.create_usage(s, buyer, command(
                mesh_hash=w["cad"], site="Site-01", duty="fixture", variant="small", program="pilot", occurrence="1",
                design=dict(source="fixture", part_number="ASSEMBLY-1", revision="B", iteration="1", units="mm",
                            configuration="default", representation="stl", lifecycle="released", evidence="fixture"),
                requirements=requirements))
            for name, actions in [("buyer", ["release"]), *[(seat, ["read", seat]) for seat in SEATS]]:
                for action in actions:
                    await usage_service.grant_action(s, buyer, w["usage_id"], command(
                        action=action, user_id=w[name], expires_at=(now() + timedelta(days=20)).isoformat()))
            decision = await usage_reviews.make_decision(s, buyer, w["usage_id"], command(rerun=True))
            w.update(decision_id=decision["id"], snapshot_hash=decision["snapshot_hash"])
            for seat in SEATS:
                decision = await review(s, w, seat, "approve")
            assert decision["release_ready"], decision
            await s.commit()
        yield w
    finally:
        await _cleanup(w)
        async with get_session_factory()() as s:
            await s.execute(delete(User).where(User.id.in_([w[n] for n in names if n in w])))
            await s.commit()


def success(response):
    assert response.status_code == 200, response.text
    return response.json()


async def invite(w, name, *, rights=None):
    async with client(w, "buyer") as buyer, client(w, name) as supplier:
        identity = success(await supplier.get("/identity"))
        contact = dict(email=f"{name}-{w['tag']}@example.com", facility_id="Shop-01", supplier_group=name,
                       verification_ref="fixture-check", proof=identity["proof"], contact_label="Quote desk",
                       expires_at=(now() + timedelta(days=30)).isoformat())
        assert (await buyer.post("/contacts", json={**contact, "proof": "0" * 64})).status_code == 422
        w[name + "_contact"] = success(await buyer.post("/contacts", json=contact))["id"]
        spec = dict(usage_id=w["usage_id"], usage_version=1, decision_id=w["decision_id"],
                    snapshot_hash=w["snapshot_hash"], recipient_id=w[name], facility_id="Shop-01",
                    supplier_group=name, expires_at=(now() + timedelta(days=5)).isoformat(),
                    permissions=rights or ["preview", "zip", "reply"])
        w[name + "_spec"] = spec
        invitation = success(await buyer.post("/invitations", json=spec))
        assert success(await buyer.post("/invitations", json=spec)) == invitation
        return invitation["id"]


OFFER = dict(line=1, amount="12.75", lead_days=10, currency="USD", idempotency_key="round1")


async def test_named_access_and_independent_revisions(plant):
    w = plant
    a, b = await invite(w, "alfa"), await invite(w, "bravo")
    path = f"/inbox/{a}"
    async with client(w, "alfa") as one, client(w, "bravo") as two, client(w, "buyer") as buyer:
        assert [x["id"] for x in success(await one.get("/inbox"))["invitations"]] == [a]
        assert len(success(await buyer.get("/contacts"))["contacts"]) == 2
        for url in (path, path + "/download.zip", path + "/cad/1"):
            assert (await two.get(url)).status_code == 404
        assert (await two.post(path + "/offers", json=OFFER)).status_code == 404
        assert (await one.get(path + "/cad/1")).status_code == 404
        assert "estimate" not in success(await one.get(path))["parts"][0]
        raw = await one.get(path + "/download.zip")
        assert raw.status_code == 200 and "no-store" in raw.headers["cache-control"]
        with zipfile.ZipFile(io.BytesIO(raw.content)) as z:
            assert set(z.namelist()) == {"request.json", "request.pdf"}
            assert z.read("request.pdf").startswith(b"%PDF")
            data = z.read("request.json")
            assert b"Shop-01" in data and b"Alfa" in data
            for field in (b"estimate", b"193.18", b"unit_cost_usd", b"actor", b"approvals", b"snapshot"):
                assert field not in data
        for amount in ("0", None, "NaN", -42):
            assert (await one.post(path + "/offers", json={**OFFER, "amount": amount})).status_code == 422
        x, y, z = [success(r) for r in await asyncio.gather(
            one.post(path + "/offers", json=OFFER), one.post(path + "/offers", json=OFFER),
            two.post(f"/inbox/{b}/offers", json=OFFER))]
        assert x == y and x["id"] != z["id"] and z["amount"] == x["amount"]
        assert (await one.post(path + "/offers", json={**OFFER, "amount": "1"})).status_code == 409
        question = dict(action="question", message="When?", idempotency_key="Q")
        success(await one.post(path + "/actions", json=question))
        success(await buyer.post(f"/invitations/{a}/actions", json={**question, "action": "dispute"}))
        assert success(await one.get(path))["invitation"]["status"] == "disputed"
        fix = {**OFFER, "amount": "10", "previous_id": x["id"], "idempotency_key": "correction"}
        assert success(await one.post(path + "/offers", json=fix))["version"] == 2
        assert [e["amount"] for e in success(await buyer.get(f"/invitations/{a}"))["offers"]] == ["12.75", "10"]
        assert success(await two.get(f"/inbox/{b}"))["offers"] == [z]
        success(await buyer.delete(f"/invitations/{a}"))
        assert (await one.post(path + "/offers", json=OFFER)).status_code == 404
        assert (await one.get(path + "/download.zip")).status_code == 404
        assert success(await buyer.get(f"/invitations/{a}/transfers"))["transfers"][0]["outcome"] == "denied"


async def test_approval_withdrawal_and_explicit_renewal(plant):
    w = plant
    original = await invite(w, "alfa", rights=["preview", "cad", "price", "zip", "reply"])
    path = f"/inbox/{original}"
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer, client(w, "buyer2") as unassigned:
        assert (await unassigned.get("/contacts")).status_code == 404
        assert (await unassigned.get(f"/invitations/{original}")).status_code == 404
        assert success(await supplier.get(path))["parts"][0]["estimate"]["unit_cost_usd"] == 193.18
        assert (await supplier.get(path + "/cad/1")).content == SINGLE
        zipped = await supplier.get(path + "/download.zip")
        with zipfile.ZipFile(io.BytesIO(zipped.content)) as z:
            assert z.read("part.stl") == SINGLE
        async with get_session_factory()() as s:
            await review(s, w, "quality", "withdraw")
            await s.commit()
        assert success(await supplier.get("/inbox"))["invitations"] == []
        for endpoint in ("", "/cad/1", "/download.zip"):
            assert (await supplier.get(path + endpoint)).status_code == 404
        assert (await supplier.post(path + "/offers", json=OFFER)).status_code == 404
        renewed = {**w["alfa_spec"], "previous_id": original, "permissions": ["preview"]}
        assert (await buyer.post("/invitations", json=renewed)).status_code == 409
        async with get_session_factory()() as s:
            await review(s, w, "quality", "approve")
            await s.commit()
        assert (await supplier.get(path)).status_code == 404
        new_id = success(await buyer.post("/invitations", json=renewed))["id"]
        assert new_id != original
        assert (await supplier.get(path)).status_code == 404
        new_path = f"/inbox/{new_id}"
        assert "estimate" not in success(await supplier.get(new_path))["parts"][0]
        assert (await supplier.post(new_path + "/offers", json=OFFER)).status_code == 404
        assert (await supplier.get(new_path + "/download.zip")).status_code == 404
        assert (await supplier.get(new_path + "/cad/1")).status_code == 404
        success(await buyer.delete("/contacts/" + w["alfa_contact"]))
        assert (await supplier.get(new_path)).status_code == 404


async def test_expiry_and_decline(plant, monkeypatch):
    from src.services import supplier_inbox

    w = plant
    one, two = await invite(w, "alfa"), await invite(w, "bravo")
    async with client(w, "alfa") as first, client(w, "bravo") as second, client(w, None) as anonymous:
        assert (await anonymous.get(f"/inbox/{one}")).status_code == 401
        success(await first.post(f"/inbox/{one}/actions", json=dict(
            action="decline", message="At capacity", idempotency_key="declined")))
        assert (await first.post(f"/inbox/{one}/offers", json=OFFER)).status_code == 404
        monkeypatch.setattr(supplier_inbox, "now", lambda: now() + timedelta(days=31))
        assert (await second.get(f"/inbox/{two}")).status_code == 404
        assert (await second.post(f"/inbox/{two}/offers", json=OFFER)).status_code == 404


def receipt(w, **fields):
    return {**dict(reference="vault-A1", kind="quote", usage_id=w["usage_id"], usage_version=1,
                   decision_id=w["decision_id"], snapshot_hash=w["snapshot_hash"], revision="B", cad_sha256=w["cad"],
                   drawing_sha256="a" * 64, spec_revision="S-1", process="cnc_3axis", material="6061",
                   material_class="aluminum", finish="none", inspection="FAI", site="Site-01",
                   supplier_group="Group1", quantity=250, unit="each", currency="USD", amount="180.00",
                   terms="EXW", quoted_at=now().date().isoformat(), source_doc_sha256="b" * 64,
                   permission_ref="synthetic fixture for mechanics only",
                   valid_until=(now() + timedelta(days=30)).date().isoformat(),
                   purposes=["comparison", "planning"], split="development"), **fields}


async def test_staging_permission_replay_and_withdrawal(plant):
    import csv

    from src.services.supplier_evidence import query_planning_evidence

    w = plant
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer, client(w, "buyer2") as stranger:
        headers = (await buyer.get("/imports/template.csv")).text.strip().split(",")
        stream = io.StringIO()
        writer = csv.DictWriter(stream, fieldnames=headers)
        writer.writeheader()
        writer.writerow(receipt(w, purposes="comparison|planning"))
        writer.writerow(receipt(w, purposes="comparison", amount="", reference="missing"))
        csv_body = stream.getvalue().encode()
        dry = success(await buyer.post("/imports/csv", content=csv_body, headers={"Content-Type": "text/csv"}))
        assert [line["status"] for line in dry["rows"]] == ["ready", "rejected"]
        assert success(await buyer.get("/register"))["records"] == []
        assert (await stranger.post(f"/imports/{dry['id']}/commit")).status_code == 404
        url = f"/imports/{dry['id']}/commit"
        committed = [success(r) for r in await asyncio.gather(buyer.post(url), buyer.post(url))]
        assert committed[0] == committed[1]
        assert committed[0]["counts"]["imported"] == 1
        row, = success(await buyer.get("/register"))["records"]
        assert row["status"] == "pending" and not row["eligible"]
        assert success(await stranger.get("/register"))["records"] == []
        assert success(await buyer.post("/imports/preview", json={"rows": [receipt(w)]}))["rows"][0]["status"] == "duplicate"
        conflict = success(await buyer.post("/imports/preview", json={"rows": [receipt(w, amount="9.99")]}))
        assert conflict["rows"][0]["status"] == "conflict"
        review_url = f"/register/{row['id']}/review"
        approval = {"decision": "accepted", "reason": "Simulated independent inspection"}
        assert (await buyer.post(review_url, json=approval)).status_code == 403
        assert success(await reviewer.post(review_url, json=approval))["eligible"]
        async with get_session_factory()() as s:
            item, = await query_planning_evidence(s, w["org"], w["usage_id"], 1)
            assert item["id"] == row["id"] and float(item["price"]) == 180
        report = success(await reviewer.get("/report"))
        assert report["validated"] is False and report["metrics"]["quote"]["count"] == 1
        success(await reviewer.post(review_url, json={**approval, "decision": "withdrawn"}))
        async with get_session_factory()() as s:
            assert await query_planning_evidence(s, w["org"], w["usage_id"], 1) == []
        assert not success(await buyer.get("/register"))["records"][0]["eligible"]


async def test_staging_must_exclude_unknowns_and_holdouts(plant):
    w = plant
    invalid = [{"material": ""}, {"currency": "EUR"}, {"unit": None}, {"quantity": True}, {"purposes": []},
               {"process": "injection_molding"}, {"permission_ref": ""}, {"revision": "C"},
               {"valid_until": (now().date() - timedelta(days=1)).isoformat()}, {"split": "holdout"},
               {"supplier_group": ""}, {"amount": "0"}, {"amount": "NaN"}, {"usage_version": 2},
               {"kind": "invoice"}, {"split": "evaluation", "purposes": ["training"]}]
    rows = [receipt(w, reference=f"invalid-{i}", **bad) for i, bad in enumerate(invalid)]
    async with client(w, "buyer") as buyer:
        dry = success(await buyer.post("/imports/preview", json={"rows": rows}))
        assert all(r["status"] == "rejected" and r["errors"] for r in dry["rows"])
        assert success(await buyer.post(f"/imports/{dry['id']}/commit"))["counts"]["imported"] == 0
        assert success(await buyer.get("/register"))["records"] == []


async def test_expiry_during_archive_preparation_denies_release(plant, monkeypatch):
    from src.services import supplier_inbox

    w = plant
    identifier = await invite(w, "alfa")
    render = supplier_inbox._archive
    rendered = []

    def expires_during_render(*args):
        pdf = render(*args)
        rendered.append(True)
        monkeypatch.setattr(supplier_inbox, "now", lambda: now() + timedelta(days=6))
        return pdf

    monkeypatch.setattr(supplier_inbox, "_archive", expires_during_render)
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer:
        response = await supplier.get(f"/inbox/{identifier}/download.zip")
        assert rendered and response.status_code == 404
        events = success(await buyer.get(f"/invitations/{identifier}/transfers"))["transfers"]
        assert events[0]["outcome"] == "denied" and not any(e["outcome"] == "released" for e in events)


async def test_legacy_write_cannot_bypass_a_controlled_revision(plant):
    from src.services.groundtruth_service import ingest_record

    async with get_session_factory()() as s:
        with pytest.raises(ValueError, match="scoped receipt"):
            await ingest_record(s, plant["org"], plant["buyer"], dict(
                part_id="fixture.stl", evidence_sha256=plant["cad"], process="cnc_3axis",
                quantity=250, source_type="actual", material_class="aluminum", actual_unit_cost_usd=10))


@pytest.mark.parametrize("plant", ["weldment"], indirect=True)
async def test_fabrication_requires_the_exact_signed_assembly_and_complete_job(plant):
    w = plant
    invitation = await invite(w, "alfa")
    async with client(w, "alfa") as recipient, client(w, "buyer") as buyer, client(w, "purchasing") as reviewer:
        part = success(await recipient.get(f"/inbox/{invitation}"))["parts"][0]
        assert part["fabrication"]["members"] == 4 and part["fabrication"]["joints"] == 4
        assert "estimate" not in part and "breakdown" not in part["fabrication"]
        strict = receipt(w, kind="actual", process="weldment_fab", material_class="steel", material="A36",
                         quantity=10, quantity_accepted=10, amount="20", weldment={**w["fab"], **w["costs"]})
        partial = {**strict, "reference": "partial", "weldment": {**strict["weldment"], "joining": "0"}}
        other = {**strict, "reference": "other", "weldment": {**strict["weldment"], "assembly_sha256": "0" * 64}}
        dry = success(await buyer.post("/imports/preview", json={"rows": [strict, partial, other]}))
        assert [r["status"] for r in dry["rows"]] == ["ready", "rejected", "rejected"], dry
        batch = success(await buyer.post(f"/imports/{dry['id']}/commit"))
        line = batch["rows"][0]["evidence_id"]
        record = success(await reviewer.post(f"/register/{line}/review", json={
            "decision": "accepted", "reason": "Synthetic comparison matches the approved assembly"}))
        assert record["eligible"] and record["price"] == "20"
        assert success(await reviewer.get("/report"))["metrics"]["actual"]["median_absolute"] == 0


async def test_private_fit_recomputation_withdrawal_and_rollback(plant):
    w = plant
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer, client(w, "buyer2") as outsider:
        assert (await outsider.get("/impact")).status_code == 403
        assert success(await buyer.get("/impact"))["fits"] == []
        payload = receipt(w, purposes=["training"], kind="actual", quantity_accepted=250)
        staged = success(await buyer.post("/imports/preview", json={"rows": [payload]}))
        record = success(await buyer.post(f"/imports/{staged['id']}/commit"))["rows"][0]["evidence_id"]
        data = {"evidence_ids": [record], "reason": "Synthetic mechanics only"}
        uploaded, = success(await buyer.get("/register"))["records"]
        assigned, = success(await reviewer.get("/register"))["records"]
        assert not uploaded["may_review"] and uploaded["own_receipt"]
        assert assigned["may_review"] and not assigned["own_receipt"]
        assert (await buyer.post("/fits", json=data)).status_code == 409
        approval = {"decision": "accepted", "reason": "Independent test"}
        success(await reviewer.post(f"/register/{record}/review", json=approval))
        fit = success(await buyer.post("/fits", json=data))
        assert fit["status"] == "pending" and not fit["validated"]
        assert success(await outsider.get("/fits"))["fits"] == []
        visible, = success(await reviewer.get("/fits"))["fits"]
        assert visible["id"] == fit["id"] and visible["may_review"]
        assert not success(await buyer.get("/fits"))["fits"][0]["may_review"]
        assert (await outsider.get(f"/fits/{fit['id']}")).status_code == 404
        check = {"decision": "approve", "fingerprint": fit["fingerprint"], "reason": "Compare again"}
        url = f"/fits/{fit['id']}/review"
        assert (await buyer.post(url, json=check)).status_code == 403
        assert (await reviewer.post(url, json={**check, "fingerprint": "0" * 64})).status_code == 409
        approved = success(await reviewer.post(url, json=check))
        assert approved["status"] == "approved" and approved["production_active"] is False
        assert float(approved["factor"]) == pytest.approx(180 / 193.18)
        success(await reviewer.post(f"/register/{record}/review", json={**approval, "decision": "withdrawn"}))
        invalidated = success(await buyer.get(f"/fits/{fit['id']}"))
        assert invalidated["status"] == "quarantined" and invalidated["factor"] is None
        rollback = success(await reviewer.post(url, json={**check, "decision": "rollback"}))
        assert rollback["status"] == "rolled_back" and rollback["factor"] is None


async def test_impact_is_read_only_until_confirmation_and_keeps_original_numbers(plant):
    from sqlalchemy import select

    from src.db.models import CostDecision

    w = plant
    query = select(CostDecision).filter_by(org_id=w["org"], ulid=w["rechecked"])
    adjusted = {**RESULT, "estimates": [{**RESULT["estimates"][0], "calibration": {"factor": 1.48}}]}
    async with get_session_factory()() as s:
        record = await s.scalar(query)
        record.result_json = adjusted
        await s.commit()
    async with client(w, "buyer") as buyer:
        report = success(await buyer.get("/impact"))
        assert "unverified_decision_lineage" in report["promotion_blockers"]
        async with get_session_factory()() as s:
            assert (await s.scalar(query)).stale_at is None
        url = "/impact/quarantine"
        confirm = {"fingerprint": "0" * 64, "reason": "Synthetic missing source"}
        assert (await buyer.post(url, json=confirm)).status_code == 409
        confirm.update(fingerprint=report["legacy"]["fingerprint"])
        assert success(await buyer.post(url, json=confirm))["stale"] == [w["rechecked"]]
        async with get_session_factory()() as s:
            record = await s.scalar(query)
            assert record.stale_at <= now() and record.result_json == adjusted


async def test_named_receipt_requires_live_contact_and_matching_commercial_terms(plant):
    w = plant
    invitation = await invite(w, "alfa")
    async with client(w, "alfa") as supplier, client(w, "buyer") as buyer, client(w, "purchasing") as reviewer:
        offer = success(await supplier.post(f"/inbox/{invitation}/offers", json={**OFFER, "terms": "EXW",
                                                                             "lead_basis": "business days"}))
        row = receipt(w, supplier_group="alfa", amount=OFFER["amount"], offer_id=offer["id"], lead_days=10,
                      lead_basis="business days")
        dry = success(await buyer.post("/imports/preview", json={"rows": [
            row, {**row, "reference": "changed-lead", "lead_basis": "calendar days"},
            {**row, "reference": "changed-term", "terms": "DDP"}]}))
        assert [item["status"] for item in dry["rows"]] == ["ready", "rejected", "rejected"]
        success(await buyer.post(f"/imports/{dry['id']}/commit"))
        evidence, = success(await buyer.get("/register"))["records"]
        accepted = success(await reviewer.post(f"/register/{evidence['id']}/review",
                           json={"decision": "accepted", "reason": "Synthetic independent review"}))
        assert accepted["eligible"]
        repeated = success(await buyer.post("/imports/preview", json={"rows": [{**row, "reference": "alias"}]}))
        assert repeated["rows"][0]["status"] == "conflict"
        success(await buyer.delete("/contacts/" + w["alfa_contact"]))
        assert not success(await buyer.get("/register"))["records"][0]["eligible"]
        assert success(await buyer.get("/report"))["metrics"]["quote"]["count"] == 0


async def test_unknown_columns_are_rejected_without_persisting_source_names(plant):
    async with client(plant, "buyer") as buyer:
        row = receipt(plant)
        row["private_column\0name"] = "private_value"
        result = success(await buyer.post("/imports/preview", json={"rows": [row]}))
        assert "private_" not in str(result)
        assert result["rows"][0]["status"] == "rejected"
