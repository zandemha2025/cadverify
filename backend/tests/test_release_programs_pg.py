"""Signed policy changes, legacy disclosure, reclassification and end-of-read authorization."""
from datetime import timedelta
import hashlib
import os

import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from src.api import tenant_controls
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.db.engine import get_session_factory
from src.db.models import Analysis, CostDecision, RfqPackage
from src.db.tenant_controls import PolicyChange
from src.services import part_context_service, rfq_package_service, share_links, share_service
from tests.test_rfq_supplier_copy_pg import PLATE, SINGLE, _cleanup, _seed
from tests.test_supplier_links_pg import _app, kept  # noqa: F401
from tests.test_tenant_controls_pg import ROOT, put
from tests.test_usages_pg import cmd

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires disposable PostgreSQL")]
PROFILE = ROOT + "/profile"
FIRST = hashlib.sha256(SINGLE).hexdigest()
SECOND = hashlib.sha256(PLATE).hexdigest()


async def classify(w, mesh, label, *, authorized=True):
    async with get_session_factory()() as db:
        await part_context_service.upsert_context(
            db, w["org"], mesh, {"program": label}, created_by=w["user"] if authorized else None, owner_session=authorized)
        await db.commit()


@pytest_asyncio.fixture
async def program_lab(kept):  # noqa: F811
    w = await _seed()
    app = _app()
    app.include_router(tenant_controls.router, prefix=ROOT)
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                               cookies={COOKIE_NAME: sign(w["user"])}) as owner, AsyncClient(
                transport=ASGITransport(app=app), base_url="http://test") as public:
            yield w, owner, public
    finally:
        await _cleanup(w)


async def make_links(w, owner):
    part = f"/api/v1/cost-decisions/{w['single']}/share"
    shared = await owner.post(part, json={"include_cad": True})
    assert shared.status_code == 200, shared.text
    base = "/api/v1/rfq-packages"
    package = await owner.post(base, json={"decision_ids": [w["single"], w["rechecked"]], "include_raw_cad": True})
    assert package.status_code == 201, package.text
    path = base + "/" + package.json()["package"]["id"]
    link = await owner.post(path + "/share", json={})
    assert link.status_code == 200, link.text
    return part, path, shared.json()["share_url"], link.json()["share_url"]


async def check_links(public, record, package, *, live):
    for url in (record, record + "/cad", package, package + "/cad/1", package + "/download.zip"):
        response = await public.get(url)
        if live:
            assert response.status_code == 200, response.text[:240]
        else:
            assert response.status_code in (404, 410)
            assert SINGLE not in response.content and PLATE not in response.content


async def test_program_activation_closes_affected_anonymous_links_even_after_rollback(program_lab):
    w, owner, public = program_lab
    await classify(w, FIRST, "ＡLPHA    خط")
    await classify(w, SECOND, "Gamma")
    part, path, record, package = await make_links(w, owner)
    await check_links(public, record, package, live=True)
    other = (await owner.post(f"/api/v1/cost-decisions/{w['rechecked']}/share", json={})).json()["share_url"]
    async with get_session_factory()() as db:
        row = Analysis(org_id=w["org"], user_id=w["user"], mesh_hash=FIRST, process_set_hash="p",
                       analysis_version="a", filename="demo.stl", file_type="stl", file_size_bytes=8,
                       result_json={}, verdict="conditional", face_count=2, duration_ms=1)
        db.add(row)
        await db.flush()
        aid = row.ulid
        token = (await share_service.create_share(aid, w["user"], db))["share_short_id"]
    payload = {"legal_owner_id": w["user"], "named_only_programs": ["Alpha خط"]}
    request = cmd(0, profile=payload)
    for _ in range(2):
        result = await owner.put(PROFILE, json=request)
        assert result.status_code == 200, result.text
        assert result.json()["version"] == 1
    await check_links(public, record, package, live=False)
    assert (await public.get(other)).status_code == 200
    assert (await owner.post(part, json={})).status_code == 409
    assert (await owner.post(path + "/share", json={})).status_code == 409
    assert (await owner.get(path + "/download.zip")).status_code == 409
    async with get_session_factory()() as db:
        for table in (CostDecision, RfqPackage, Analysis):
            closed = list(await db.scalars(select(table).filter_by(org_id=w["org"]).where(
                table.share_revoked_at.is_not(None))))
            assert len(closed) == 1 and not closed[0].is_public
        with pytest.raises(HTTPException):
            await share_service.create_share(aid, w["user"], db)
    preserved = await put(owner, 1, {"legal_owner_id": w["user"]})
    assert preserved["profile"]["named_only_programs"] == payload["named_only_programs"]
    clear = {**payload, "named_only_programs": []}
    assert (await owner.put(PROFILE, json=cmd(1, profile=clear))).status_code == 409
    await put(owner, 2, clear)
    await check_links(public, record, package, live=False)
    assert (await public.get(other)).status_code == 200
    assert (await owner.post(part, json={})).status_code == 200
    async with get_session_factory()() as db:
        previous = await db.get(PolicyChange, (w["org"], request["command_id"]))
        assert previous.state["profile"]["named_only_programs"] == ["Alpha خط"]
        with pytest.raises(HTTPException):
            await share_service.get_shared_analysis(token, db)


async def test_unknown_program_held_and_pending_links_do_not_survive_reclassification(program_lab):
    w, owner, public = program_lab
    payload = {"legal_owner_id": w["user"], "named_only_programs": ["A"]}
    duplicates = {**payload, "named_only_programs": ["A", "ａ"]}
    assert (await owner.put(PROFILE, json=cmd(0, profile=duplicates))).status_code == 422
    await put(owner, 0, payload)
    assert (await owner.post(f"/api/v1/cost-decisions/{w['single']}/share", json={})).status_code == 409
    with pytest.raises(HTTPException, match="403"):
        await classify(w, FIRST, "B", authorized=False)
    await classify(w, FIRST, "B")
    await classify(w, SECOND, "B")
    part, path, record, package = await make_links(w, owner)
    await check_links(public, record, package, live=True)
    await classify(w, FIRST, "A")
    await check_links(public, record, package, live=False)
    await classify(w, FIRST, "B")
    await check_links(public, record, package, live=False)


@pytest.mark.parametrize("kind", ["record", "package", "line"])
async def test_expiry_during_public_file_preparation_never_returns_bytes(program_lab, monkeypatch, kind):
    w, owner, public = program_lab
    _, _, record, package = await make_links(w, owner)
    module, name, url = {
        "record": (rfq_package_service, "_raw_cad_payload", record + "/cad"),
        "package": (rfq_package_service, "build_zip", package + "/download.zip"),
        "line": (rfq_package_service, "part_cad", package + "/cad/1"),
    }[kind]
    original = getattr(module, name)
    future = share_links.now_utc() + timedelta(days=100)
    prepared = []

    async def prepare(*args, **kwargs):
        data = await original(*args, **kwargs)
        assert data
        if kind == "record":
            assert data[1] == SINGLE
        prepared.append(True)
        monkeypatch.setattr(share_links, "now_utc", lambda: future)
        return data

    monkeypatch.setattr(module, name, prepare)
    response = await public.get(url)
    assert prepared
    assert response.status_code in (404, 410)
    assert SINGLE not in response.content and PLATE not in response.content


async def test_untrusted_signature_refresh_cannot_reopen_or_hide_a_conflicting_declaration(program_lab):
    from src.services import part_signature_service

    w, owner, public = program_lab
    await classify(w, FIRST, "Public")
    await classify(w, SECOND, "Public")
    payload = {"legal_owner_id": w["user"], "named_only_programs": ["Private"]}
    await put(owner, 0, payload)
    part, _, record, package = await make_links(w, owner)
    async with get_session_factory()() as db:
        await part_signature_service.upsert_signature(db, w["org"], FIRST, [0.0] * 18, program="Private")
        await db.commit()
    await check_links(public, record, package, live=False)
    async with get_session_factory()() as db:
        await part_signature_service.upsert_signature(db, w["org"], FIRST, [1.0] * 18)
        await db.commit()
    await check_links(public, record, package, live=False)
    assert (await owner.post(part, json={})).status_code == 409
    async with get_session_factory()() as db:
        with pytest.raises(HTTPException, match="403"):
            await part_signature_service.confirm_identity(db, w["org"], FIRST, program="Public")


async def test_program_write_from_an_owner_background_job_cannot_reclassify(program_lab):
    w, owner, _ = program_lab
    await classify(w, FIRST, "Private")
    await put(owner, 0, {"legal_owner_id": w["user"], "named_only_programs": ["Private"]})
    async with get_session_factory()() as db:
        with pytest.raises(HTTPException, match="403"):
            await part_context_service.upsert_context(
                db, w["org"], FIRST, {"program": "Public"}, created_by=w["user"])


async def test_quote_and_cad_fail_closed_when_policy_is_being_written(program_lab):
    from src.services.usage_access import lock_key

    w, owner, public = program_lab
    part, path, record, package = await make_links(w, owner)
    async with get_session_factory()() as db:
        await lock_key(db, "controls", w["org"])
        for url in [record, package + "/cad/1", package + "/download.zip"]:
            assert (await public.get(url)).status_code in (404, 409)
        reply = await public.post(record + "/quote", json={"unit_cost_usd": 12})
        assert reply.status_code in (404, 409)
        assert (await owner.post(part, json={})).status_code == 409
        assert (await owner.post(path + "/share", json={})).status_code == 409
    await check_links(public, record, package, live=True)


@pytest.mark.parametrize("audience", ["buyer", "supplier"])
async def test_approval_withdrawn_during_zip_preparation_holds_even_completed_archive(program_lab, monkeypatch, audience):
    from tests.test_rfq_release_pg import _review

    w, owner, public = program_lab
    _, path, _, package = await make_links(w, owner)
    original = rfq_package_service.build_zip
    prepared = []

    async def withdraw(*args, **kwargs):
        data = await original(*args, **kwargs)
        assert data.startswith(b"PK")
        prepared.append(True)
        await _review(w["single"], "unreviewed")
        return data

    monkeypatch.setattr(rfq_package_service, "build_zip", withdraw)
    account, path, expected = (owner, path, 409) if audience == "buyer" else (public, package, 404)
    response = await account.get(path + "/download.zip")
    assert prepared and response.status_code == expected
    assert not response.content.startswith(b"PK")
    assert "content-disposition" not in response.headers


async def test_approved_buyer_archive_cannot_be_reused_from_a_shared_http_cache(program_lab):
    w, owner, _ = program_lab
    _, path, _, _ = await make_links(w, owner)
    response = await owner.get(path + "/download.zip")
    assert response.status_code == 200 and response.content.startswith(b"PK")
    assert "no-store" in response.headers.get("cache-control", "")
