"""Owner decisions at a key change, using a private database and disposable local keys."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
from datetime import timedelta

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from src.db.engine import get_session_factory
from src.db.tenant_controls import ControlEvent, ControlledObject
from src.services import tenant_vault

from tests import test_tenant_controls_pg as controls
from tests import test_usages_pg as usages

lab = controls.lab
plant = usages.plant
ROOT = controls.ROOT
FILES = ROOT + "/objects"
pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="needs migrated PostgreSQL"),
]


def _key():
    return base64.b64encode(os.urandom(32)).decode()


@pytest_asyncio.fixture
async def vault(lab, monkeypatch):
    tenant, users, clients, _, data = lab
    org, owner = tenant["org"], clients["owner"]
    await controls.put(owner, 0, controls.evidence(users))
    rules = [{"data_class": "originals", "days": 5}, {"data_class": "backups", "days": 80}]
    response = await owner.put(ROOT + "/retention", json=usages.cmd(1, rules=rules))
    assert response.status_code == 200 and not response.json()["blockers"], response.text[:300]
    ring = {"region": "fixture-east", "current": "older_key",
            "keys": {"older_key": _key(), "newer_key": _key(), "next_key": _key()}}

    def configure(name):
        ring["current"] = name
        monkeypatch.setenv("TENANT_KEYRING_JSON", json.dumps({org: ring}))

    configure("older_key")
    response = await owner.post(FILES + "?command_id=stand&expected_version=2", content=data)
    assert response.status_code == 201
    configure("newer_key")
    return org, owner, users, clients, data, ring, configure


async def _inventory(owner):
    response = await owner.get(FILES)
    assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
    return response.json()


async def _stored(org, item="stand"):
    async with get_session_factory()() as session:
        row = await session.get(ControlledObject, (org, item))
        assert row is not None
        return row.key_version, row.nonce, row.ciphertext, row.created_at, row.digest, row.region, row.policy_version


async def _events(org):
    async with get_session_factory()() as session:
        payloads = await session.scalars(select(ControlEvent.payload).where(ControlEvent.org_id == org))
        return [event for event in payloads if event["action"] == "vault.reencrypted"]


async def test_an_active_key_does_not_mean_every_retained_file_is_readable(vault):
    org, owner, _, _, data, ring, configure = vault
    saved = await _stored(org)
    original = ring["keys"].pop("older_key")
    configure("newer_key")
    assert (await owner.get(ROOT + "/administration")).json()["key_available"] is True
    assert (await owner.get(FILES + "/stand")).status_code == 503
    assert (await owner.post(FILES + "?command_id=shelf&expected_version=2", content=data + b"second")).status_code == 201
    result = await _inventory(owner)
    assert result["key_counts"] == {"current": 1, "previous": 0, "unavailable": 1, "other_region": 0}
    assert [(r["id"], r["key_status"]) for r in result["items"]] == [("shelf", "current"), ("stand", "unavailable")]
    assert not any(item.get("rotation_target") for item in result["items"])
    assert await _stored(org) == saved
    ring["keys"]["older_key"] = original
    configure("newer_key")
    restored = await _inventory(owner)
    assert restored["key_counts"]["previous"] == 1
    assert (await owner.get(FILES + "/stand")).content == data
    assert all(name not in json.dumps(restored) for name in [*ring["keys"], *ring["keys"].values(), "nonce", "ciphertext"])


async def test_owner_renews_one_file_then_reads_without_the_old_key(vault):
    org, owner, _, _, data, ring, configure = vault
    before = await _stored(org)
    assert (await owner.get(FILES + "/stand")).content == data
    receipt = (await _inventory(owner))["items"][0]
    command = {"expected_version": 2, "target": receipt["rotation_target"]}
    responses = await asyncio.gather(*(owner.put(FILES + "/stand/encryption", json=command) for _ in range(2)))
    assert [r.status_code for r in responses] == [200, 200]
    assert responses[0].json() == responses[1].json()
    assert responses[0].json()["sha256"] == hashlib.sha256(data).hexdigest()
    renewed = await _stored(org)
    assert renewed[0] == "newer_key" and renewed[1] != before[1] and renewed[2] != before[2]
    assert renewed[3:] == before[3:] and data not in renewed[2]
    ring["keys"].pop("older_key")
    configure("newer_key")
    verified = await owner.get(FILES + "/stand")
    assert verified.status_code == 200 and verified.content == data
    assert verified.headers["x-content-sha256"] == receipt["sha256"]
    assert (await _inventory(owner))["key_counts"] == {
        "current": 1, "previous": 0, "unavailable": 0, "other_region": 0}
    events = await _events(org)
    assert len(events) == 1
    assert all(name not in json.dumps(events) for name in ["stand", "older_key", *ring["keys"], *ring["keys"].values()])


async def _request(owner):
    row = (await _inventory(owner))["items"][0]
    assert row["key_status"] == "previous"
    return {"expected_version": 2, "target": row["rotation_target"]}


async def test_cancel_after_the_audit_flush_leaves_the_original_readable(vault, monkeypatch):
    org, owner, _, _, data, _, _ = vault
    previous = await _stored(org)
    command = await _request(owner)
    emit = tenant_vault.control_event
    attempted = []

    async def stop(session, policy, actor, action, resource, **details):
        await emit(session, policy, actor, action, resource, **details)
        if action == "vault.reencrypted":
            row = await session.get(ControlledObject, (org, resource))
            attempted.append(row.ciphertext != previous[2])
            raise asyncio.CancelledError()

    with monkeypatch.context() as interrupted:
        interrupted.setattr(tenant_vault, "control_event", stop)
        with pytest.raises(asyncio.CancelledError):
            await owner.put(FILES + "/stand/encryption", json=command)
    assert attempted == [True]
    assert await _stored(org) == previous and not await _events(org)
    assert (await owner.get(FILES + "/stand")).content == data
    assert (await owner.put(FILES + "/stand/encryption", json=command)).status_code == 200
    assert len(await _events(org)) == 1


@pytest.mark.parametrize("change,expected", [
    ("source_offline", 503), ("target_offline", 503), ("source_replaced", 409),
    ("target_replaced", 409), ("another_rotation", 409), ("deployment_moved", 409),
])
async def test_configuration_change_preserves_the_prior_record(vault, monkeypatch, change, expected):
    org, owner, _, _, data, ring, configure = vault
    previous = await _stored(org)
    command = await _request(owner)
    with monkeypatch.context() as updated:
        settings = {**ring, "keys": dict(ring["keys"])}
        if change == "another_rotation":
            settings["current"] = "next_key"
        elif change == "deployment_moved":
            updated.setenv("DEPLOYMENT_DATA_REGION", "fixture-west")
        else:
            selected = "older_key" if change.startswith("source") else "newer_key"
            if change.endswith("offline"):
                del settings["keys"][selected]
            else:
                settings["keys"][selected] = _key()
        updated.setenv("TENANT_KEYRING_JSON", json.dumps({org: settings}))
        failed = await owner.put(FILES + "/stand/encryption", json=command)
        assert failed.status_code == expected, failed.text[:200]
        if change == "deployment_moved":
            inventory = await _inventory(owner)
            assert inventory["key_counts"]["other_region"] == 1
            assert not inventory["items"][0]["rotation_target"]
    assert await _stored(org) == previous and not await _events(org)
    configure("older_key")
    assert (await owner.get(FILES + "/stand")).content == data


@pytest.mark.parametrize("all_files", [True, False])
async def test_a_new_hold_stops_pending_and_renewed_requests(vault, all_files):
    org, owner, _, _, data, _, _ = vault
    previous = await _stored(org)
    command = await _request(owner)
    resource = None if all_files else hashlib.sha256(data).hexdigest()
    ok = await owner.post(ROOT + "/holds", json=usages.cmd(2, reason="Keep this copy", resource=resource))
    assert ok.status_code == 200
    receipt = (await _inventory(owner))["items"][0]
    assert receipt["held"] is True and receipt["rotation_target"] is None
    for version in (2, 3):
        result = await owner.put(FILES + "/stand/encryption", json={**command, "expected_version": version})
        assert result.status_code == 409
    assert await _stored(org) == previous and not await _events(org)


async def test_second_administrator_can_read_but_only_the_named_owner_can_renew(vault):
    org, owner, users, clients, data, _, _ = vault
    previous = await _stored(org)
    command = await _request(owner)
    async with get_session_factory()() as db, db.begin():
        await db.execute(text("UPDATE memberships SET org_role='admin' WHERE user_id=:id"), {"id": users["engineering"]})
    deputy = clients["engineering"]
    assert (await deputy.get(FILES + "/stand")).content == data
    assert not (await _inventory(deputy))["items"][0]["rotation_target"]
    assert (await deputy.put(FILES + "/stand/encryption", json=command)).status_code == 403
    assert (await _inventory(clients["other"]))["items"] == []
    assert (await clients["other"].get(FILES + "/stand")).status_code == 404
    assert await _stored(org) == previous and not await _events(org)


async def test_expiry_and_disposal_leave_no_renewal_target(vault, monkeypatch):
    org, owner, _, _, _, _, _ = vault
    command = await _request(owner)
    future = tenant_vault.now() + timedelta(days=6)
    monkeypatch.setattr(tenant_vault, "now", lambda: future)
    assert (await owner.put(FILES + "/stand/encryption", json=command)).status_code == 410
    expired = await _inventory(owner)
    assert expired["items"][0]["expired"] and not expired["items"][0]["rotation_target"]
    assert expired["key_counts"]["previous"] == 1
    assert (await owner.post(FILES + "/stand/dispose", json=usages.cmd(2))).status_code == 200
    disposed = await _inventory(owner)
    assert disposed["items"][0]["key_status"] == "disposed" and not any(disposed["key_counts"].values())
    assert (await owner.put(FILES + "/stand/encryption", json=command)).status_code == 410
    assert (await _stored(org))[2] is None and not await _events(org)


async def test_dependency_counts_include_files_beyond_the_current_page(vault):
    _, owner, _, _, data, _, _ = vault
    for index in range(25):
        created = await owner.post(
            FILES + f"?command_id=pad-{index}&expected_version=2", content=data + bytes([index]))
        assert created.status_code == 201
    first = await _inventory(owner)
    second = (await owner.get(FILES + "?offset=25")).json()
    assert first["has_more"] and len(first["items"]) == 25
    assert all(row["key_status"] == "current" for row in first["items"])
    assert [row["key_status"] for row in second["items"]] == ["previous"] and not second["has_more"]
    assert first["key_counts"] == second["key_counts"] == {
        "current": 25, "previous": 1, "unavailable": 0, "other_region": 0}


async def test_a_new_region_cannot_accept_or_move_an_existing_original(vault):
    org, owner, users, _, data, _, _ = vault
    previous = await _stored(org)
    command = await _request(owner)
    west = controls.evidence(users)
    west["region"] = "fixture-west"
    for entry in west["inventory"]:
        entry["region"] = west["region"]
    policy = await controls.put(owner, 2, west)
    assert policy["blockers"] == ["deployment_region"]

    async def stream():
        raise AssertionError("The unsupported region should stop intake before streaming.")
        yield data

    rejected = await owner.post(FILES + "?command_id=tray&expected_version=3", content=stream())
    assert rejected.status_code == 409
    inventory = await _inventory(owner)
    assert len(inventory["items"]) == 1 and inventory["key_counts"]["other_region"] == 1
    assert not inventory["items"][0]["rotation_target"]
    assert (await owner.get(FILES + "/stand")).status_code == 409
    moved = await owner.put(FILES + "/stand/encryption", json={**command, "expected_version": 3})
    assert moved.status_code == 409 and await _stored(org) == previous and not await _events(org)
    await controls.put(owner, 3, controls.evidence(users))
    assert (await owner.get(FILES + "/stand")).content == data
