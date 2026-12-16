"""Restricted customers can contain a transfer without waiting for its sender."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re

import pytest
import pytest_asyncio
from sqlalchemy import text
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.db.engine import get_session_factory
from src.services import org_service, scim_service

from tests.test_tenant_controls_pg import ROOT, evidence, lab, put  # noqa: F401
from tests.test_usages_pg import cmd, plant  # noqa: F401

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL"
    ),
]

OBJECTS = ROOT + "/objects"


@pytest_asyncio.fixture
async def customer(lab, monkeypatch):  # noqa: F811
    tenant, users, clients, _, data = lab
    org = tenant["org"]
    monkeypatch.setenv("ENTERPRISE_RESTRICTED", "1")
    ring = {
        "region": "fixture-east",
        "current": "first",
        "keys": {"first": base64.b64encode(os.urandom(32)).decode()},
    }
    monkeypatch.setenv("TENANT_KEYRING_JSON", json.dumps({org: ring}))
    async with get_session_factory()() as db, db.begin():
        await org_service.change_member_role(db, org, users["engineering"], "admin")
    owner = clients["owner"]
    await put(owner, 0, evidence(users))
    rules = [
        {"data_class": "originals", "days": 7},
        {"data_class": "backups", "days": 60, "method": "provider_disposal"},
    ]
    result = await owner.put(ROOT + "/retention", json=cmd(1, rules=rules))
    assert result.status_code == 200 and result.json()["blockers"] == []
    return org, users, clients, data


@pytest.mark.parametrize(
    ("event", "status"),
    [
        ("offboard", 404),
        ("demote", 403),
        ("logout_all", 401),
        ("key", 503),
        ("region", 409),
        ("incident", 409),
    ],
)
async def test_slow_restricted_upload_checks_current_authority_before_commit(
    customer, monkeypatch, event, status
):
    org, users, clients, data = customer
    uid, sender = users["engineering"], clients["engineering"]
    url = OBJECTS + "?command_id=partial&expected_version=2"

    async def send():
        yield data[:32]
        if event == "offboard":
            async with get_session_factory()() as db, db.begin():
                await org_service.remove_member(db, org, uid, users["owner"])
        elif event == "demote":
            async with get_session_factory()() as db, db.begin():
                await org_service.change_member_role(db, org, uid, "member")
        elif event == "logout_all":
            async with get_session_factory()() as db, db.begin():
                await db.execute(
                    text("UPDATE users SET session_version=session_version+1 WHERE id=:u"), {"u": uid}
                )
        elif event == "key":
            monkeypatch.delenv("TENANT_KEYRING_JSON")
        elif event == "region":
            monkeypatch.setenv("DEPLOYMENT_DATA_REGION", "fixture-west")
        else:
            await asyncio.wait_for(put(clients["owner"], 2, {**evidence(users), "incident_hold": True}), 2)
        yield data[32:]

    response = await sender.post(url, content=send())
    assert response.status_code == status, event
    assert (await clients["owner"].get(OBJECTS)).json()["items"] == []
    async with get_session_factory()() as db:
        assert not await db.scalar(
            text(
                "SELECT 1 FROM tenant_control_events WHERE org_id=:org AND payload->>'action'='vault.created'"
            ),
            {"org": org},
        )


async def test_rotation_during_upload_uses_the_current_key_and_writes_one_receipt(customer, monkeypatch):
    org, _, clients, data = customer
    owner = clients["owner"]
    path = OBJECTS + "?command_id=rotate&expected_version=2"

    async def send():
        yield data[:32]
        ring = {
            "region": "fixture-east",
            "current": "second",
            "keys": {"second": base64.b64encode(os.urandom(32)).decode()},
        }
        monkeypatch.setenv("TENANT_KEYRING_JSON", json.dumps({org: ring}))
        yield data[32:]

    first = await owner.post(path, content=send())
    assert first.status_code == 201
    assert (await owner.post(path, content=data)).json() == first.json()
    assert (await owner.get(OBJECTS + "/rotate")).content == data
    assert len((await owner.get(OBJECTS)).json()["items"]) == 1
    async with get_session_factory()() as db:
        assert (
            await db.scalar(
                text(
                    "SELECT COUNT(*) FROM tenant_control_events "
                    "WHERE org_id=:org AND payload->>'action'='vault.created'"
                ),
                {"org": org},
            )
            == 1
        )


async def test_only_restricted_profile_may_deliver_the_original(customer, monkeypatch):
    _, users, clients, data = customer
    owner = clients["owner"]
    path = OBJECTS + "/source"
    response = await owner.post(OBJECTS + "?command_id=source&expected_version=2", content=data)
    assert response.status_code == 201
    assert (await owner.get(path)).content == data
    await put(owner, 2, {**evidence(users), "mode": "standard"})
    monkeypatch.delenv("ENTERPRISE_RESTRICTED")
    refused = await owner.get(path)
    assert refused.status_code == 409 and data not in refused.content
    await put(owner, 3, evidence(users))
    assert (await owner.get(path)).content == data


async def test_disabled_legal_owner_cannot_block_identity_only_recovery(customer, monkeypatch):
    org, users, clients, _ = customer
    owner, backup = clients["owner"], clients["engineering"]
    uid = users["engineering"]
    async with get_session_factory()() as db, db.begin():
        email = await db.scalar(text("SELECT email FROM users WHERE id=:uid"), {"uid": users["owner"]})
        await scim_service.create_or_update_user(
            db, org_id=org, payload={"userName": email, "roles": [{"value": "admin"}], "active": True}
        )
        await db.execute(
            text(
                "INSERT INTO user_two_step (user_id,secret_sealed,enabled_at) "
                "VALUES (:id,'fernet:v1:fixture',now())"
            ),
            {"id": uid},
        )
    owner.cookies.set(COOKIE_NAME, sign(users["owner"], proof="oidc_mfa"))
    backup.cookies.set(COOKIE_NAME, sign(uid, proof="local_mfa"))
    monkeypatch.setenv("SSO_ORG_ID", org)
    config = {**evidence(users), "identity": "oidc_mfa", "recovery_admin_id": uid, "incident_hold": True}
    await put(owner, 2, config)
    assert (await owner.post(ROOT + "/holds", json=cmd(3, reason="Preserve evidence"))).status_code == 200
    async with get_session_factory()() as db, db.begin():
        await scim_service.patch_user(
            db,
            org_id=org,
            user_id=str(users["owner"]),
            payload={"Operations": [{"op": "replace", "path": "active", "value": False}]},
        )
    assert (await owner.get(ROOT)).status_code in (401, 403, 404)
    page = ROOT + "/recovery?organization=" + org
    view = await backup.get(page)
    assert view.status_code == 200
    ticket = re.search(r'name="ticket" value="([a-f0-9]+)"', view.text)
    assert ticket
    result = await backup.post(page, data={"confirm": "restore", "ticket": ticket[1]})
    assert result.status_code == 200
    assert (await backup.post(page, data={"confirm": "restore", "ticket": ticket[1]})).status_code == 403
    state = (await backup.get(ROOT)).json()
    assert state["version"] == 5
    assert state["profile"]["legal_owner_id"] == users["owner"]
    assert state["profile"]["incident_hold"] and state["profile"]["identity"] == "local"
    assert state["holds"][0]["released_at"] is None
    assert (await backup.put(ROOT + "/profile", json=cmd(5, profile=evidence(users)))).status_code == 403
    assert (await owner.get(ROOT)).status_code in (401, 403, 404)
