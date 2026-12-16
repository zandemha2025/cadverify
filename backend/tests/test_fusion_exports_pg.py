"""Loopback API-key rehearsals, synthetic STEP and a disposable enterprise workspace."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
from datetime import timedelta
from pathlib import Path

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from src.auth.hashing import hmac_index, mint_token
from src.db.engine import get_session_factory
from src.db.models import ApiKey, CostDecision
from src.services.usage_access import now

from tests.test_rfq_supplier_copy_pg import _cleanup, _seed

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.environ.get("DATABASE_URL", "").startswith("postgresql"), reason="Requires migrated PostgreSQL")]
SAMPLE = (Path(__file__).parent / "assets/cube.step").read_bytes()
API = "http://127.0.0.1:17771"
WEB = "http://127.0.0.1:17772"
BASE = "/api/v1/fusion"


@pytest_asyncio.fixture
async def lab(monkeypatch, tmp_path):
    from src.api.fusion import router

    for key in ("API_KEY_PEPPER", "DASHBOARD_SESSION_SECRET"):
        monkeypatch.setenv(key, base64.b64encode(os.urandom(32)).decode())
    monkeypatch.setenv("OBJECT_STORE_LOCAL_ROOT", str(tmp_path / "objects"))
    monkeypatch.setenv("SOURCE_ARTIFACT_BLOB_DIR", str(tmp_path / "source"))
    monkeypatch.setenv("COST_PERSIST_ENABLED", "1")
    monkeypatch.setenv("ADMISSION_DISABLED", "1")
    app = FastAPI()
    app.include_router(router, prefix="/api/v1")
    w = await _seed()
    try:
        w.update(app=app, api=API, web=WEB)
        async with get_session_factory()() as session:
            for scope in ("read", "read_write"):
                token, prefix, secret = mint_token()
                session.add(ApiKey(user_id=w["user"], org_id=w["org"], name="Disposable", prefix=prefix,
                                   hmac_index=hmac_index(token), secret_hash=secret, scope=scope,
                                   expires_at=now() + timedelta(hours=2)))
                w[scope] = token
            await session.commit()
        def configure(**changes):
            policy = {"site_id": "sample-site", "api_origin": w["api"], "web_origin": w["web"],
                          "host_versions": ["test.1"], "expires_at": (now() + timedelta(days=1)).isoformat()}
            policy.update(changes)
            monkeypatch.setenv("FUSION_TEST_SITES", json.dumps({w["org"]: policy}))
        w["configure"] = configure
        configure()
        yield w
    finally:
        await _cleanup(w)


def request(w, scope="read_write"):
    return AsyncClient(transport=ASGITransport(app=w["app"]), base_url=w["api"],
                       headers={"Authorization": "Bearer " + w[scope]} if scope else {})


def manifest(policy, **changes):
    return {"policy_sha256": policy["policy_sha256"], "document_id": "urn:fixture:1",
                   "revision": 2, "version_id": "urn:fixture:1?v=2", "latest_revision": 2, "host_version": "test.1",
                   "label": "試作 bracket", "exported_units": "mm", "artifact_sha256": hashlib.sha256(SAMPLE).hexdigest(),
                   "quantities": [50, 500], "material_class": "aluminum", **changes}


async def send(client, data, sample=SAMPLE):
    return await client.post(BASE + "/exports", data={"manifest": json.dumps(data)},
                             files={"file": ("export.step", sample, "application/step")})


async def test_fusion_approval_required(lab, monkeypatch):
    async with request(lab, None) as guest, request(lab, "read") as readonly, request(lab) as client:
        assert (await guest.get(BASE + "/policy")).status_code == 401
        assert (await readonly.get(BASE + "/policy")).status_code == 403
        for headers in ({"Host": "outside.example"}, {"X-Forwarded-For": "127.0.0.1"},
                        {"Forwarded": "host=127.0.0.1"}):
            assert (await client.get(BASE + "/policy", headers=headers)).status_code == 403
        async with AsyncClient(transport=ASGITransport(app=lab["app"]), base_url="http://127.0.0.1:32101",
                               headers={"Host": "127.0.0.1:17771",
                                        "Authorization": "Bearer " + lab["read_write"]}) as other:
            assert (await other.get(BASE + "/policy")).status_code == 403
        monkeypatch.delenv("FUSION_TEST_SITES")
        assert (await client.get(BASE + "/policy")).status_code == 403
        for changes in ({"web_origin": "https://outside.example"}, {"api_origin": "http://127.0.0.1:1"},
                        {"expires_at": now().isoformat()}, {"host_versions": []}):
            lab["configure"](**changes)
            assert (await client.get(BASE + "/policy")).status_code == 403


async def test_fusion_missing_conflicting_and_mismatched_values(lab):
    async with request(lab) as client:
        policy = (await client.get(BASE + "/policy")).json()
        for change in ({"revision": True}, {"document_id": ""}, {"latest_revision": 3}, {"host_version": "other"},
                       {"label": "../private"}, {"artifact_sha256": "f" * 64}, {"exported_units": "inch"},
                       {"policy_sha256": "f" * 64}, {"quantities": [True]}, {"material_class": "unknown"}):
            response = await send(client, manifest(policy, **change))
            assert response.status_code in (409, 422), response.text
        for content in (b"unrecognized", SAMPLE.replace(b".MILLI.", b".CENTI."),
                        SAMPLE.replace(b"ENDSEC;", b"#4000 = LENGTH_UNIT();\nENDSEC;")):
            data = manifest(policy, artifact_sha256=hashlib.sha256(content).hexdigest())
            assert (await send(client, data, content)).status_code == 422
        oversized = b"x" * (5 * 1024 * 1024 + 1)
        data = manifest(policy, artifact_sha256=hashlib.sha256(oversized).hexdigest())
        denied = await send(client, data, oversized)
        assert denied.status_code == 413 and "5 MiB" in denied.json()["detail"]


async def test_two_exports_keep_one_receipt_and_an_exact_browser_record(lab):
    from src.db.fusion_exports import FusionExport

    async with request(lab) as client:
        policy = (await client.get(BASE + "/policy")).json()
        data = manifest(policy)
        replies = await asyncio.gather(send(client, data), send(client, data))
        assert [r.status_code for r in replies] == [200, 200], [r.text[:250] for r in replies]
        first, repeat = [r.json() for r in replies]
        assert first["receipt"] == repeat["receipt"] and first["cost"] == repeat["cost"]
        receipt = first["receipt"]
        assert receipt["label"] == data["label"] and receipt["demand_created"] is False
        assert receipt["browser_url"] == WEB + "/app/parts/records/" + first["cost"]["saved"]["id"]
        assert first["validation"]["process_scores"] and first["cost"]["estimates"]
        async with get_session_factory()() as session:
            exports = list(await session.scalars(select(FusionExport).where(FusionExport.org_id == lab["org"])))
            assert len(exports) == 1
            decision = await session.scalar(select(CostDecision).filter_by(org_id=lab["org"], ulid=first["cost"]["saved"]["id"]))
            assert decision and decision.mesh_hash == data["artifact_sha256"]
        url = BASE + "/exports/" + receipt["id"]
        assert (await client.get(url)).json() == receipt
        for changed in ({"label": "other"}, {"material_class": "steel"}, {"quantities": [100]}):
            assert (await send(client, {**data, **changed})).status_code == 409
        alias = manifest(policy, document_id="urn:fixture:2", version_id="urn:fixture:2?v=2", label="Other")
        other = await send(client, alias)
        assert other.status_code in (200, 409)
        if other.status_code == 200:
            async with get_session_factory()() as session:
                saved_id = other.json()["cost"]["saved"]["id"]
                saved = await session.scalar(select(CostDecision).filter_by(org_id=lab["org"], ulid=saved_id))
                assert saved and saved.filename == "Other.step"
        newer = manifest(policy, version_id="urn:fixture:1?v=3", revision=3, latest_revision=3)
        posted = await send(client, newer)
        assert posted.status_code == 200
        assert (await send(client, data)).status_code == 409
        assert (await client.get(url)).status_code == 409
        async with get_session_factory()() as session:
            key = (await session.scalars(select(ApiKey).filter_by(org_id=lab["org"], scope="read_write"))).one()
            key.revoked_at = now()
            await session.commit()
        assert (await client.get(BASE + "/exports/" + posted.json()["receipt"]["id"])).status_code == 401
        assert (await send(client, newer)).status_code == 401


async def test_capacity_denial_issues_no_receipt_then_retry_is_idempotent(lab, monkeypatch):
    from src.db.fusion_exports import FusionExport
    from src.services import compute_budget

    with monkeypatch.context() as env:
        env.setenv("COMPUTE_MEMORY_BUDGET_MB", "200")
        env.setenv("COMPUTE_WAIT_SECONDS", "0.1")
        compute_budget.reset_for_tests()
        async with request(lab) as client:
            data = manifest((await client.get(BASE + "/policy")).json())
            hold = await compute_budget.budget().reserve(compute_budget.memory_capacity_bytes(), wait=None)
            try:
                response = await send(client, data)
                assert response.status_code == 429 and response.headers.get("retry-after")
                async with get_session_factory()() as session:
                    assert not await session.scalar(select(FusionExport).filter_by(org_id=lab["org"]))
            finally:
                hold.leave()
            ok = await send(client, data)
            assert ok.status_code == 200, ok.text[:150]
            assert (await send(client, data)).json()["receipt"] == ok.json()["receipt"]
    compute_budget.reset_for_tests()


async def test_packaged_transport_reopens_real_http_receipt(lab, monkeypatch, tmp_path):
    import socket
    import subprocess
    import sys

    import uvicorn
    from src.api.cost_decisions import router as decisions
    from src.auth.dashboard_session import COOKIE_NAME, sign

    directory = Path(__file__).resolve().parents[2] / "integrations" / "fusion360"
    archive = tmp_path / "local-test.zip"
    await asyncio.to_thread(subprocess.run, [str(directory / "package.sh"), str(archive)], check=True)
    monkeypatch.syspath_prepend(str(archive / "ScaleCADCheck"))
    monkeypatch.delitem(sys.modules, "scalecad_client", raising=False)
    import scalecad_client

    assert str(archive) in scalecad_client.__file__
    lab["app"].include_router(decisions, prefix="/api/v1/cost-decisions")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        lab["api"] = f"http://127.0.0.1:{sock.getsockname()[1]}"
        lab["configure"]()
        server = uvicorn.Server(uvicorn.Config(
            lab["app"], host="127.0.0.1", log_level="error", access_log=False, proxy_headers=False))
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    if task.done():
                        await task
                    await asyncio.sleep(0.05)
            key = lab["read_write"]
            site = await asyncio.to_thread(scalecad_client.site_policy, lab["api"], WEB, key, "test.1")
            payload = manifest(site)
            async def submit():
                return await asyncio.to_thread(scalecad_client.send_export, site, key, payload, SAMPLE)
            from http.client import IncompleteRead
            from urllib.request import OpenerDirector

            open_local = OpenerDirector.open
            persisted = []

            def drop_export_ack(opener, request, *args, **kwargs):
                response = open_local(opener, request, *args, **kwargs)
                if request.get_method() == "POST" and request.full_url.endswith("/fusion/exports"):
                    with response:
                        persisted.append(json.loads(response.read())["receipt"])
                    raise IncompleteRead(b"")
                return response

            palette_link = None
            if proof_dir := os.environ.get("FUSION_PALETTE_PROOF_DIR"):
                monkeypatch.syspath_prepend(str(directory / "tests"))
                from palette_handoff import drive_palette

                palette_link = await drive_palette(lab, tmp_path / "browser", proof_dir, drop_export_ack)
                assert len(persisted) == 2

            with monkeypatch.context() as patch:
                patch.setattr(OpenerDirector, "open", drop_export_ack)
                with pytest.raises(scalecad_client.ScaleCadError) as lost:
                    await submit()
                assert lost.value.retryable
            first, same = await submit(), await submit()
            assert persisted == [first["receipt"]] * (3 if palette_link else 1)
            assert first["receipt"] == same["receipt"]
            link = await asyncio.to_thread(scalecad_client.confirm_link, site, key, first["receipt"])
            assert link == WEB + "/app/parts/records/" + first["cost"]["saved"]["id"]
            if palette_link:
                assert palette_link == link
            async with AsyncClient(base_url=lab["api"], trust_env=False,
                                   cookies={COOKIE_NAME: sign(lab["user"])}) as browser:
                result = await browser.get("/api/v1/cost-decisions/" + link.rsplit("/", 1)[1])
                assert result.status_code == 200, result.text[:200]
                saved = result.json()
                assert saved["mesh_hash"] == payload["artifact_sha256"]
                assert saved["filename"] == payload["label"] + ".step" and saved["quantities"] == payload["quantities"]
            await _run_installed_handoff(
                lab, monkeypatch, tmp_path, directory, link, first["receipt"], drop_export_ack
            )
            assert persisted == [first["receipt"]] * (4 if palette_link else 2)
            lab["configure"](host_versions=["other.2"])
            with pytest.raises(scalecad_client.ScaleCadError):
                await submit()
            with pytest.raises(scalecad_client.ScaleCadError):
                await asyncio.to_thread(scalecad_client.confirm_link, site, key, first["receipt"])
        finally:
            server.should_exit = True
            await task


async def _run_installed_handoff(lab, patch, tmp, directory, link, receipt, drop_ack):
    """A simulated host drives the installed archive against the real loopback API."""
    from urllib.request import OpenerDirector

    from src.db.fusion_exports import FusionExport

    patch.syspath_prepend(str(directory / "tests"))
    from installed_host import Installed

    patch.setenv("FUSION_TEST_API", lab["api"])
    patch.setenv("FUSION_TEST_WEB", WEB)
    patch.setenv("FUSION_TEST_KEY", lab["read_write"])
    host = Installed(tmp / "sdk", patch)
    host.launch()

    async def action(name, **fields):
        return await asyncio.to_thread(host.message, name, **fields)

    try:
        preview = await action("preview")
        assert preview["view"] == "preview"
        assert all(receipt[k] == v for k, v in preview["source"].items())
        with patch.context() as recording:
            recording.setattr(OpenerDirector, "open", drop_ack)
            waiting = await action("confirm", material="aluminum", quantities=[50, 500])
        assert waiting["view"] == "unconfirmed" and waiting["source"] == preview["source"]
        answer = await action("retry")
        assert answer["view"] == "result" and answer["model"]["deep_link"] == link
        assert answer["source"]["quantities"] == [50, 500]
        assert answer["source"]["material_class"] == "aluminum"
        assert len(host.exports) == 1 and not host.exports[0].exists()
        host.source.id = "other-design"
        assert (await action("open"))["view"] == "resume"
        host.source.id = receipt["document_id"]
        host.source.versionNumber += 1
        assert (await action("open"))["view"] == "resume"
        host.source.versionNumber -= 1
        assert not host.opened
        await action("open")
        assert host.opened == [link]
        lab["configure"](host_versions=["other.2"])
        assert (await action("open"))["view"] == "error"
        assert host.opened == [link] and lab["read_write"] not in json.dumps(host.events)
        async with get_session_factory()() as db:
            rows = (await db.scalars(select(FusionExport).filter_by(org_id=lab["org"]))).all()
            assert [row.id for row in rows] == [receipt["id"]]
            assert receipt["demand_created"] is False
    finally:
        host.stop()


async def test_only_assigned_units_in_data_count_for_the_handoff(lab):
    from fastapi import HTTPException
    from src.services.fusion_exports import parse

    mm = b"SI_UNIT(.MILLI.,.METRE.)"
    async with request(lab) as client:
        policy = (await client.get(BASE + "/policy")).json()
    for data in (
        SAMPLE.replace(mm, b"SI_UNIT($,.METRE.) /* " + mm + b" */"),
        SAMPLE.replace(b"((#430,#431,#432))", b"((#431,#432))"),
        SAMPLE.replace(b"END-ISO-10303-21;", b""),
    ):
        payload = manifest(policy, artifact_sha256=hashlib.sha256(data).hexdigest())
        with pytest.raises(HTTPException) as blocked:
            parse(json.dumps(payload), data, policy)
        assert blocked.value.status_code == 422
    data = SAMPLE.replace(b"'Author'", b"'Imported LENGTH_UNIT() tag'")
    payload = manifest(policy, artifact_sha256=hashlib.sha256(data).hexdigest())
    assert parse(json.dumps(payload), data, policy).exported_units == "mm"
