"""Buyer audit stream. Only run against a disposable migrated PostgreSQL database."""

import asyncio
import csv
import hashlib
import io
import json
import os
from collections import Counter

import pytest
from sqlalchemy import select
from src.db.engine import get_session_factory
from src.db.models import AuditLog, Membership
from src.db.tenant_controls import AuditDelivery, ControlEvent
from src.services import tenant_audit
from src.services.audit_service import append_audit_entry
from src.services.usage_service import digest

from tests.test_tenant_controls_pg import ROOT, lab, profile, put  # noqa: F401
from tests.test_usages_pg import API, body, cmd, grant, plant, post  # noqa: F401

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        not os.getenv("DATABASE_URL", "").startswith("postgresql"),
        reason="requires migrated PostgreSQL",
    ),
]
AUDIT = ROOT + "/audit"
DELIVER = AUDIT + "/export"
NOTE = "Private drawings · رقم · 記録"


async def actions(lab):  # noqa: F811
    _, users, clients, mesh, data = lab
    owner = clients["owner"]
    await put(owner, 0, profile(users, region=NOTE))
    request = body(mesh)
    usage = await post(owner, API, request)
    assert (await post(owner, API, request))["id"] == usage["id"]
    path = API + "/" + usage["id"]
    permission = await grant(owner, path, users["engineering"], "read")
    source = await clients["engineering"].get(path + "/source?expected_version=1")
    assert source.content == data
    await post(owner, path + "/grants/" + permission["id"] + "/revoke", cmd(reason=NOTE), 200)
    assert (await clients["engineering"].get(path + "/source?expected_version=1")).status_code == 404
    update = cmd(1, requirements={"annual_volume": 500})
    assert (await owner.patch(path, json=update)).json()["version"] == 2
    held = await post(owner, ROOT + "/holds", cmd(1, reason=NOTE), 200)
    await post(
        owner,
        ROOT + "/holds/" + held["holds"][0]["id"] + "/release",
        cmd(2, reason=NOTE),
        200,
    )
    retention = cmd(3, rules=[{"data_class": "audit", "days": 90}])
    assert (await owner.put(ROOT + "/retention", json=retention)).status_code == 200
    await put(owner, 4, profile(users, incident_hold=True))
    return request, usage, update


async def test_ten_known_actions_preserve_actor_version_resource_and_delivery(lab):  # noqa: F811
    tenant, users, clients, mesh, _ = lab
    owner, other = clients["owner"], clients["other"]
    request, usage, update = await actions(lab)
    await put(other, 0, {"legal_owner_id": users["other"]})
    command = cmd(5)
    # The sender committed but the client lost the response before keeping a copy.
    assert (await owner.post(DELIVER, json=command)).status_code == 200
    status = (await owner.get(ROOT + "/administration")).json()["pending"]
    assert status["count"] == 10 and status["id"] == command["command_id"]
    first, replay = await asyncio.gather(*(post(owner, DELIVER, command, 200) for _ in range(2)))
    assert first == replay and first["digest"] == status["digest"]
    events = first["events"]
    assert len({r["id"] for r in events}) == 10
    assert Counter(row["action"] for row in events) == Counter(
        [
            "controls.profile",
            "usage.create",
            "usage.grant",
            "usage.source_access",
            "usage.revoke",
            "usage.edit",
            "controls.hold",
            "controls.release_hold",
            "controls.retention",
            "controls.profile",
        ]
    )
    assert digest({"events": events}) == first["digest"]
    indexed = {e["action"]: e for e in events}
    assert indexed["usage.create"]["revision"] == 1 and indexed["usage.edit"]["revision"] == 2
    assert len({e["resource"] for e in events if e["scope"] == "usage"}) == 1
    assert indexed["controls.hold"]["resource"] == indexed["controls.release_hold"]["resource"]
    assert indexed["controls.profile"]["resource"] != indexed["controls.hold"]["resource"]
    assert indexed["usage.source_access"]["principal"] != indexed["usage.grant"]["principal"]
    assert len({e["correlation"] for e in events}) == 10
    assert indexed["usage.edit"]["correlation"] != indexed["usage.edit"]["id"]
    assert all(digest({k: v for k, v in e.items() if k != "digest"}) == e["digest"] for e in events)
    readable = await owner.post(DELIVER, json={**command, "format": "csv"})
    assert hashlib.sha256(readable.content).hexdigest() == readable.headers["X-Audit-File-SHA256"]
    assert [e["id"] for e in csv.DictReader(io.StringIO(readable.text))] == [e["id"] for e in events]
    for private in (
        tenant["org"],
        mesh,
        NOTE,
        usage["id"],
        request["command_id"],
        update["command_id"],
    ):
        assert private not in json.dumps(first, ensure_ascii=False) and private not in readable.text
    assert (await owner.post(DELIVER, json=cmd(5))).status_code == 409
    assert (await owner.post(DELIVER, json={**command, "acknowledge": "0" * 64})).status_code == 409
    ack = {**command, "acknowledge": first["digest"]}
    assert (await other.post(DELIVER, json=ack)).status_code == 404
    for role in ("staff", "viewer", "engineering"):
        assert (await clients[role].get(AUDIT)).status_code == 403
        assert (await clients[role].post(DELIVER, json=ack)).status_code == 403
    event_id = events[0]["id"]
    assert (await other.get(AUDIT, params={"event_id": event_id})).json()["items"] == []
    matched = (await owner.get(AUDIT, params={"event_id": event_id})).json()
    assert matched["items"] == events[:1] and matched["delivery"] == {
        "id": first["id"],
        "acknowledged": False,
    }
    await put(owner, 5, profile(users))
    assert (await owner.post(DELIVER, json=ack)).status_code == 409
    ack["expected_version"] = 6
    assert (await post(owner, DELIVER, ack, 200))["acknowledged_at"]
    accepted = await post(owner, DELIVER, ack, 200)
    assert accepted["events"] == events and accepted["acknowledged_at"]
    assert (await owner.get(AUDIT, params={"event_id": event_id})).json()["delivery"]["acknowledged"]
    following = await post(owner, DELIVER, cmd(6), 200)
    assert [e["policy_version"] for e in following["events"]] == [6]
    assert following["events"][0]["id"] not in {e["id"] for e in events}


async def test_invalid_rehashed_event_cannot_be_sent_or_create_an_outbox_receipt(lab):  # noqa: F811
    tenant, users, clients, _, _ = lab
    owner = clients["owner"]
    await put(owner, 0, profile(users))
    async with get_session_factory()() as db:
        row = await db.scalar(select(ControlEvent).filter_by(org_id=tenant["org"]))
        row.payload = {**row.payload, "id": "0" * 26, "private": NOTE}
        row.digest = digest(row.payload)
        await db.commit()
    assert (await owner.get(AUDIT)).status_code == 409
    result = await owner.post(DELIVER, json=cmd(1))
    assert result.status_code == 409 and NOTE not in result.text
    assert (await owner.get(ROOT + "/administration")).json()["pending"] is None


async def test_controlled_writes_use_a_fixed_projection(lab):  # noqa: F811
    tenant, users, clients, _, _ = lab
    await put(clients["owner"], 0, profile(users))
    async with get_session_factory()() as db:
        for action in (
            "imports.published",
            "quality.review",
            "evidence.quarantine",
            "planning.saved",
            "usage.legacy_backfill",
        ):
            system = action.endswith("backfill")
            await append_audit_entry(
                db,
                None if system else users["owner"],
                action,
                "record",
                NOTE,
                {"private": NOTE, "key_id": 0 if system else 8, "version": 2},
                org_id=tenant["org"],
            )
        await db.commit()
    events = (await clients["owner"].get(AUDIT)).json()["items"]
    assert len(events) == 6 and NOTE not in json.dumps(events, ensure_ascii=False)
    index = {e["action"]: e for e in events}
    assert index["usage.legacy_backfill"]["actor_type"] == "system"
    assert index["planning.saved"]["actor_type"] == "key"
    assert index["quality.review"]["revision"] == 2


async def test_csv_contains_no_formula_at_any_line_start():
    data = tenant_audit.csv_bytes([{"reason": "hold\n =formula\r@text"}])
    assert b"\n' =formula\r'@text" in data


async def test_outbox_after_33000_delivered_events(lab):  # noqa: F811
    from sqlalchemy import insert
    from src.services.usage_access import now
    from ulid import ULID

    tenant, users, clients, _, _ = lab
    owner = clients["owner"]
    await put(owner, 0, profile(users))
    org = tenant["org"]
    # Exercise a queue longer than the database driver's parameter limit. Insert
    # already acknowledged historical batches in the same shape as the outbox.
    async with get_session_factory()() as db:
        original = await db.scalar(select(ControlEvent).filter_by(org_id=org))
        for page in range(66):
            ids = [str(ULID()) for _ in range(500)]
            payloads = [{**original.payload, "id": uid, "correlation": uid} for uid in ids]
            events = [{**e, "digest": digest(e)} for e in payloads]
            await db.execute(
                insert(ControlEvent),
                [
                    {"org_id": org, "id": e["id"], "payload": e, "digest": r["digest"]}
                    for e, r in zip(payloads, events, strict=True)
                ],
            )
            db.add(
                AuditDelivery(
                    org_id=org,
                    id="history" + str(page),
                    requested_by=users["owner"],
                    event_ids=ids,
                    digest=digest({"events": events}),
                    acknowledged_at=now(),
                )
            )
        identifier = original.id
        await db.commit()
    delivery = await post(owner, DELIVER, cmd(1), 200)
    assert [e["id"] for e in delivery["events"]] == [identifier]
    page = (await owner.get(AUDIT)).json()
    assert page["counts"] == {
        "recorded": 33001,
        "acknowledged": 33000,
        "pending": 1,
        "queued": 0,
    }
    assert len(page["deliveries"]) == 25 and page["has_more"]
    next_page = (await owner.get(AUDIT, params={"offset": 25})).json()
    assert len({row["id"] for row in page["deliveries"] + next_page["deliveries"]}) == 50


async def test_admin_handoff_keeps_both_pseudonyms_and_rechecks_membership(lab):  # noqa: F811
    tenant, users, clients, _, _ = lab
    owner, deputy = clients["owner"], clients["quality"]
    await put(owner, 0, profile(users))

    async def role(name):
        async with get_session_factory()() as db:
            member = await db.scalar(
                select(Membership).filter_by(org_id=tenant["org"], user_id=users["quality"])
            )
            member.org_role = name
            await db.commit()

    await role("admin")
    command = cmd(1)
    delivery = await post(owner, DELIVER, command, 200)
    assert await post(deputy, DELIVER, command, 200) == delivery
    ack = {**command, "acknowledge": delivery["digest"]}
    await role("member")
    assert (await deputy.post(DELIVER, json=ack)).status_code == 403
    assert (await owner.get(ROOT + "/administration")).json()["pending"]
    await role("admin")
    a, b = await asyncio.gather(*(post(deputy, DELIVER, ack, 200) for _ in range(2)))
    assert a == b
    review = (await owner.get(AUDIT)).json()
    evidence = review["deliveries"][0]
    assert evidence["requested_by"] == delivery["events"][0]["principal"]
    assert evidence["acknowledged_by"] and evidence["acknowledged_by"] != evidence["requested_by"]
    assert evidence["acknowledged_at"] == a["acknowledged_at"]
    assert review["counts"] == {
        "recorded": 1,
        "acknowledged": 1,
        "pending": 0,
        "queued": 0,
    }
    assert (await clients["other"].get(AUDIT)).json()["deliveries"] == []
    async with get_session_factory()() as db:
        rows = list(
            await db.scalars(select(AuditLog).filter_by(org_id=tenant["org"], resource_type="audit_delivery"))
        )
    assert sorted(row.action for row in rows) == [
        "monitor.acknowledged",
        "monitor.prepared",
    ]
    assert all(
        command["command_id"] not in str(row.detail_json) and "@" not in row.user_email for row in rows
    )


async def test_same_event_cannot_be_counted_by_multiple_acknowledgments(lab):  # noqa: F811
    tenant, users, clients, _, _ = lab
    owner = clients["owner"]
    await put(owner, 0, profile(users))
    command = cmd(1)
    batch = await post(owner, DELIVER, command, 200)
    await post(owner, DELIVER, {**command, "acknowledge": batch["digest"]}, 200)
    async with get_session_factory()() as db:
        row = await db.get(AuditDelivery, (tenant["org"], command["command_id"]))
        db.add(
            AuditDelivery(
                org_id=tenant["org"],
                id="doubled",
                requested_by=users["owner"],
                event_ids=row.event_ids,
                digest=row.digest,
                acknowledged_at=row.acknowledged_at,
            )
        )
        await db.commit()
    assert (await owner.get(AUDIT)).status_code == 409
    assert (await owner.post(DELIVER, json=cmd(1))).status_code == 409


async def test_signed_event_fields_match_tenant(lab):  # noqa: F811
    tenant, users, clients, _, _ = lab
    owner = clients["owner"]
    await put(owner, 0, profile(users))
    async with get_session_factory()() as db:
        row = await db.scalar(select(ControlEvent).filter_by(org_id=tenant["org"]))
        original = row.payload
        for invalid in (
            {"id": "0" * 26},
            {"tenant": "0" * 64},
            {"scope": "other"},
            {"principal": "customer"},
            {"private": NOTE},
            {"action": "controls." + NOTE},
            {"result": "transferred"},
            {"utc": "2022-01-01"},
        ):
            row.payload = {**original, **invalid}
            row.digest = digest(row.payload)
            await db.commit()
            assert (await owner.get(AUDIT)).status_code == 409
            assert (await owner.post(DELIVER, json=cmd(1))).status_code == 409
            assert (await owner.get(ROOT + "/administration")).json()["pending"] is None


async def test_lost_receipt_preserves_batch(lab, monkeypatch):  # noqa: F811
    from fastapi import HTTPException

    _, users, clients, _, _ = lab
    owner = clients["owner"]
    await put(owner, 0, profile(users))
    command = cmd(1)
    first = await post(owner, DELIVER, command, 200)

    async def offline(*args, **kwargs):
        raise HTTPException(503, "Journal unavailable")

    monkeypatch.setattr(tenant_audit, "append_audit_entry", offline)
    result = await owner.post(DELIVER, json={**command, "acknowledge": first["digest"]})
    assert result.status_code == 503
    assert await post(owner, DELIVER, command, 200) == first
    assert (await owner.get(AUDIT)).json()["counts"]["pending"] == 1


async def test_unacknowledged_page_stays_fixed_while_new_events_arrive(lab):  # noqa: F811
    from src.db.tenant_controls import TenantPolicy
    from src.services.tenant_controls import control_event

    tenant, users, clients, _, _ = lab
    owner = clients["owner"]
    await put(owner, 0, profile(users))
    async with get_session_factory()() as db:
        policy = await db.get(TenantPolicy, tenant["org"])
        for n in range(500):
            await control_event(
                db, policy, users["owner"], "engineering.preview", "part-" + str(n), revision=1
            )
        await db.commit()
    command = cmd(1)
    batch = await post(owner, DELIVER, command, 200)
    assert len(batch["events"]) == 500
    await put(owner, 1, profile(users))
    assert (await owner.post(DELIVER, json=command)).status_code == 409
    command["expected_version"] = 2
    assert await post(owner, DELIVER, command, 200) == batch
    status = (await owner.get(AUDIT)).json()["counts"]
    assert status == {"recorded": 502, "acknowledged": 0, "pending": 500, "queued": 2}
    await post(owner, DELIVER, {**command, "acknowledge": batch["digest"]}, 200)
    rest = await post(owner, DELIVER, cmd(2), 200)
    assert len(rest["events"]) == 2
    assert len({row["id"] for row in batch["events"] + rest["events"]}) == 502


async def test_history_does_not_credit_changed_identifiers_to_an_administrator(lab):  # noqa: F811
    tenant, users, clients, _, _ = lab
    owner = clients["owner"]
    await put(owner, 0, profile(users))
    command = cmd(1)
    result = await post(owner, DELIVER, command, 200)
    await post(owner, DELIVER, {**command, "acknowledge": result["digest"]}, 200)
    await put(owner, 1, profile(users))
    recent = (await owner.get(AUDIT)).json()["items"][0]["id"]
    async with get_session_factory()() as db:
        row = await db.get(AuditDelivery, (tenant["org"], result["id"]))
        row.requested_by = users["quality"]
        await db.commit()
        assert (await owner.get(AUDIT)).status_code == 409
        row.requested_by = users["owner"]
        row.event_ids = [recent]
        await db.commit()
        assert (await owner.get(AUDIT)).status_code == 409
        assert (await owner.post(DELIVER, json=cmd(2))).status_code == 409
