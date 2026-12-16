"""Executable incident and recovery exercise. Invoke through tenant_recovery.py only."""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import time
import zipfile
from contextlib import AsyncExitStack
from datetime import timedelta
from pathlib import Path

import pytest
import trimesh
from fastapi import FastAPI, Response
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from src.api import supplier_evidence
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.db.engine import dispose_engine, get_session_factory
from src.db.models import CostDecision, Job, User
from src.services.source_artifact_service import save_source_artifact
from src.services.tenant_recovery import checkpoint, replay_offline, verify_offline
from src.services.usage_access import SEATS, now
from tests.test_supplier_evidence_pg import receipt, success
from tests.test_tenant_controls_pg import ROOT, evidence, lab, put
from tests.test_usages_pg import API, body, cmd, grant, plant, post

LAB = Path(os.environ["TENANT_RECOVERY_LAB"])
SOURCE = f"postgresql://drill@localhost/pilot?host={LAB}"
if (not LAB.as_posix().startswith("/tmp/sc-recovery-") or not (LAB / "pg/PG_VERSION").is_file()
        or os.environ["DATABASE_URL"] != SOURCE or "RESTORE_DRILL_ALLOW_REMOTE" in os.environ
        or "RESTORE_DRILL_MODE" in os.environ):
    raise RuntimeError("Use the private tenant recovery runner")


def local_only(event, args):
    if event == "socket.connect" and not str(args[1]).startswith(str(LAB) + "/"):
        raise RuntimeError("Recovery drills may connect only to their own database socket")


sys.addaudithook(local_only)

OBJECTS = ROOT + "/objects"
TABLES = ("usage_designs", "part_usages", "decision_usages", "usage_reviews", "usage_grants", "tenant_data_holds",
          "tenant_controlled_objects", "tenant_control_events", "tenant_audit_deliveries", "supplier_replies",
          "supplier_invitations", "supplier_transfers",
          "supplier_cost_evidence", "supplier_evidence_reviews", "jobs")


def pg(*args):
    subprocess.run([*args, "-U", "drill", "-h", str(LAB)], check=True)


def backup(name):
    pg("pg_dump", "-Fc", "--no-owner", "--file", str(LAB / name), "pilot")


async def restore(name, monkeypatch, *, dump=None):
    await dispose_engine()
    pg("createdb", name)
    pg("pg_restore", "--exit-on-error", "--no-owner", "-d", name, str(LAB / (dump or name)))
    monkeypatch.setenv("DATABASE_URL", SOURCE.replace("/pilot?", f"/{name}?"))


async def counts():
    async with get_session_factory()() as db:
        return {name: await db.scalar(text("SELECT count(*) FROM " + name)) for name in TABLES}


async def revision(clients, users, mesh, label):
    request = body(mesh, "Site-01")
    request["design"].update(revision=label, evidence="Synthetic drawing " + label)
    owner = clients["owner"]
    usage = await post(owner, API, request)
    path = API + "/" + usage["id"]
    await grant(owner, path, users["owner"], "release")
    for seat in SEATS:
        await grant(owner, path, users[seat], "read")
        await grant(owner, path, users[seat], seat)
    decision = await post(owner, path + "/decisions", cmd(rerun=True))
    assert decision["reason_code"] == "approval"
    return dict(usage_id=usage["id"], usage_version=1, decision_id=decision["id"],
                snapshot_hash=decision["snapshot_hash"], recipient_id=users["other"], facility_id="Shop-01",
                supplier_group="Group1", expires_at=(now() + timedelta(days=5)).isoformat(),
                permissions=["preview", "zip", "cad", "reply"])


async def review(clients, spec, seat, action="approve", status=200):
    path = f"{API}/{spec['usage_id']}/decisions/{spec['decision_id']}/reviews"
    return await post(clients[seat], path, cmd(seat=seat, action=action, snapshot_hash=spec["snapshot_hash"],
                                               reason="Compared manifest and drawing"), status)


async def download(supplier, invitation, mesh, revision):
    response = await supplier.get(f"/inbox/{invitation['id']}/download.zip")
    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        record = json.loads(archive.read("request.json"))
        assert record["manifest_sha256"] == invitation["manifest_sha256"]
        assert record["revision"] == revision
        assert hashlib.sha256(archive.read("part.stl")).hexdigest() == record["cad_sha256"] == mesh
        assert archive.read("request.pdf").startswith(b"%PDF-")
    return hashlib.sha256(response.content).hexdigest()


async def deny(supplier, invitation):
    path = f"/inbox/{invitation['id']}"
    for suffix in ("", "/download.zip", "/cad/1"):
        assert (await supplier.get(path + suffix)).status_code == 404
    response = await supplier.post(path + "/actions", json=dict(action="question", message="Retry", idempotency_key="retry"))
    assert response.status_code == 404


async def setup(tenant, users, clients, data, monkeypatch):
    owner = clients["owner"]
    await put(owner, 0, evidence(users))
    rules = [{"data_class": "originals", "days": 1},
             {"data_class": "backups", "days": 90, "method": "provider_disposal"}]
    assert not success(await owner.put(ROOT + "/retention", json=cmd(1, rules=rules)))["blockers"]
    ring = dict(region="fixture-east", current="one", keys={"one": base64.b64encode(os.urandom(32)).decode()})
    monkeypatch.setenv("TENANT_KEYRING_JSON", json.dumps({tenant["org"]: ring}))
    for name, content in (("held", data), ("disposed", data + b"disposable")):
        result = await owner.post(OBJECTS + f"?command_id={name}&expected_version=2", content=content)
        assert result.status_code == 201
    async with get_session_factory()() as db:
        await db.execute(text("UPDATE tenant_controlled_objects SET created_at=now()-interval '2 days' "
                              "WHERE org_id=:org AND id='disposed'"), {"org": tenant["org"]})
        db.add(Job(user_id=users["owner"], org_id=tenant["org"], job_type="recheck", status="queued"))
        await db.commit()
        return await db.scalar(select(User.email).where(User.id == users["other"]))


async def incident(lab, buyers, report, email):
    from src.auth.keys_api import CreateIn, create_key
    from src.services import cost_decision_service, org_service

    tenant, users, clients, mesh, _ = lab
    owner, buyer, supplier = clients["owner"], buyers["owner"], buyers["other"]
    # Vault enrollment required restriction. Only standard synthetic data is released.
    standard = {**evidence(users), "mode": "standard"}
    await put(owner, 2, standard)
    await create_key(CreateIn(name="disposable", expires_in_days=30), Response(), user_id=users["owner"])
    async with get_session_factory()() as db, db.begin():
        await cost_decision_service.create_share(tenant["source"], users["owner"], db)
    original = await revision(clients, users, mesh, "B")
    path = API + "/" + original["usage_id"]
    viewer = await grant(owner, path, users["viewer"], "read")
    for seat in SEATS:
        await review(clients, original, seat)
    identity = success(await supplier.get("/identity"))
    contact = dict(email=email, facility_id="Shop-01", supplier_group="Group1", verification_ref="fixture-check",
                   proof=identity["proof"], contact_label="Quote desk", expires_at=(now() + timedelta(days=30)).isoformat())
    success(await buyer.post("/contacts", json=contact))
    first = success(await buyer.post("/invitations", json=original))
    timeline = report["timeline"]
    checksum = await download(supplier, first, mesh, "B")
    timeline["manifest_B_received"] = now()
    backup("earlier")
    async with get_session_factory()() as db, db.begin():
        org = tenant["org"]
        await org_service.remove_member(db, org, users["staff"], users["owner"])
        await db.execute(text("UPDATE api_keys SET revoked_at=now() WHERE org_id=:org"), {"org": org})
        await db.execute(text("UPDATE cost_decisions SET share_revoked_at=now() WHERE org_id=:org "
                              "AND share_short_id IS NOT NULL"), {"org": org})
    message = dict(action="question", message="Wrong drawing. Expected C, received B.", idempotency_key="wrong")
    success(await supplier.post(f"/inbox/{first['id']}/actions", json=message))
    timeline["reported"] = now()
    assert "Expected C" in (await buyer.get("/invitations/" + first["id"])).text
    timeline["detected"] = now()
    await put(owner, 3, {**standard, "incident_hold": True})
    await deny(supplier, first)
    await review(clients, original, "quality", "withdraw")
    await review(clients, original, "quality", status=409)
    assert success(await buyer.delete("/invitations/" + first["id"]))["status"] == "revoked"
    await post(owner, path + "/grants/" + viewer["id"] + "/revoke", cmd(reason="Incident"), 200)
    await post(owner, ROOT + "/holds", cmd(4, resource=mesh, reason="Preserve drawing B"), 200)
    await post(owner, ROOT + "/holds", cmd(5, resource=first["manifest_sha256"], reason="Preserve manifest and transfers"), 200)
    timeline["contained"] = now()
    releases = success(await buyer.get("/invitations"))["invitations"]
    assert [(x["recipient_id"], x["revision"]) for x in releases] == [(users["other"], "B")]
    assert not success(await supplier.get("/invitations"))["invitations"]
    assert success(await clients["other"].get(ROOT))["version"] == 0
    history = success(await buyer.get("/invitations/" + first["id"] + "/transfers"))["transfers"]
    assert [(r["actor_id"], r["artifact_sha256"]) for r in history if r["outcome"] == "released"] == [
        (users["other"], checksum)]
    report["reconciled"] = dict(recipients=1, released=1, local_bodies=1, zip_sha256=checksum,
                                manifest_sha256=first["manifest_sha256"], prior_copies_recallable=False)
    await put(owner, 6, standard)
    assert (await owner.post(OBJECTS + "/held/dispose", json=cmd(7))).status_code == 409
    assert (await post(owner, OBJECTS + "/disposed/dispose", cmd(7), 200))["state"] == "disposed"
    assert not success(await owner.get(path))["decision"]["release_ready"]
    assert (await buyer.post("/invitations", json=original)).status_code == 409
    replacement_data = trimesh.creation.box(extents=[80, 60, 18]).export(file_type="stl")
    replacement_mesh = hashlib.sha256(replacement_data).hexdigest()
    assert replacement_mesh != mesh
    await save_source_artifact(tenant["org"], replacement_mesh, "replacement.stl", replacement_data)
    async with get_session_factory()() as db, db.begin():
        db.add(CostDecision(user_id=users["owner"], org_id=tenant["org"], mesh_hash=replacement_mesh,
                            params_hash="fixture", engine_version="legacy", filename="replacement.stl",
                            file_type="stl", result_json={"estimates": []}))
    report["drawings"] = {"B": mesh, "C": replacement_mesh}
    changed = await revision(clients, users, replacement_mesh, "C")
    changed["previous_id"] = first["id"]
    assert (await buyer.post("/invitations", json=changed)).status_code == 409
    for seat in SEATS:
        await review(clients, changed, seat)
    replacement = success(await buyer.post("/invitations", json=changed))
    assert replacement["previous_id"] == first["id"] and replacement["revision"] == "C"
    await deny(supplier, first)
    report["replacement_download_sha256"] = await download(supplier, replacement, replacement_mesh, "C")
    timeline["verified_replacement"] = now()
    row = receipt({**changed, "cad": replacement_mesh}, revision="C", inspection="fai_as9102")
    staged = success(await buyer.post("/imports/preview", json={"rows": [row]}))
    assert staged["rows"][0]["status"] == "ready"
    success(await buyer.post("/imports/" + staged["id"] + "/commit"))
    item, = success(await buyer.get("/register"))["records"]
    accepted = await buyers["purchasing"].post("/register/" + item["id"] + "/review",
                    json={"decision": "accepted", "reason": "Synthetic evidence for restored project"})
    assert success(accepted)["eligible"]
    # Interrupt delivery after the server has recorded it but before acknowledgment.
    request = cmd(success(await owner.get(ROOT))["version"])
    exported = await post(owner, ROOT + "/audit/export", request, 200)
    assert exported["events"] and exported["acknowledged_at"] is None
    return first, replacement, replacement_data, (request, exported)


async def restore_earlier(lab, supplier, old, journal, monkeypatch):
    tenant, users, clients, _, _ = lab
    await restore("earlier", monkeypatch)
    org = tenant["org"]
    async with get_session_factory()() as db:
        with pytest.raises(ValueError, match="disconnected"):
            await replay_offline(db, org, journal)
        monkeypatch.setenv("TENANT_RECOVERY_OFFLINE", "1")
        with pytest.raises(ValueError, match="Invalid"):
            await replay_offline(db, org, {**journal, "records": {**journal["records"], "disposed": []}})
        with pytest.raises(ValueError, match="Invalid"):
            await replay_offline(db, "unrelated", journal)
        with pytest.raises(ValueError, match="differ"):
            await verify_offline(db, org, journal)
        # A conflict after membership, key and hold processing must roll them all back.
        updated = await db.execute(text("UPDATE tenant_controlled_objects SET digest=repeat('0',64) "
                                        "WHERE org_id=:org AND id='disposed'"), {"org": org})
        assert updated.rowcount == 1
        before = await checkpoint(db, org)
        with pytest.raises(ValueError, match="Conflicting object"):
            await replay_offline(db, org, journal)
        await db.flush()
        assert await checkpoint(db, org) == before
        await db.rollback()
        changes = await replay_offline(db, org, journal)
        assert changes == {"holds": 2, "grants": 1, "invitations": 1, "disposed": 1, "withdrawn_decisions": 1,
                           "memberships": 1, "keys": 1, "public_links": 1}
        await db.commit()
    owner = clients["owner"]
    assert success(await owner.get(ROOT))["profile"]["incident_hold"]
    assert (await owner.get(API + "/" + old["usage_id"])).status_code == 409
    async with get_session_factory()() as db:
        assert not any((await replay_offline(db, org, journal)).values())
        assert not await db.scalar(text("SELECT 1 FROM memberships WHERE org_id=:org AND user_id=:uid"),
                                   {"org": org, "uid": users["staff"]})
        assert not await db.scalar(text("SELECT 1 FROM api_keys WHERE org_id=:org AND revoked_at IS NULL"), {"org": org})
        assert not await db.scalar(text("SELECT 1 FROM cost_decisions WHERE org_id=:org "
                                        "AND share_short_id IS NOT NULL AND share_revoked_at IS NULL"), {"org": org})
        assert await db.scalar(text("SELECT 1 FROM memberships WHERE user_id=:uid"), {"uid": users["other"]})
    await deny(supplier, old)
    assert (await clients["viewer"].get(API + "/" + old["usage_id"])).status_code == 409
    assert (await owner.get(OBJECTS + "/disposed")).status_code == 409
    assert success(await owner.get(OBJECTS + "/held/disposal"))["held"]
    monkeypatch.delenv("TENANT_RECOVERY_OFFLINE")
    return changes


async def challenge_copy(org, journal, monkeypatch):
    # These changes only touch a disposable third copy. Discard every attempt.
    await restore("challenge", monkeypatch, dump="consistent")
    probes = {
        "hold": "UPDATE tenant_data_holds SET resource=repeat('0',64) WHERE org_id=:org "
                "AND id=(SELECT min(id) FROM tenant_data_holds WHERE org_id=:org)",
        "tombstone": "UPDATE tenant_controlled_objects SET disposed_at=NULL WHERE org_id=:org AND id='disposed'",
        "file": "UPDATE tenant_controlled_objects SET ciphertext=NULL WHERE org_id=:org AND id='held'",
        "event": "UPDATE tenant_control_events SET payload=payload || jsonb_build_object('action','wrong.fixture') "
                 "WHERE org_id=:org AND id=(SELECT min(id) FROM tenant_control_events WHERE org_id=:org)",
        "delivery": "UPDATE tenant_audit_deliveries SET acknowledged_at=now() WHERE org_id=:org",
        "receipt": "UPDATE audit_log SET action='monitor.acknowledged' WHERE org_id=:org "
                   "AND resource_type='audit_delivery'",
        "policy": "UPDATE tenant_policies SET retention='{}' WHERE org_id=:org",
    }
    for sql in probes.values():
        async with get_session_factory()() as db:
            changed = await db.execute(text(sql), {"org": org})
            assert changed.rowcount == 1
            with pytest.raises(ValueError, match="differ"):
                await verify_offline(db, org, journal)
            await db.rollback()
    return sorted(probes)


async def restore_current(lab, buyers, old, approved, replacement_data, audit, journal, monkeypatch, report):
    tenant, _, clients, _, data = lab
    monkeypatch.setenv("TENANT_RECOVERY_OFFLINE", "1")
    report["refused_changes"] = await challenge_copy(tenant["org"], journal, monkeypatch)
    await restore("consistent", monkeypatch)
    async with get_session_factory()() as db:
        await db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
        await verify_offline(db, tenant["org"], journal)
    monkeypatch.delenv("TENANT_RECOVERY_OFFLINE")
    owner, buyer, supplier = clients["owner"], buyers["owner"], buyers["other"]
    assert await counts() == report["counts"]
    request, exported = audit
    replay = await post(owner, ROOT + "/audit/export", request, 200)
    assert replay == exported
    assert len(replay["events"]) == report["counts"]["tenant_control_events"] <= 500
    report["audit_replay"] = {"count": len(replay["events"]), "digest": replay["digest"],
                              "acknowledged": replay["acknowledged_at"] is not None}
    current = success(await owner.get(ROOT))
    assert current["profile"]["mode"] == "standard"
    assert (await owner.get(OBJECTS + "/held")).status_code == 409
    restricted = await put(owner, current["version"], {**current["profile"], "mode": "restricted"})
    assert (await owner.get(OBJECTS + "/held")).status_code == 503
    monkeypatch.setenv("TENANT_KEYRING_JSON", (LAB / "keyring").read_text())
    shutil.copytree(LAB / "copy", LAB / "recovered")
    monkeypatch.setenv("OBJECT_STORE_LOCAL_ROOT", str(LAB / "recovered"))
    assert (await owner.get(OBJECTS + "/held")).content == data
    assert (await clients["other"].get(OBJECTS + "/held")).status_code == 404
    assert (await owner.get(OBJECTS + "/disposed")).status_code == 410
    assert success(await owner.get(OBJECTS + "/held/disposal"))["held"]
    assert len(success(await owner.get(ROOT))["holds"]) == 2
    restored = await put(owner, restricted["version"], current["profile"])
    assert restored["holds"] == current["holds"] and restored["profile"] == current["profile"]
    assert (await owner.get(OBJECTS + "/held")).status_code == 409
    async with get_session_factory()() as db:
        assert await db.scalar(select(Job.status).filter_by(org_id=tenant["org"])) == "queued"
        assert await db.scalar(text("SELECT ciphertext IS NULL AND disposed_at IS NOT NULL "
                                    "FROM tenant_controlled_objects WHERE id='disposed'"))
        assert await db.scalar(text("SELECT marker FROM restore_point")) == report["restore_point_utc"]
    quote, = success(await buyer.get("/register"))["records"]
    assert quote["status"] == "accepted" and quote["eligible"]
    assert (await clients["viewer"].get(API + "/" + old["usage_id"])).status_code == 404
    assert (await clients["other"].get(API + "/" + approved["usage_id"])).status_code == 404
    await deny(supplier, old)
    assert not success(await owner.get(API + "/" + old["usage_id"]))["decision"]["release_ready"]
    assert (await owner.get(API + "/" + old["usage_id"] + "/source?expected_version=1")).content == data
    report["restored_download_sha256"] = await download(supplier, approved, report["drawings"]["C"], "C")
    path = API + "/" + approved["usage_id"]
    assert (await owner.get(path + "/source?expected_version=1")).content == replacement_data
    check = await post(owner, path + "/decisions", cmd(rerun=True, expected_decision_id=approved["decision_id"]))
    assert check["snapshot"]["result"]["estimates"] and not check["release_ready"]
    await deny(supplier, approved)


@pytest.mark.asyncio
async def test_recovery_and_containment(lab, monkeypatch):
    tenant, users, clients, _, data = lab
    report = {"scope": "Synthetic local database and files, simulated identities and ephemeral keys",
              "roles": {"technical_lead": "on-call engineer", "alternate": "backup engineer",
                        "privacy": "privacy officer", "buyer": "project owner", "communications": "incident lead"},
              "timeline": {}, "follow_up": {"release_team": "Keep wrong-revision regression",
              "operations": "Validate provider backups and hold enforcement before staging",
              "privacy": "Confirm clocks with counsel and buyer before any notice"}}
    app = FastAPI()
    app.include_router(supplier_evidence.router)
    async with AsyncExitStack() as stack:
        buyers = {role: await stack.enter_async_context(AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test", cookies={COOKIE_NAME: sign(users[role])}))
            for role in ("owner", "other", "purchasing")}
        try:
            email = await setup(tenant, users, clients, data, monkeypatch)
            old, approved, replacement_data, audit = await incident(lab, buyers, report, email)
            async with get_session_factory()() as db:
                await db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"))
                journal = await checkpoint(db, tenant["org"])
                (LAB / "restrictions.json").write_text(json.dumps(journal))
                await db.execute(text("CREATE TABLE restore_point (marker timestamptz)"))
                report["restore_point_utc"] = await db.scalar(
                    text("INSERT INTO restore_point VALUES (clock_timestamp()) RETURNING marker"))
                await db.commit()
            report["counts"] = await counts()
            backup("consistent")
            shutil.copytree(Path(os.environ["OBJECT_STORE_LOCAL_ROOT"]), LAB / "copy")
            (LAB / "keyring").write_text(os.environ["TENANT_KEYRING_JSON"])
            monkeypatch.delenv("TENANT_KEYRING_JSON")
            monkeypatch.setenv("OBJECT_STORE_LOCAL_ROOT", str(LAB / "missing"))
            started = time.monotonic()
            report["recovery_point_age_seconds"] = (now() - report["restore_point_utc"]).total_seconds()
            subprocess.run(["bash", str(Path(__file__).parents[1] / "ops/postgres-restore-drill.sh")], check=True)
            recovered_journal = json.loads((LAB / "restrictions.json").read_text())
            report["earlier_restrictions_replayed"] = await restore_earlier(
                lab, buyers["other"], old, recovered_journal, monkeypatch)
            await restore_current(lab, buyers, old, approved, replacement_data, audit, recovered_journal,
                                  monkeypatch, report)
            assert recovered_journal == journal == json.loads((LAB / "restrictions.json").read_text())
            report["verified_seconds"] = time.monotonic() - started
            assert report["recovery_point_age_seconds"] < 24 * 3600 and report["verified_seconds"] < 8 * 3600
        finally:
            await dispose_engine()
            monkeypatch.setenv("DATABASE_URL", SOURCE)
    timeline = report["timeline"]
    timeline["restore_verified"] = now()
    report["detection_seconds"] = (timeline["detected"] - timeline["reported"]).total_seconds()
    report["containment_seconds"] = (timeline["contained"] - timeline["reported"]).total_seconds()
    report["draft_only"] = ("Exercise only. One named supplier received revision B in place of C. "
        "We revoked B and preserved its transfer log. There could be offline copies. "
        "Three independent reviewers approved C. The incident lead will update the team after evidence review.")
    output = Path(os.environ["E2E_ARTIFACT_DIR"]) / ("recovery-" + os.environ["E2E_RUN_ID"] + ".json")
    output.write_text(json.dumps(report, default=str, indent=2) + "\n")
