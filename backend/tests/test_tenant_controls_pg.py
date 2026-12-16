"""Tenant controls against signed sessions, PostgreSQL and an ephemeral key service."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
from datetime import date, datetime, timedelta, timezone

import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException, Response
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text

from src.api import imports, org_routes, tenant_controls, usages
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.auth.keys_api import CreateIn, create_key
from src.auth.rate_limit import limiter
from src.db.engine import get_session_factory
from src.db.tenant_controls import ControlledObject
from src.services import data_deletion_service as deletion
from src.services import tenant_audit, tenant_vault
from src.services.tenant_controls import COPY_PURPOSES
from src.services.tenant_ingress import TenantIngress
from tests.test_usages_pg import API, body, cmd, grant, plant, post

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL")]
ROOT = "/api/v1/tenant-controls"


@pytest_asyncio.fixture
async def lab(plant, monkeypatch):
    tenant, users, _, mesh, data = plant
    monkeypatch.setenv("DEPLOYMENT_DATA_REGION", "fixture-east")
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(tenant_controls.router, prefix=ROOT)
    app.include_router(org_routes.router, prefix="/api/v1/orgs")
    app.include_router(usages.router, prefix=API)
    app.include_router(imports.router, prefix="/api/v1/imports")
    app.add_middleware(TenantIngress)
    clients = {role: AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                                cookies={COOKIE_NAME: sign(uid)}) for role, uid in users.items()}
    try:
        yield tenant, users, clients, mesh, data
    finally:
        for client in clients.values():
            await client.aclose()


def profile(users, **settings):
    return {"legal_owner_id": users["owner"], "mode": "standard", **settings}


async def put(client, version, payload):
    response = await client.put(ROOT + "/profile", json=cmd(version, profile=payload))
    assert response.status_code == 200, response.text[:320]
    return response.json()


def evidence(users):
    return profile(users, mode="restricted", region="fixture-east",
                   versions={name: "demo-1" for name in ("web", "api", "worker", "schema")},
                   inventory=[{"kind": kind, "processor": "lab", "classification": "synthetic",
                               "region": "fixture-east", "key_owner": "lab", "access": "operator",
                               "disposal": "delete", "contract_ref": "demo", "evidence_date": str(date.today()),
                               "valid_until": str(date.today() + timedelta(days=30)),
                               "decision": "allowed"} for kind in COPY_PURPOSES])


async def test_entry_separates_workspace_uploads_from_account_phone_policy(lab, monkeypatch):
    from src.auth.password import me_usage
    from src.db.models import Membership

    tenant, users, clients, _, _ = lab
    monkeypatch.delenv("ENTERPRISE_RESTRICTED", raising=False)
    monkeypatch.setenv("ENTERPRISE_PROCESSORS", "on")
    monkeypatch.setenv("SMS_VERIFICATION_REQUIRED", "on")
    for key in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_VERIFY_SERVICE_SID"):
        monkeypatch.setenv(key, "fixture")

    async def access(role):
        response = await clients[role].get("/api/v1/orgs")
        assert response.status_code == 200
        usage = await me_usage(users[role])
        return response.json()["upload_mode"], usage["phone_verification_available"]

    assert await access("engineering") == ("standard", True)
    await put(clients["owner"], 0, evidence(users))
    assert await access("engineering") == ("controlled", False)
    assert await access("other") == ("standard", True)
    async with get_session_factory()() as db:
        db.add(Membership(user_id=users["other"], org_id=tenant["org"], org_role="member"))
        await db.commit()
    assert await access("other") == ("standard", False)
    await put(clients["owner"], 1, profile(users, incident_hold=True))
    assert await access("engineering") == ("paused", False)
    assert (await me_usage(users["engineering"]))["phone_verification_required"] is True
    await put(clients["owner"], 2, profile(users))
    assert await access("engineering") == ("standard", True)
    assert await access("other") == ("standard", True)


async def test_inventory_drift_ingress_stops_before_receiving_a_body(lab):
    _, users, clients, _, _ = lab
    owner = clients["owner"]
    assert (await clients["viewer"].get(ROOT)).status_code == 403
    assert (await clients["staff"].get(ROOT)).status_code == 403
    assert (await owner.get(ROOT)).json()["version"] == 0
    bad = evidence(users)
    bad["versions"]["worker"] = "stale"
    assert (await owner.put(ROOT + "/profile", json=cmd(0, profile=bad))).status_code == 409
    policy = await put(owner, 0, evidence(users))
    assert len(policy["inventory"]) == len(COPY_PURPOSES)
    assert "retention:backups" in policy["blockers"]
    assert (await clients["other"].get(ROOT)).json()["version"] == 0

    async def never_read():
        raise AssertionError("read unauthorized bytes")
        yield b""

    assert (await owner.post("/api/v1/validate/cost", content=never_read(),
                             headers={"content-type": "multipart/form-data"})).status_code == 409
    upload = ROOT + "/objects?command_id=one&expected_version=1"
    assert (await owner.post(upload, content=never_read())).status_code == 409
    other_region = evidence(users)
    other_region["inventory"][0]["region"] = "fixture-west"
    assert "region:upload" in (await put(owner, 1, other_region))["blockers"]


async def test_key_rotation_disposal_and_a_late_hold(lab, monkeypatch):
    tenant, users, clients, _, data = lab
    owner = clients["owner"]
    await put(owner, 0, evidence(users))
    rules = [{"data_class": "originals", "days": 1}, {"data_class": "backups", "days": 90,
                                                        "method": "provider_disposal"}]
    policy = (await owner.put(ROOT + "/retention", json=cmd(1, rules=rules))).json()
    assert policy["blockers"] == []
    ring = {"region": "fixture-east", "current": "one",
            "keys": {k: base64.b64encode(os.urandom(32)).decode() for k in ("one", "two")}}

    def rotate(version):
        ring["current"] = version
        monkeypatch.setenv("TENANT_KEYRING_JSON", json.dumps({tenant["org"]: ring}))

    path = ROOT + "/objects"
    rotate("one")
    assert (await owner.get(ROOT + "/administration")).json()["key_available"]
    single = await owner.post(path + "?command_id=one&expected_version=2", content=data)
    assert single.status_code == 201
    assert single.json()["sha256"] == hashlib.sha256(data).hexdigest()
    rotate("two")
    assert (await owner.post(path + "?command_id=two&expected_version=2", content=data + b"other")).status_code == 201
    inventory = (await owner.get(path)).json()
    assert [item["id"] for item in inventory["items"]] == ["two", "one"]
    assert not any({"nonce", "key_version", "ciphertext"} & item.keys() for item in inventory["items"])
    assert (await clients["other"].get(path)).json()["items"] == []
    assert (await owner.get(path + "/one")).content == data
    assert (await clients["other"].get(path + "/one")).status_code == 404
    async with get_session_factory()() as db:
        rows = list(await db.scalars(select(ControlledObject).filter_by(org_id=tenant["org"])))
        assert {r.key_version for r in rows} == {"one", "two"}
        assert all(data not in row.ciphertext for row in rows)
    monkeypatch.delenv("TENANT_KEYRING_JSON")
    assert not (await owner.get(ROOT + "/administration")).json()["key_available"]
    assert (await owner.get(path + "/one")).status_code == 503
    rotate("two")
    at = tenant_vault.now() + timedelta(days=2)
    monkeypatch.setattr(tenant_vault, "now", lambda: at)
    assert (await owner.get(path + "/one/disposal")).json()["eligible"]
    held = await post(owner, ROOT + "/holds", cmd(2, reason="Preserve source", resource=single.json()["sha256"]), 200)
    assert (await owner.post(path + "/one/dispose", json=cmd(3))).status_code == 409
    receipt = await post(owner, path + "/two/dispose", cmd(3), 200)
    assert receipt["state"] == "disposed" and receipt["backup_disposal"] == "unverified"
    assert await post(owner, path + "/two/dispose", cmd(3), 200) == receipt
    assert (await owner.get(path + "/one/disposal")).json()["state"] == "held"
    await post(owner, ROOT + "/holds/" + held["holds"][0]["id"] + "/release", cmd(3, reason="Resolved"), 200)
    assert (await post(owner, path + "/one/dispose", cmd(4), 200))["state"] == "disposed"
    async with get_session_factory()() as db:
        assert not list(await db.scalars(select(ControlledObject).where(
            ControlledObject.org_id == tenant["org"], ControlledObject.ciphertext.is_not(None))))


async def test_replayable_pseudonymous_exports_and_failure_rolls_back(lab, monkeypatch):
    tenant, users, clients, mesh, _ = lab
    owner = clients["owner"]
    for version in range(10):
        await put(owner, version, profile(users, region="=CANARY-DONT-EXPORT"))
    request = cmd(10)
    url = ROOT + "/audit/export"
    first, replay = await asyncio.gather(*(post(owner, url, request, 200) for _ in range(2)))
    assert first == replay == await post(owner, url, request, 200)
    assert len({r["id"] for r in first["events"]}) == 10
    serialized = json.dumps(first)
    assert "CANARY" not in serialized and tenant["org"] not in serialized and mesh not in serialized
    readable = await owner.post(url, json={**request, "format": "csv"})
    assert len(readable.text.splitlines()) == 11 and "CANARY" not in readable.text
    assert b"'=formula" in tenant_audit.csv_bytes([{"action": "=formula"}])
    assert (await owner.post(url, json={**request, "acknowledge": "0" * 64})).status_code == 409
    assert (await post(owner, url, {**request, "acknowledge": first["digest"]}, 200))["acknowledged_at"]
    assert (await post(owner, url, cmd(10), 200))["events"] == []

    async def offline(*args, **kwargs):
        raise HTTPException(503, "Audit unavailable")

    monkeypatch.setattr("src.services.tenant_controls.control_event", offline)
    assert (await owner.post(API, json=body(mesh))).status_code == 503
    assert (await owner.get(API)).json()["count"] == 0


async def test_customer_grant_policy_and_key_limits(lab):
    tenant, users, clients, mesh, _ = lab
    owner = clients["owner"]
    existing = await create_key(CreateIn(name="fixture-old"), Response(), user_id=users["owner"])
    await put(owner, 0, profile(users, max_key_days=30, review={"admin_seats": ["quality"], "max_delegation_days": 8}))
    headers = {"Authorization": "Bearer " + existing["secret"]}
    assert (await owner.get(API, headers=headers)).status_code == 403
    with pytest.raises(HTTPException, match="403"):
        await create_key(CreateIn(name="fixture-long", expires_in_days=365), Response(), user_id=users["owner"])
    await create_key(CreateIn(name="fixture-limited", expires_in_days=30), Response(), user_id=users["owner"])
    part = await post(owner, API, body(mesh))
    path = API + "/" + part["id"]
    await grant(owner, path, users["quality"], "read")
    assert (await owner.post(path + "/grants", json=cmd(user_id=users["quality"], action="quality",
            reason="No admin role", expires_at=(tenant_vault.now() + timedelta(days=7)).isoformat()))).status_code == 403
    await put(owner, 1, profile(users, incident_hold=True))
    assert (await owner.post(path + "/decisions", json=cmd(cost_decision_id=tenant["source"]))).status_code == 409


async def test_late_hold_blocks_queued_file_deletion_then_releases_it(lab):
    tenant, users, clients, mesh, data = lab
    owner = clients["owner"]
    await put(owner, 0, profile(users))
    async with get_session_factory()() as db:
        receipt = await deletion.delete_part(db, org_id=tenant["org"], user_id=users["owner"],
                                             org_role="admin", mesh_hash=mesh)
        deletion_id = receipt.ulid
    hold = await post(owner, ROOT + "/holds", cmd(1, reason="Late hold", resource=mesh), 200)
    row = await deletion.process(deletion_id, force=True)
    assert row.status == "removing_files" and row.steps_done == 0
    from src.services.source_artifact_service import read_source_artifact

    assert (await read_source_artifact(tenant["org"], mesh))[0] == data
    await post(owner, ROOT + "/holds/" + hold["holds"][0]["id"] + "/release", cmd(2, reason="Closed"), 200)
    assert (await deletion.process(deletion_id, force=True)).status == "done"


async def test_mfa_required_and_scoped_recovery(lab, monkeypatch):
    import re
    import time
    tenant, users, clients, _, _ = lab
    owner = clients["owner"]
    backup = users["engineering"]
    async with get_session_factory()() as db:
        await db.execute(text("UPDATE memberships SET org_role='admin' WHERE user_id=:id"), {"id": backup})
        await db.execute(text("INSERT INTO user_two_step (user_id,secret_sealed,enabled_at) "
                              "VALUES (:id,'fernet:v1:fixture',now())"), {"id": backup})
        await db.commit()
    strict = profile(users, identity="oidc_mfa", recovery_admin_id=backup)
    assert (await owner.put(ROOT + "/profile", json=cmd(0, profile=strict))).status_code == 409
    owner.cookies.set(COOKIE_NAME, sign(users["owner"], proof="oidc_mfa"))
    monkeypatch.setenv("SSO_ORG_ID", "different-tenant")
    assert (await owner.put(ROOT + "/profile", json=cmd(0, profile=strict))).status_code == 409
    monkeypatch.setenv("SSO_ORG_ID", tenant["org"])
    await put(owner, 0, strict)
    assert (await owner.get(ROOT)).status_code == 200
    monkeypatch.setenv("SSO_ORG_ID", "different-tenant")
    assert (await owner.get(ROOT)).status_code == 403
    monkeypatch.setenv("SSO_ORG_ID", tenant["org"])
    owner.cookies.set(COOKIE_NAME, sign(users["owner"]))
    assert (await owner.get(ROOT)).status_code == 403
    assert (await clients["other"].get(ROOT)).status_code == 200
    recovery = clients["engineering"]
    assert (await recovery.get(ROOT)).status_code == 403
    page = ROOT + "/recovery?organization=" + tenant["org"]
    assert (await recovery.get(page)).status_code == 403
    owner.cookies.set(COOKIE_NAME, sign(users["owner"], proof="local_mfa"))
    assert (await owner.get(page)).status_code == 403
    recovery.cookies.set(COOKIE_NAME, sign(backup, int(time.time())-901, proof="local_mfa"))
    assert (await recovery.get(page)).status_code == 403
    recovery.cookies.set(COOKIE_NAME, sign(backup, proof="local_mfa"))
    for path in (API, ROOT, ROOT+"/administration", ROOT+"/objects", ROOT+"/audit", ROOT+"/access"):
        assert (await recovery.get(path)).status_code == 403
    view = await recovery.get(page)
    assert view.status_code == 200 and "no-store" in view.headers["cache-control"]
    assert "processor" not in view.text and "standard sign-in" in view.text
    form = {"confirm": "restore", "ticket": re.search(r'name="ticket" value="([a-f0-9]+)"', view.text)[1]}
    assert (await recovery.post(page, data={**form, "ticket": "0"*64})).status_code == 403
    assert (await recovery.post(page, data={**form, "confirm": ""})).status_code in (403, 422)
    assert (await recovery.post(ROOT + "/recovery?organization=other", data=form)).status_code == 409
    assert (await recovery.post(page, data=form)).status_code == 200
    assert (await recovery.post(page, data=form)).status_code == 403
    assert (await owner.get(ROOT)).status_code == 200


async def test_suspend_both_sessions_key_and_queued_source_then_reactivate_without_access(lab):
    import time
    from uuid import uuid4

    from src.auth.rbac import OrgAuthContext
    from src.services import scim_service as scim
    from src.services.usage_access import read_usage_artifact

    tenant, _, clients, mesh, data = lab
    owner = clients["owner"]
    org = tenant["org"]
    part = await post(owner, API, body(mesh))
    path = API + "/" + part["id"]
    async with get_session_factory()() as db:
        row = await scim.create_or_update_user(db, org_id=org, payload={
            "userName": uuid4().hex + "@example.com", "roles": [{"value": "member"}], "active": True})
        uid = int(row["id"])
        await db.commit()

    async def patch(attr, value):
        async with get_session_factory()() as db:
            await scim.patch_user(db, org_id=org, user_id=str(uid), payload={
                "Operations": [{"op": "replace", "path": attr, "value": value}]})
            await db.commit()

    try:
        await grant(owner, path, uid, "read")
        key = await create_key(CreateIn(name="service", scope="read", expires_in_days=30), Response(), user_id=uid)
        await grant(owner, path, uid, "read", api_key_id=key["id"])
        task = OrgAuthContext(org_id=org, user_id=uid, api_key_id=key["id"], key_prefix="fixture",
                              role="analyst", org_role="member", is_superadmin=False)
        auth = {"Authorization": "Bearer " + key["secret"]}
        async with get_session_factory()() as db:
            assert (await read_usage_artifact(db, task, part["id"], 1))[0] == data
        app = FastAPI()
        app.state.limiter = limiter
        app.include_router(usages.router, prefix=API)
        app.add_middleware(TenantIngress)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                               cookies={COOKIE_NAME: sign(uid)}) as one, AsyncClient(
                               transport=ASGITransport(app=app), base_url="http://test",
                               cookies={COOKIE_NAME: sign(uid, int(time.time()) - 1)}) as two, AsyncClient(
                               transport=ASGITransport(app=app), base_url="http://test", headers=auth) as machine:
            assert (await one.get(path)).status_code == (await two.get(path)).status_code == 200
            assert (await owner.get(path, headers=auth)).status_code == 403
            assert (await machine.get(path)).status_code == 200
            await patch("orgRole", "viewer")
            await patch("active", False)
            start = time.monotonic()
            for response in await asyncio.gather(one.get(path), two.get(path), machine.get(path)):
                assert response.status_code in (401, 403, 404)
            print(f"post-commit parallel denial {round(1000 * (time.monotonic() - start))} ms")
            await patch("active", False)
            async with get_session_factory()() as db:
                with pytest.raises(HTTPException, match="404"):
                    await read_usage_artifact(db, task, part["id"], 1)
            await patch("active", True)
            assert (await machine.get(path)).status_code == 401
            assert (await two.get(path)).status_code in (401, 403, 404)
            assert (await clients["other"].get(API)).json()["count"] == 0
    finally:
        async with get_session_factory()() as db:
            await db.execute(text("DELETE FROM users WHERE id=:id"), {"id": uid})
            await db.commit()


async def test_admin_inventory_recovers_pending_delivery_and_scopes_staff_access(lab):
    tenant, users, clients, mesh, _ = lab
    owner, other = clients["owner"], clients["other"]
    url = ROOT + "/administration"
    response = await owner.get(url)
    assert response.status_code == 200
    detail = response.json()
    assert detail["actor"] == users["owner"] and detail["organization"] == tenant["org"]
    assert [row["id"] for row in detail["administrators"]] == [users["owner"]]
    assert detail["pending"] is None and detail["region"] == "fixture-east"
    for route in (url, ROOT + "/objects", ROOT + "/access"):
        assert (await clients["staff"].get(route)).status_code == 403
        assert (await clients["viewer"].get(route)).status_code == 403
        assert (await other.get(route, params={"organization": tenant["org"]})).status_code == 409
    assert (await other.put(ROOT + "/profile", params={"organization": tenant["org"]},
                            json=cmd(0, profile={"legal_owner_id": users["other"]}))).status_code == 409
    assert (await other.get(ROOT)).json()["version"] == 0

    await put(owner, 0, profile(users))
    exported = (await owner.post(ROOT + "/audit/export", json=cmd(1))).json()
    pending = (await owner.get(url)).json()["pending"]
    assert pending["id"] == exported["id"] and pending["digest"] == exported["digest"]
    assert (await other.get(url)).json()["pending"] is None
    ack = cmd(1, acknowledge=pending["digest"])
    ack["command_id"] = pending["id"]
    assert (await owner.post(ROOT + "/audit/export", json=ack)).status_code == 200
    assert (await owner.get(url)).json()["pending"] is None

    usage = await post(owner, API, body(mesh))
    path = API + "/" + usage["id"] + "/grants"
    allowed = await post(owner, path, cmd(user_id=users["staff"], action="read", reason="Read for support",
                                         expires_at=(datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()))
    staff = (await owner.get(ROOT + "/access")).json()["items"]
    assert len(staff) == 1 and staff[0]["id"] == allowed["id"] and staff[0]["state"] == "active"
    assert (await other.get(ROOT + "/access")).json()["items"] == []
    async with get_session_factory()() as session:
        await session.execute(text("UPDATE users SET is_active=false WHERE id=:id"), {"id": users["staff"]})
        await session.commit()
    assert (await owner.get(ROOT + "/access")).json()["items"][0]["state"] == "inactive"
    await post(owner, path + "/" + allowed["id"] + "/revoke", cmd(reason="Done"), 200)
    assert (await owner.get(ROOT + "/access")).json()["items"][0]["state"] == "revoked"
    async with get_session_factory()() as session:
        await session.execute(text("UPDATE memberships SET org_role='admin' WHERE user_id=:id"),
                              {"id": users["quality"]})
        await session.commit()
    assert (await clients["quality"].get(ROOT + "/access")).json()["items"] == []


async def test_restricted_reads_and_json_are_closed_before_parsing(lab):
    _, users, clients, mesh, _ = lab
    owner = clients["owner"]
    usage = await post(owner, API, body(mesh))
    path = API + "/" + usage["id"]
    assert (await owner.get(path + "/source?expected_version=1")).status_code == 200
    await put(owner, 0, evidence(users))

    async def untouched():
        raise AssertionError("restricted payload was consumed")
        yield b""

    for suffix in ("imports/preview", "imports/X/restore", "supplier-evidence/imports/preview", "bom/onboard",
                   "manifest/import", "checks/link", "actuals/import", "fusion/exports", "uploads", "future"):
        response = await owner.post(f"/api/v1/{suffix}", content=untouched(), headers={"Content-Type": "application/json"})
        assert response.status_code == 409, suffix
    for url in (path + "/source?expected_version=1", path + "/preview.glb?expected_version=1",
                "/api/v1/imports", "/api/v1/catalog", "/api/v1/batches", "/api/v1/notifications"):
        assert (await owner.get(url)).status_code == 409, url
    assert (await owner.get(path)).json()["id"] == usage["id"]
    assert (await clients["viewer"].get(path)).status_code == 404
    assert (await clients["other"].get(API)).json()["count"] == 0
    await put(owner, 1, profile(users, incident_hold=True))
    for url in (API, path, path + "/history", path + "/source?expected_version=1", "/api/v1/imports"):
        assert (await owner.get(url)).status_code == 409, url
    assert (await owner.post("/api/v1/imports/preview", content=untouched())).status_code == 409
    assert (await owner.get(ROOT + "/audit")).status_code == 200
    assert (await clients["other"].get(API)).status_code == 200
    await put(owner, 2, profile(users))
    assert (await owner.get(path + "/source?expected_version=1")).status_code == 200


async def test_existing_anonymous_link_rechecks_issuer_not_visitors_org(lab):
    from src.services import cost_decision_service as cost

    tenant, users, clients, _, _ = lab
    async with get_session_factory()() as db:
        info = await cost.create_share(tenant["source"], users["owner"], db)
        await db.commit()
        token = info["share_short_id"]
        assert await cost.get_shared(token, db)
    for version, settings in enumerate(({"incident_hold": True}, {"mode": "restricted"})):
        await put(clients["owner"], version, profile(users, **settings))
        async with get_session_factory()() as db:
            with pytest.raises(HTTPException, match="404"):
                await cost.get_shared(token, db)
            with pytest.raises(HTTPException, match="409"):
                await cost.create_share(tenant["source"], users["owner"], db)
    await put(clients["owner"], 2, profile(users))
    async with get_session_factory()() as db:
        await db.execute(text("UPDATE cost_decisions SET stale_reason='unverified_calibration' WHERE ulid=:id"),
                         {"id": tenant["source"]})
        with pytest.raises(HTTPException, match="410"):
            await cost.get_shared(token, db)
        with pytest.raises(HTTPException, match="409"):
            await cost.create_share(tenant["source"], users["owner"], db)


async def test_voluntary_exit_protects_owner_and_recovery_admin_until_handoff(lab, monkeypatch):
    from src.auth import two_step
    from src.services import account_deletion_service, org_service
    tenant, users, clients, _, _ = lab
    owner, deputy = users["owner"], users["engineering"]
    org = tenant["org"]
    async with get_session_factory()() as db, db.begin():
        await db.execute(text("UPDATE memberships SET org_role='admin' WHERE user_id=:id"), {"id": deputy})
        await db.execute(text("INSERT INTO user_two_step (user_id,secret_sealed,enabled_at) "
                              "VALUES (:id,'fernet:v1:fixture',now())"), {"id": deputy})
    monkeypatch.setenv("SSO_ORG_ID", org)
    clients["owner"].cookies.set(COOKIE_NAME, sign(owner, proof="oidc_mfa"))
    await put(clients["owner"], 0, profile(users, identity="oidc_mfa", recovery_admin_id=deputy))
    for user in (owner, deputy):
        async with get_session_factory()() as db:
            with pytest.raises(HTTPException, match="409"):
                await org_service.change_member_role(db, org, user, "member")
            with pytest.raises(HTTPException, match="409"):
                await org_service.remove_member(db, org, user, owner)
            email = await db.scalar(text("SELECT email FROM users WHERE id=:id"), {"id": user})
            with pytest.raises(HTTPException, match="409"):
                await account_deletion_service.delete_account(db, user_id=user, confirm_email=email)
    async with get_session_factory()() as db:
        with pytest.raises(HTTPException, match="409"):
            await two_step.disable(db, deputy)
    await put(clients["owner"], 1, profile(users))
    await put(clients["owner"], 2, profile(users, legal_owner_id=deputy))
    async with get_session_factory()() as db, db.begin():
        await two_step.disable(db, deputy)
        assert (await org_service.change_member_role(db, org, owner, "member")).org_role == "member"


async def test_recheck_restrictions_after_slow_request_body(lab):
    _, users, clients, mesh, _ = lab
    owner = clients["owner"]
    change = body(mesh)

    async def delayed():
        yield b" "
        await put(owner, 0, profile(users, incident_hold=True))
        yield json.dumps(change).encode()

    response = await owner.post(API, headers={"Content-Type": "application/json"}, content=delayed())
    assert response.status_code == 409
    await put(owner, 1, profile(users))
    assert (await owner.get(API)).json()["count"] == 0


async def test_inventory_renewal_is_mandatory_before_allowing_bytes(lab, monkeypatch):
    tenant, users, clients, _, data = lab
    owner = clients["owner"]
    ring = {"region": "fixture-east", "current": "k1", "keys": {"k1": base64.b64encode(os.urandom(32)).decode()}}
    monkeypatch.setenv("TENANT_KEYRING_JSON", json.dumps({tenant["org"]: ring}))
    config = evidence(users)
    config["inventory"][0].pop("valid_until", None)
    await put(owner, 0, config)
    rules = [{"data_class": name, "days": 30} for name in ("originals", "backups")]
    res = await owner.put(ROOT + "/retention", json=cmd(1, rules=rules))
    assert "expiry:upload" in res.json()["blockers"]
    url = ROOT + "/objects?command_id=sealed&expected_version="
    assert (await owner.post(url + "2", content=data)).status_code == 409
    await put(owner, 2, evidence(users))
    assert (await owner.post(url + "3", content=data)).status_code == 201
    assert (await owner.get(ROOT + "/objects/sealed")).content == data
    from src.services import tenant_controls as controls

    today = controls.now()
    monkeypatch.setattr(controls, "now", lambda: today + timedelta(days=31))
    assert "expiry:upload" in (await owner.get(ROOT)).json()["blockers"]
    assert (await owner.get(ROOT + "/objects/sealed")).status_code == 409
    assert (await owner.post(url + "3", content=data)).status_code == 409


async def test_dedicated_restriction_applies_before_tenant_enrolment(lab, monkeypatch):
    from src.services import tenant_jobs
    from src.services.tenant_controls import external_blocked

    tenant, users, clients, _, _ = lab
    monkeypatch.setenv("ENTERPRISE_RESTRICTED", "1")
    assert (await clients["owner"].get(ROOT)).json()["version"] == 0
    assert (await clients["other"].get("/api/v1/imports")).status_code == 409
    await put(clients["owner"], 0, profile(users))
    assert (await clients["owner"].get("/api/v1/imports")).status_code == 409
    async with get_session_factory()() as db:
        assert await external_blocked(db, tenant["org"])
        assert not await tenant_jobs.permitted(db, tenant["org"], users["owner"])
