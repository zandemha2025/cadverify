"""Controlled usages through signed dashboard sessions, a minted key and PostgreSQL."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import os
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException, Response
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from ulid import ULID

from src.api import notifications, part_context, part_preview, usages
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.auth.keys_api import CreateIn, create_key
from src.auth.rate_limit import limiter
from src.auth.rbac import OrgAuthContext
from src.db.engine import dispose_engine, get_session_factory
from src.db.models import CostDecision, Membership, User
from src.db.usages import PartUsage, UsageGrant
from src.services.source_artifact_service import save_source_artifact
from src.services.usage_reviews import require_release
from tests.test_rfq_supplier_copy_pg import _cleanup, _seed

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL")]
API = "/api/v1/usages"


def cmd(expected_version=1, **values):
    return {"command_id": uuid4().hex, "expected_version": expected_version, **values}


def body(mesh_hash, site="A"):
    return cmd(0, mesh_hash=mesh_hash, site=site, program="Shop-" + site, occurrence="00-1", duty="repair",
               variant="base", design={"source": "fixture", "part_number": "00017", "revision": "B",
               "iteration": "01", "units": "mm", "lifecycle": "released", "evidence": "fixture-drawing-B"},
               requirements={"annual_volume": 420, "quantity": 250, "process": "cnc_3axis",
               "material": "aluminum", "tolerance_class": "standard", "buy_price": {"usd_each": 18.25},
               "due_date": "2031-01-01", "part_specs": {"inspection": ["fai_as9102"]}})


def future():
    return (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()


async def post(client, url, data, status=201):
    response = await client.post(url, json=data)
    assert response.status_code == status, response.text[:400]
    return response.json()


@pytest_asyncio.fixture
async def plant(monkeypatch, tmp_path):
    import trimesh

    for key in ("API_KEY_PEPPER", "DASHBOARD_SESSION_SECRET"):
        monkeypatch.setenv(key, base64.b64encode(os.urandom(32)).decode())
    monkeypatch.setenv("RATE_LIMIT_DISABLED", "1")
    monkeypatch.setenv("OBJECT_STORE_LOCAL_ROOT", str(tmp_path / "store"))
    monkeypatch.setenv("SOURCE_ARTIFACT_BLOB_DIR", str(tmp_path / "source"))
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(usages.router, prefix=API)
    app.include_router(notifications.router, prefix="/api/v1/notifications")
    app.include_router(part_context.router, prefix="/api/v1/part-context")
    app.include_router(part_preview.router, prefix="/api/v1/parts")
    tenant = await _seed()
    other = await _seed()
    data = trimesh.creation.box(extents=[80, 60, 15]).export(file_type="stl")
    mesh = hashlib.sha256(data).hexdigest()
    users = {"owner": tenant["user"], "other": other["user"]}
    async with get_session_factory()() as db:
        for role in ("engineering", "quality", "purchasing", "viewer", "staff"):
            email = uuid4().hex + "@example.test"
            u = User(email=email, email_lower=email, full_name="Test " + role, auth_provider="password",
                     current_org_id=tenant["org"], role="superadmin" if role == "staff" else "analyst")
            db.add(u)
            await db.flush()
            users[role] = u.id
            db.add(Membership(org_id=tenant["org"], user_id=u.id,
                              org_role="viewer" if role == "viewer" else "member"))
        for org in (tenant, other):
            await save_source_artifact(org["org"], mesh, "fixture.stl", data)
            row = CostDecision(user_id=org["user"], org_id=org["org"], mesh_hash=mesh,
                    params_hash="fixture", engine_version="legacy", filename="sensitive.stl", file_type="stl",
                    result_json={"estimates": []}, approval_status="approved")
            db.add(row)
            await db.flush()
            org["source"] = row.ulid
        await db.commit()
    clients = {role: AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                                cookies={COOKIE_NAME: sign(uid)}) for role, uid in users.items()}
    try:
        yield tenant, users, clients, mesh, data
    finally:
        for c in clients.values():
            await c.aclose()
        await _cleanup(tenant)
        await _cleanup(other)
        async with get_session_factory()() as db:
            ids = [uid for role, uid in users.items() if role not in ("owner", "other")]
            await db.execute(text("DELETE FROM users WHERE id = ANY(:ids)"), {"ids": ids})
            await db.commit()
        await dispose_engine()


async def grant(owner, path, user_id, action, **extra):
    return await post(owner, path + "/grants", cmd(
        user_id=user_id, action=action, reason="Assigned for this fixture", expires_at=future(), **extra))


async def test_quality_scope_follows_the_use_version_and_whole_order_quantity(plant):
    _, _, clients, mesh, _ = plant
    owner = clients["owner"]
    lot = {"lot": "0003", "specification": "QA-値-B"}
    request = body(mesh)
    for invalid in ({"lot": "0003"}, {**lot, "lot": " "}, {**lot, "lot": "A\x00B"},
                    {**lot, "specification": "A\nB"}, {**lot, "approved": True}):
        await post(owner, API, {**request, "requirements": {"quality": invalid, "quantity": 250}}, 422)
    await post(owner, API, {**request, "requirements": {"quality": lot}}, 422)
    request["requirements"]["quality"] = {**lot, "lot": " 0003 "}
    saved = await post(owner, API, request)
    assert saved["requirements"]["quality"] == lot
    path = API + "/" + saved["id"]

    async def update(version, values, status=200):
        response = await owner.patch(path, json=cmd(version, requirements=values))
        assert response.status_code == status, response.text[:250]
        return response.json()

    await update(1, {"quantity": None}, 422)
    updated = await update(1, {"quantity": 249})
    assert updated["requirements"]["quality"] == lot and updated["version"] == 2
    changed = await update(2, {"quality": {**lot, "lot": "0041"}})
    assert changed["requirements"]["quality"] == {**lot, "lot": "0041"}
    await update(2, {"quality": None}, 409)
    cleared = await update(3, {"quality": None, "quantity": None})
    assert "quality" not in cleared["requirements"] and "quantity" not in cleared["requirements"]
    versions = (await owner.get(path + "/history")).json()["requirements"]
    assert [v["requirements"].get("quality") for v in versions] == [None, {**lot, "lot": "0041"}, lot, lot]


async def test_opening_a_cached_price_rechecks_the_exact_record_in_the_current_workspace(plant):
    tenant, _, clients, mesh, _ = plant
    owner, other = clients["owner"], clients["other"]
    path = API + "/record-access"
    query = {"mesh_hash": mesh, "record_id": tenant["source"]}
    result = await owner.get(path, params=query)
    assert result.status_code == 200 and result.json() == {"available": True}
    assert "no-store" in result.headers["cache-control"]
    # The other workspace also has an unscoped price for these bytes.
    missing = await other.get(path, params=query)
    assert missing.status_code == 200 and missing.json() == {"available": False}
    for mismatch in ({"mesh_hash": "0" * 64}, {"record_id": str(ULID())}):
        assert (await owner.get(path, params={**query, **mismatch})).json() == missing.json()
    await post(owner, API, body(mesh))
    for client in (owner, clients["viewer"]):
        assert (await client.get(path, params=query)).json() == missing.json()


async def test_shared_file_has_scoped_versions_real_credentials_and_no_legacy_bypass(plant):
    tenant, users, clients, mesh, data = plant
    owner, viewer, other = (clients[k] for k in ("owner", "viewer", "other"))
    context = "/api/v1/part-context/" + mesh
    preview = f"/api/v1/parts/{mesh}/source-status"
    assert (await viewer.get(preview)).status_code == 200
    assert (await owner.put(context, json={"program": "legacy", "annual_volume": 71})).status_code == 200
    impact = (await owner.get(API + "/impact", params={"mesh_hash": mesh})).json()
    assert not impact["controlled"] and impact["decisions"] == 1 and impact["affected_batches"] == 0
    request = body(mesh)
    a, replay = await asyncio.gather(*(post(owner, API, request) for _ in range(2)))
    assert a["id"] == replay["id"] and a["design"]["part_number"] == "00017"
    assert (await owner.post(API, json={**request, "site": "conflict"})).status_code == 409
    b = await post(owner, API, body(mesh, "الرياض-第二"))
    assert a["design_id"] == b["design_id"] and a["id"] != b["id"]
    path = API + "/" + a["id"]
    assert (await viewer.get(preview)).status_code == (await owner.get(preview)).status_code == 404
    assert (await other.get(preview)).status_code == 200
    assert (await viewer.get(context)).status_code == 204
    assert "sensitive.stl" not in (await viewer.get("/api/v1/part-context")).text
    assert (await owner.put(context, json={"annual_volume": 5})).status_code == 409
    hidden = await other.get(path)
    assert hidden.status_code == 404 and hidden.json() == (await other.get(API + "/" + str(ULID()))).json()
    assert (await other.get(API)).json() == {"items": [], "count": 0}
    assert (await clients["staff"].get(path)).status_code == 404
    assert (await viewer.get(path + "/source?expected_version=1")).status_code == 404
    authorized = await grant(owner, path, users["viewer"], "read")
    assert (await viewer.get(path + "/source?expected_version=1")).content == data
    visible = (await viewer.get(API, params={"role": "read", "reason": "draft",
               "due_before": "2031-01-01", "limit": 1})).json()
    assert [r["id"] for r in visible["items"]] == [a["id"]] and visible["count"] == 1
    assert (await viewer.get(API, params={"due_before": "2030-12-31"})).json()["count"] == 0
    assert (await viewer.get(API, params={"site": b["site"]})).json()["count"] == 0
    assert (await viewer.patch(path, json=cmd(requirements={"annual_volume": 60}))).status_code == 403
    await post(owner, path + "/grants/" + authorized["id"] + "/revoke", cmd(reason="Finished"), 200)
    assert (await viewer.get(path)).status_code == 404
    competing = [cmd(requirements={"annual_volume": n}) for n in (1, 2)]
    results = await asyncio.gather(*(owner.patch(path, json=edit) for edit in competing))
    assert sorted(r.status_code for r in results) == [200, 409]
    winner = next(i for i, r in enumerate(results) if r.status_code == 200)
    assert (await owner.patch(path, json=competing[winner])).json()["version"] == 2
    current = (await owner.get(path)).json()
    assert current["requirements"]["buy_price"] == a["requirements"]["buy_price"]
    assert (await owner.get(API + "/" + b["id"])).json()["requirements"]["annual_volume"] == 420
    assert (await owner.get(path + "/source?expected_version=1")).status_code == 409
    history = (await owner.get(path + "/history")).json()
    assert [r["version"] for r in history["requirements"]] == [2, 1]
    async with get_session_factory()() as db:
        assert await db.scalar(select(func.count()).select_from(CostDecision).where(
            CostDecision.org_id == tenant["org"], CostDecision.mesh_hash == mesh)) == 0


async def test_bearer_is_independent_and_revoked_on_membership_loss(plant):
    tenant, users, clients, mesh, _ = plant
    owner = clients["owner"]
    a = await post(owner, API, body(mesh))
    path = API + "/" + a["id"]
    uid = users["engineering"]
    await grant(owner, path, uid, "read")
    key = await create_key(CreateIn(name="usage-test", scope="read", expires_in_days=30), Response(), user_id=uid)
    headers = {"Authorization": "Bearer " + key["secret"]}
    assert (await owner.get(path, headers=headers)).status_code == 404
    await grant(owner, path, uid, "read", api_key_id=key["id"])
    assert (await owner.get(path, headers=headers)).json()["permissions"] == ["read"]
    assert (await owner.patch(path, headers=headers, json=cmd(requirements={"quantity": 100}))).status_code == 403
    async with get_session_factory()() as db:
        await db.execute(text("DELETE FROM memberships WHERE user_id = :id"), {"id": uid})
        db.add(Membership(user_id=uid, org_id=tenant["org"], org_role="member"))
        await db.commit()
    assert (await owner.get(path, headers=headers)).status_code == 404
    assert (await clients["engineering"].get(path)).status_code == 404


async def test_real_cost_and_independent_concurrent_reviews(plant):
    tenant, users, clients, mesh, _ = plant
    owner = clients["owner"]
    a = await post(owner, API, body(mesh))
    path = API + "/" + a["id"]
    decisions = path + "/decisions"
    legacy = await post(owner, decisions, cmd(cost_decision_id=tenant["source"]))
    assert not legacy["release_ready"] and legacy["reason_code"] == "reference"
    seats = ("engineering", "quality", "purchasing")
    await grant(owner, path, users["owner"], "release")
    for seat in seats:
        await grant(owner, path, users[seat], "read")
        await grant(owner, path, users[seat], seat)
    req = cmd(rerun=True, expected_decision_id=legacy["id"])
    priced = await post(owner, decisions, req)
    assert (await post(owner, decisions, req))["id"] == priced["id"]
    assert priced["reason_code"] == "approval", priced["blockers"]
    assert priced["snapshot"]["inputs"]["quantity"] == 250
    assert priced["snapshot"]["result"]["estimates"]
    quote = (await owner.get(path)).json()
    assert quote["estimate"]["quantity"] == 250 and quote["currency"] == "USD"
    assert quote["estimate"]["unit_cost_usd"] > 0 and quote["price_reason"] is None
    assert "historical_estimate" not in priced and "historical_estimate" not in quote["decision"]
    url = decisions + "/" + priced["id"] + "/reviews"

    def approve(seat, action="approve"):
        return cmd(seat=seat, action=action, snapshot_hash=priced["snapshot_hash"], reason="Compared revision B")

    assert (await owner.post(url, json=approve("engineering"))).status_code == 403
    wrong = {**approve("engineering"), "snapshot_hash": legacy["snapshot_hash"]}
    assert (await clients["engineering"].post(url, json=wrong)).status_code == 409
    await asyncio.gather(*(post(clients[s], url, approve(s), 200) for s in seats))
    approved = (await owner.get(path)).json()["decision"]
    assert approved["release_ready"] and len(approved["reviews"]) == 3
    issuer = OrgAuthContext(user_id=users["owner"], org_id=tenant["org"], api_key_id=0,
                            key_prefix="session", role="analyst", org_role="admin", is_superadmin=False)

    async def authorize():
        async with get_session_factory()() as db:
            return await require_release(db, issuer, a["id"], priced["id"], priced["snapshot_hash"])

    assert (await authorize())["release_ready"]
    await post(clients["quality"], url, approve("quality", "withdraw"), 200)
    alerts = "/api/v1/notifications"
    assert (await owner.get(alerts)).json()["notifications"][0]["source_id"] == a["id"]
    assert (await clients["viewer"].get(alerts)).json()["notifications"] == []
    assert (await clients["quality"].get(alerts)).json()["notifications"] == []
    with pytest.raises(HTTPException, match="409"):
        await authorize()
    await post(clients["quality"], url, approve("quality"), 200)
    assert (await authorize())["release_ready"]
    assert (await owner.get(alerts)).json()["notifications"] == []
    async with get_session_factory()() as db:
        await db.execute(text("UPDATE usage_reviews SET valid_until = now() - interval '1 hour' "
                              "WHERE org_id = :org AND seat = 'purchasing'"), {"org": tenant["org"]})
        await db.commit()
    expired = (await owner.get(path)).json()
    assert expired["status"] == "expired" and expired["estimate"] is None
    with pytest.raises(HTTPException, match="409"):
        await authorize()
    await post(clients["purchasing"], url, approve("purchasing"), 200)
    assert (await authorize())["release_ready"]
    grants = (await owner.get(path + "/history")).json()["grants"]
    authority = next(g for g in grants if g["action"] == "quality")
    await post(owner, path + "/grants/" + authority["id"] + "/revoke", cmd(reason="Change reviewer"), 200)
    with pytest.raises(HTTPException, match="409"):
        await authorize()
    await grant(owner, path, users["quality"], "quality")
    with pytest.raises(HTTPException, match="409"):
        await authorize()
    update = await owner.patch(path, json=cmd(requirements={"tolerance_class": "precision"}))
    assert update.json()["status"] == "superseded" and update.json()["estimate"] is None
    with pytest.raises(HTTPException, match="409"):
        await authorize()
    history = (await owner.get(path + "/history")).json()["decisions"]
    assert history[0]["snapshot"] == priced["snapshot"] and history[1]["snapshot"] == legacy["snapshot"]
    assert history[0]["estimate"] is None and history[0]["historical_estimate"] == quote["estimate"]
    assert history[1]["historical_estimate"] is None
    async with get_session_factory()() as db:
        t = CostDecision.__table__.c
        assert await db.scalar(select(func.count()).where(t.org_id == tenant["org"], t.mesh_hash == mesh)) == 1


async def test_grant_ambiguity_recovery_and_file_retention(plant, monkeypatch):
    from src.services.data_deletion_service import delete_part

    tenant, users, clients, mesh, data = plant
    owner = clients["owner"]
    path = API + "/" + (await post(owner, API, body(mesh)))["id"]
    staff = clients["staff"]
    await grant(owner, path, users["viewer"], "read")
    assert (await owner.post(path + "/grants", json=cmd(
        user_id=users["staff"], action="read", reason="Unbounded"))).status_code == 403
    assert (await staff.get(path)).status_code == 404
    temporary = cmd(user_id=users["staff"], action="read", reason="Time-limited support",
                    expires_at=(datetime.now(timezone.utc) + timedelta(hours=1)).isoformat())
    await post(owner, path + "/grants", temporary)
    assert (await staff.get(path)).json()["permissions"] == ["read"]
    async with get_session_factory()() as db:
        with pytest.raises(HTTPException, match="404"):
            await delete_part(db, org_id=tenant["org"], mesh_hash=mesh, user_id=users["owner"], org_role="admin")
        await db.rollback()
        member = await db.scalar(select(Membership.id).where(Membership.user_id == users["viewer"]))
        db.add(UsageGrant(org_id=tenant["org"], usage_id=path.split("/")[-1], user_id=users["viewer"],
                          membership_id=member, api_key_id=0, action="read", grantor=users["owner"],
                          policy_version=1, reason="Duplicate assignment", valid_from=datetime.now(timezone.utc)))
        await db.commit()
    assert (await clients["viewer"].get(path)).status_code == 404
    assert (await clients["viewer"].get(API)).json()["count"] == 0
    assert (await owner.get(path + "/source?expected_version=1")).content == data
    monkeypatch.setenv("USAGE_WRITES_FROZEN", "1")
    edit = cmd(requirements={"buy_price": None})
    assert (await owner.patch(path, json=edit)).status_code == 503
    assert (await owner.get(path)).json()["version"] == 1
    monkeypatch.delenv("USAGE_WRITES_FROZEN")
    applied = (await owner.patch(path, json=edit)).json()
    assert applied["version"] == 2 and "buy_price" not in applied["requirements"]
    assert (await owner.patch(path, json=edit)).json()["version"] == 2


async def test_backfill_preserves_raw_sources_and_never_invents_access(plant):
    from src.services.usage_backfill import backfill

    tenant, users, clients, mesh, _ = plant
    org = tenant["org"]
    context = "/api/v1/part-context/" + mesh
    owner = clients["owner"]
    async with get_session_factory()() as db:
        preview = await backfill(db, org)
        assert preview["created"] == 0
        assert (await owner.put(context, json={"annual_volume": 10, "buy_price": {"usd_each": 12.5}})).status_code == 200
        with pytest.raises(ValueError, match="Source changed"):
            await backfill(db, org, apply_digest=preview["digest"])
        await db.rollback()
        assert not await db.scalar(select(PartUsage.id).where(PartUsage.org_id == org))
        preview = await backfill(db, org)
        assert preview["source_counts"] == {"context": 2, "analysis": 0, "decision": 4}
        assert preview["declared_flat_units"] == 1210 and float(preview["declared_flat_usd"]) == 125
        applied = await backfill(db, org, apply_digest=preview["digest"])
        assert applied["created"] == applied["hashes"] == 3
        await db.rollback()
        assert not await db.scalar(select(PartUsage.id).where(PartUsage.org_id == org))
        await backfill(db, org, apply_digest=preview["digest"])
        await db.commit()
        assert (await backfill(db, org, apply_digest=preview["digest"]))["created"] == 0
        unresolved = await db.scalar(select(PartUsage).filter_by(org_id=org, mesh_hash=mesh))
        assert unresolved.version == 0 and unresolved.design_id is None and unresolved.site is None
        assert unresolved.legacy["decision"][0]["ulid"] == tenant["source"]
        assert not await db.scalar(select(UsageGrant).where(UsageGrant.org_id == org))
    assert (await owner.get(API)).json() == {"items": [], "count": 0}
    assert (await owner.get(context)).json()["annual_volume"] == 10


async def test_near_net_cost_without_finish_cannot_be_released(plant, monkeypatch):
    from src.services import usage_reviews

    _, _, clients, mesh, _ = plant
    owner = clients["owner"]
    path = API + "/" + (await post(owner, API, body(mesh)))["id"]

    async def unfinished(session, ctx, usage, inputs):
        return {"estimates": [{"process": inputs["process"], "quantity": inputs["quantity"],
                               "unit_cost_usd": 5.0, "finish_machining_excluded": True}]}

    monkeypatch.setattr(usage_reviews, "_price", unfinished)
    decision = await post(owner, path + "/decisions", cmd(rerun=True))
    assert decision["reason_code"] == "route"
    assert decision["estimate"] is None
    history = (await owner.get(path + "/history")).json()["decisions"]
    assert history[0]["historical_estimate"] is None
    assert history[0]["snapshot"]["result"]["estimates"][0]["unit_cost_usd"] == 5.0


async def test_legacy_bom_and_manifest_hide_exact_references_without_partial_rollups(plant):
    from src.db.models import BomEdge, ManifestPart
    from src.services import bom_service, manifest_service

    tenant, users, clients, mesh, _ = plant
    org = tenant["org"]
    async with get_session_factory()() as db, db.begin():
        for tree, ref in (("by-number", "00017"), ("by-hash", mesh), ("unrelated", "00018")):
            await bom_service.ingest_bom_rows(db, org, tree, [
                {"parent_ref": "root", "child_ref": "sub"},
                {"parent_ref": "sub", "child_ref": ref}])
        db.add_all([ManifestPart(org_id=org, part_id="00017", description="Protected"),
                    ManifestPart(org_id=org, part_id="00018", description="Open")])
    await post(clients["owner"], API, body(mesh))
    async with get_session_factory()() as db, db.begin():
        trees = await bom_service.load_org_trees(db, org)
        assert list(trees) == ["unrelated"]
        assert len(trees["unrelated"]) == 2
        for tree in ("by-number", "by-hash"):
            assert not await bom_service.load_edges(db, org, tree)
            with pytest.raises(ValueError):
                await bom_service.ingest_bom_rows(db, org, tree, [{"parent_ref": "r", "child_ref": "a"}])
        assert list(await db.scalars(select(ManifestPart.part_id).filter_by(org_id=org))) == ["00018"]
        row = {k: None for k in manifest_service._DECLARED_FIELDS}
        counts = await manifest_service.import_manifest(db, org, users["owner"], [
            {**row, "part_id": "00017"}, {**row, "part_id": "00019", "parent_assembly": "00017"}])
        assert counts["skipped"] == 2
        # The legacy rows survive. An incomplete hierarchy would change quantities.
        assert len((await db.execute(select(BomEdge.__table__).where(BomEdge.org_id == org))).all()) == 6


async def test_review_pins_its_current_delegation_and_the_last_event(plant):
    _, users, clients, mesh, _ = plant
    owner, peer = clients["owner"], clients["quality"]
    usage = await post(owner, API, body(mesh))
    path = API + "/" + usage["id"]
    await grant(owner, path, users["quality"], "read")
    first = await grant(owner, path, users["quality"], "quality")
    priced = await post(owner, path + "/decisions", cmd(rerun=True))
    line = path + "/decisions/" + priced["id"] + "/reviews"
    command = dict(seat="quality", action="approve", reason="Original review", snapshot_hash=priced["snapshot_hash"])
    old = await post(peer, line, cmd(**command), 200)
    prior = old["reviews"][-1]
    scope = dict(expected_grant_id=first["id"], expected_review_id=prior["id"])
    stale = {**command, **scope, "action": "withdraw"}
    updated = await post(peer, line, cmd(**command, **scope), 200)
    event = updated["reviews"][-1]
    assert event["grant_id"] == first["id"] and event["id"] != prior["id"]
    assert (await peer.post(line, json=cmd(**command))).status_code == 409
    assert (await peer.post(line, json=cmd(**{**command, "action": "withdraw"}))).status_code == 409
    assert (await peer.post(line, json=cmd(**stale))).status_code == 409
    for partial in (dict(expected_grant_id=first["id"]), dict(expected_review_id=event["id"])):
        assert (await peer.post(line, json=cmd(**command, **partial))).status_code == 422
    await post(owner, path + "/grants/" + first["id"] + "/revoke", cmd(reason="Role changed"), 200)
    second = await grant(owner, path, users["quality"], "quality")
    peer_view = (await peer.get(path)).json()
    assert peer_view["review_authority"] == {"quality": {"id": second["id"], "expires_at": second["expires_at"]}}
    assert (await owner.get(path)).json().get("review_authority", {}) == {}
    assert "review_authority" not in priced["snapshot"]
    stale["expected_review_id"] = event["id"]
    assert (await peer.post(line, json=cmd(**stale))).status_code == 409
    expired = {**stale, "action": "approve"}
    assert (await peer.post(line, json=cmd(**expired))).status_code == 409
    assert (await peer.post(line, json=cmd(**command))).status_code == 409
    scope.update(expected_review_id=event["id"], expected_grant_id=second["id"])
    inherited = {**command, **scope, "action": "withdraw"}
    assert (await peer.post(line, json=cmd(**inherited))).status_code == 409
    renewed = cmd(**command, **scope)
    confirmed = await post(peer, line, renewed, 200)
    assert confirmed["reviews"][-1]["grant_id"] == second["id"]
    assert len((await post(peer, line, renewed, 200))["reviews"]) == 3
    assert (await peer.post(line, json=cmd(**command, **scope))).status_code == 409
    last = {**scope, "expected_review_id": confirmed["reviews"][-1]["id"]}
    one, two = await asyncio.gather(*(peer.post(line, json=cmd(**command, **last)) for _ in range(2)))
    assert sorted([one.status_code, two.status_code]) == [200, 409]
