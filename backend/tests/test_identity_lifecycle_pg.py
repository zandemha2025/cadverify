"""Directory changes across two organizations, existing sign-ins and a scheduled download."""
from __future__ import annotations

import asyncio
import os
import time
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException, Response
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, update
from src.api import scim, tenant_controls, usages
from src.auth import keys_api
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.auth.rate_limit import limiter
from src.db.engine import get_session_factory
from src.db.models import ApiKey, Membership, User
from src.services import org_saml_service, org_service, scim_service
from src.services.tenant_ingress import TenantIngress

from tests.test_usages_pg import API, body, cmd, grant, post
from tests.test_usages_pg import plant as plant  # noqa: PLC0414

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL")]
USERS = "/scim/v2/Users"
GROUP = "/scim/v2/Groups/role:member"
KEYS = "/api/v1/keys"
CONTROLS = "/api/v1/tenant-controls"


def client(app, **kwargs):
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test", **kwargs)


def auth(key):
    return {"Authorization": "Bearer " + key["secret"]}


async def active(directory, uid, enabled):
    result = await directory.patch(f"{USERS}/{uid}", json={
        "Operations": [{"op": "replace", "path": "active", "value": enabled}]})
    assert result.status_code == 200
    assert result.json()["active"] is enabled


async def role(org, uid):
    async with get_session_factory()() as db:
        return await db.scalar(select(Membership.org_role).where(
            Membership.user_id == uid, Membership.org_id == org))


@pytest_asyncio.fixture
async def workplace(plant, monkeypatch):
    tenant, users, _, _, _ = plant
    org = tenant["org"]
    monkeypatch.setenv("SSO_ORG_ID", org)
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(scim.router)
    app.include_router(keys_api.router)
    app.include_router(usages.router, prefix=API)
    app.include_router(tenant_controls.router, prefix=CONTROLS)
    app.add_middleware(TenantIngress)
    key = await keys_api.create_key(
        keys_api.CreateIn(name="Directory sync", scope="read_write", expires_in_days=30),
        Response(), user_id=users["owner"])
    async with client(app, headers=auth(key)) as directory:
        employee = await post(directory, USERS, {
            "userName": uuid4().hex + "@example.test", "active": True,
            "roles": [{"value": "member"}], "externalId": uuid4().hex})
        uid = users["employee"] = int(employee["id"])
        yield app, directory, org, uid, employee["userName"]


@pytest.mark.parametrize("verb", ["add", "replace"])
async def test_delayed_role_sync_cannot_restore_a_suspended_member(workplace, plant, verb):
    _, directory, org, uid, _ = workplace
    _, users, _, _, _ = plant
    await active(directory, uid, False)
    response = await directory.patch(GROUP, json={"Operations": [
        {"op": verb, "path": "members", "value": [{"value": str(uid)}]}]})
    assert response.status_code == 409
    assert response.json()["detail"]["scimType"] == "mutability"
    assert await role(org, uid) is None
    assert await role(org, users["engineering"]) == "member"
    await active(directory, uid, True)
    assert await role(org, uid) == "member"


@pytest.mark.parametrize("method", ["POST", "PUT"])
async def test_only_explicit_activation_restores_membership(workplace, method):
    _, directory, org, uid, email = workplace
    path = USERS if method == "POST" else f"{USERS}/{uid}"
    await active(directory, uid, False)
    for values in ({}, {"active": "false"}):
        response = await directory.request(method, path, json={"userName": email, **values})
        assert response.status_code in (200, 201)
        assert response.json()["active"] is False
        assert await role(org, uid) is None
    await active(directory, uid, True)
    assert await role(org, uid) == "viewer"


async def test_replace_follows_resource_id_across_an_email_change(workplace, plant):
    _, directory, org, uid, original = workplace
    _, users, _, _, _ = plant
    coworker = users["quality"]
    async with get_session_factory()() as db:
        taken = await db.scalar(select(User.email).where(User.id == coworker))
    path = f"{USERS}/{uid}"
    conflict = await directory.put(path, json={"userName": taken, "active": False})
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["scimType"] == "uniqueness"
    assert (await directory.get(path)).json()["userName"] == original
    assert await role(org, coworker) == "member"
    renamed = uuid4().hex + "@example.test"
    result = await directory.put(path, json={"userName": renamed, "active": "false"})
    assert result.status_code == 200
    assert result.json()["id"] == str(uid)
    assert (await directory.get(path)).json()["userName"] == renamed
    assert await role(org, uid) is None


async def test_delayed_sign_in_groups_leave_the_other_organization_active(workplace, plant):
    _, directory, org, uid, _ = workplace
    _, users, _, _, _ = plant
    async with get_session_factory()() as db:
        other = await db.scalar(select(User.current_org_id).where(User.id == users["other"]))
        db.add(Membership(user_id=uid, org_id=other, org_role="member"))
        await org_saml_service.create_saml_group_mapping(
            db, org, attribute_name="groups", group_value="Workshop", org_role="member",
            created_by=users["owner"])
        await db.commit()
    await active(directory, uid, False)
    await switch(uid, other)
    async with get_session_factory()() as db:
        outcome = await org_saml_service.apply_saml_group_assignment(db, uid, {"groups": ["Workshop"]})
        await db.commit()
        assert outcome.to_audit_detail()["status"] == "suspended"
        assert await db.scalar(select(User.current_org_id).where(User.id == uid)) == other
    assert await role(org, uid) is None
    assert await role(other, uid) == "member"


async def test_invite_waits_for_directory_reactivation(workplace, plant):
    _, directory, org, uid, email = workplace
    _, users, _, _, _ = plant
    async with get_session_factory()() as db:
        _, token = await org_service.create_invite(db, org, "admin", email, "admin", users["owner"])
        await db.commit()
    await active(directory, uid, False)
    for operation in (org_service.preview_invite, org_service.accept_invite):
        async with get_session_factory()() as db:
            with pytest.raises(HTTPException) as error:
                await operation(db, uid, token)
            assert error.value.status_code == 409
    assert await role(org, uid) is None
    await active(directory, uid, True)
    async with get_session_factory()() as db:
        assert (await org_service.preview_invite(db, uid, token))["already_member"]
        member, _, created, _ = await org_service.accept_invite(db, uid, token)
        assert not created and member.org_role == "member"
        await db.commit()


async def switch(uid, org):
    async with get_session_factory()() as db:
        await org_service.switch_org(db, uid, org)
        await db.commit()


async def test_two_sessions_keys_and_waiting_export_across_two_memberships(workplace, plant):
    app, directory, org, uid, _ = workplace
    _, users, clients, mesh, data = plant
    async with get_session_factory()() as db:
        other = await db.scalar(select(User.current_org_id).where(User.id == users["other"]))
        db.add(Membership(user_id=uid, org_id=other, org_role="member"))
        await db.commit()

    async def part_and_key(owner, site):
        part = await post(owner, API, body(mesh, site))
        path = API + "/" + part["id"]
        await grant(owner, path, uid, "read")
        key = await keys_api.create_key(
            keys_api.CreateIn(name="Download " + site, scope="read", expires_in_days=30),
            Response(), user_id=uid)
        await grant(owner, path, uid, "read", api_key_id=key["id"])
        return path, key

    await switch(uid, other)
    retained_path, second_key = await part_and_key(clients["other"], "B")
    await switch(uid, org)
    protected_path, key = await part_and_key(clients["owner"], "A")
    retained = retained_path + "/source?expected_version=1"
    protected = protected_path + "/source?expected_version=1"
    move = await directory.patch("/scim/v2/Groups/role:viewer", json={"Operations": [
        {"op": "add", "path": "members", "value": [{"value": str(uid)}]}]})
    assert move.status_code == 200 and await role(org, uid) == "viewer"

    async with (
        client(app, cookies={COOKIE_NAME: sign(uid)}) as desktop,
        client(app, cookies={COOKIE_NAME: sign(uid, int(time.time()) - 1)}) as mobile,
        client(app, headers=auth(key)) as integration,
        client(app, headers=auth(second_key)) as unaffected,
    ):
        for reader in (desktop, mobile, integration):
            assert (await reader.get(protected)).content == data

        due = asyncio.Event()

        async def scheduled_export():
            await due.wait()
            return await integration.get(protected)

        async with asyncio.TaskGroup() as jobs:
            waiting = jobs.create_task(scheduled_export())
            started = time.monotonic()
            await active(directory, uid, False)
            committed = time.monotonic()
            due.set()
            first = await asyncio.gather(*(r.get(protected) for r in (desktop, mobile, integration)))
        end = time.monotonic()
        responses = [*first, waiting.result()]
        statuses = [r.status_code for r in responses]
        assert statuses == [404, 404, 401, 401]
        for response in responses:
            assert data not in response.content and "Content-Disposition" not in response.headers
        print(f"Suspension request through four refusals {(end-started)*1000:.1f} ms, "
              f"after confirmation {(end-committed)*1000:.1f} ms, statuses {statuses}")

        await active(directory, uid, False)
        assert await role(org, uid) is None
        await switch(uid, other)
        for reader in (desktop, mobile, unaffected):
            assert (await reader.get(retained)).content == data
        await active(directory, uid, True)
        assert await role(org, uid) == "viewer"
        assert (await unaffected.get(retained)).content == data
        await switch(uid, org)
        assert (await integration.get(protected)).status_code == 401
        assert (await desktop.get(protected)).status_code == 404
        await grant(clients["owner"], protected_path, uid, "read")
        assert (await mobile.get(protected)).content == data
        assert (await integration.get(protected)).status_code == 401


@pytest.mark.parametrize("lifetime", [None, 365, 30])
async def test_directory_key_rotation_respects_tightened_policy(workplace, plant, lifetime):
    app, _, _, _, _ = workplace
    _, users, _, _, _ = plant
    async with client(app, cookies={COOKIE_NAME: sign(users["owner"])}) as owner:
        issued = await owner.post(KEYS, json={"name": "Sync", "scope": "read_write", "expires_in_days": lifetime})
        assert issued.status_code == 200
        old = issued.json()
        settings = await owner.put(CONTROLS + "/profile", json=cmd(
            0, profile={"legal_owner_id": users["owner"], "mode": "standard", "max_key_days": 30}))
        assert settings.status_code == 200
        async with client(app, headers=auth(old)) as sync:
            assert (await sync.get(USERS)).status_code == (200 if lifetime == 30 else 403)
            rotated = await owner.post(f"{KEYS}/{old['id']}/rotate")
            assert rotated.status_code == 200
            assert (await sync.get(USERS)).status_code == 401
        current = rotated.json()
        assert current["scope"] == "read_write" and current["expires_at"]
        remaining = datetime.fromisoformat(current["expires_at"]) - datetime.now(UTC)
        assert timedelta(days=29, hours=23) < remaining <= timedelta(days=30)
        inventory = (await owner.get(KEYS + "/org")).json()["keys"]
        replacement_row = next(row for row in inventory if row["id"] == current["id"])
        assert replacement_row["owner_user_id"] == users["owner"] and "secret" not in replacement_row
        async with client(app, headers=auth(current)) as replacement:
            assert (await replacement.get(USERS)).status_code == 200


async def test_directory_admin_uses_an_expiring_key_with_explicit_operations(workplace, plant):
    app, _, _, _, _ = workplace
    _, users, _, _, _ = plant
    async with client(app, cookies={COOKIE_NAME: sign(users["owner"])}) as owner:
        unbounded = (await owner.post(KEYS, json={"name": "Local report", "scope": "read_write"})).json()
        read = (await owner.post(KEYS, json={"name": "Directory report", "scope": "read",
                                           "expires_in_days": 30})).json()
        assert (await owner.get(KEYS)).status_code == 200
        assert (await owner.get(USERS)).status_code == 403
    async with client(app, headers=auth(unbounded)) as reports:
        assert (await reports.get(API)).status_code == 200
        assert (await reports.get(USERS)).status_code == 403
    async with client(app, headers=auth(read)) as reports:
        assert (await reports.get(USERS)).status_code == 200
        assert (await reports.post(USERS, json={"userName": "report@example.test"})).status_code == 403
        async with get_session_factory()() as db:
            await db.execute(update(ApiKey).where(ApiKey.id == read["id"]).values(scope=None))
            await db.commit()
        assert (await reports.get(API)).status_code == 200
        assert (await reports.get(USERS)).status_code == 403
        async with get_session_factory()() as db:
            await db.execute(update(ApiKey).where(ApiKey.id == read["id"]).values(
                scope="read", expires_at=datetime.now(UTC) - timedelta(minutes=1)))
            await db.commit()
        assert (await reports.get(USERS)).status_code == 401


@pytest.mark.parametrize("operation", ["issue", "rotate"])
@pytest.mark.parametrize("departure", ["directory", "leave"])
async def test_key_issuance_in_progress_finishes_before_departure(
    workplace, plant, operation, departure, monkeypatch
):
    app, directory, org, uid, _ = workplace
    _, users, _, _, _ = plant
    inserted, handoff = asyncio.Event(), asyncio.Event()
    insert = keys_api._insert_key

    async def pause_new_key(*args, **kwargs):
        result = await insert(*args, **kwargs)
        if kwargs["user_id"] == uid:
            inserted.set()
            await handoff.wait()
        return result

    async def depart():
        if departure == "directory":
            await active(directory, uid, False)
        else:
            async with get_session_factory()() as db:
                await org_service.remove_member(db, org, uid, actor_user_id=uid)
                await db.commit()

    async with client(app, cookies={COOKIE_NAME: sign(uid)}) as employee:
        payload = {"name": "Report reader", "scope": "read", "expires_in_days": 30}
        path = KEYS
        if operation == "rotate":
            original = await employee.post(KEYS, json=payload)
            assert original.status_code == 200
            path += f"/{original.json()['id']}/rotate"
        monkeypatch.setattr(keys_api, "_insert_key", pause_new_key)
        async with asyncio.timeout(15), asyncio.TaskGroup() as requests:
            issuing = requests.create_task(employee.post(path, json=payload if operation == "issue" else None))
            await inserted.wait()
            removal = requests.create_task(depart())
            await asyncio.wait([removal], timeout=0.35)
            async with client(app, cookies={COOKIE_NAME: sign(users["quality"])}) as colleague:
                independent = await colleague.post(KEYS, json=payload)
                assert independent.status_code == 200
            handoff.set()
        assert issuing.result().status_code == 200
        assert await role(org, uid) is None
        await active(directory, uid, True)
        async with client(app, headers=auth(issuing.result().json())) as previous:
            assert (await previous.get(API)).status_code == 401
        async with client(app, headers=auth(independent.json())) as unaffected:
            assert (await unaffected.get(API)).status_code == 200
        async with get_session_factory()() as db:
            outstanding = await db.scalar(select(ApiKey.id).where(
                ApiKey.org_id == org, ApiKey.user_id == uid, ApiKey.revoked_at.is_(None)))
            assert outstanding is None


async def test_suspension_during_issuance_does_not_move_a_key_to_the_other_organization(
    workplace, plant, monkeypatch
):
    app, _, org, uid, _ = workplace
    _, users, _, _, _ = plant
    async with get_session_factory()() as db:
        other = await db.scalar(select(User.current_org_id).where(User.id == users["other"]))
        db.add(Membership(user_id=uid, org_id=other, org_role="member"))
        await db.commit()

    started = asyncio.Event()
    membership = keys_api._active_membership

    async def starting(*args, **kwargs):
        started.set()
        return await membership(*args, **kwargs)

    monkeypatch.setattr(keys_api, "_active_membership", starting)
    async with client(app, cookies={COOKIE_NAME: sign(uid)}) as employee, get_session_factory()() as db:
        await scim_service.patch_user(db, org_id=org, user_id=str(uid), payload={
            "Operations": [{"op": "replace", "path": "active", "value": False}]})
        async with asyncio.timeout(15), asyncio.TaskGroup() as requests:
            issuing = requests.create_task(employee.post(KEYS, json={
                "name": "Workshop", "scope": "read", "expires_in_days": 30}))
            await started.wait()
            await asyncio.wait([issuing], timeout=0.35)
            await db.commit()
        assert issuing.result().status_code == 409
        assert await db.scalar(select(ApiKey.id).where(ApiKey.user_id == uid)) is None
        assert await role(other, uid) == "member"
