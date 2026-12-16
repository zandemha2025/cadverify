"""Signed use, real connected meshes and frozen envelope arithmetic."""
import asyncio
import hashlib
import io
import os
from copy import deepcopy

import pytest
import pytest_asyncio
import trimesh
from sqlalchemy import select

from src.db.engine import get_session_factory
from src.db.models import CostDecision
from src.services.source_artifact_service import save_source_artifact
from tests.test_usages_pg import API, body, cmd, grant, plant, post  # noqa: F401

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL")]

BASE = "/api/v1/engineering/"
RULE = {"limit": "2.5", "unit": "inch", "axis": "X", "uncertainty": "0.01", "reference": "Fixture drawing B"}


@pytest_asyncio.fixture
async def shop(plant):  # noqa: F811
    from src.api.engineering import router

    org, users, clients, mesh, _ = plant
    owner = clients["owner"]
    owner._transport.app.include_router(router, prefix="/api/v1")
    return org, users, clients, mesh


async def mapped(org, owner, model, revision, units="mm"):
    data = model.export(file_type="stl")
    digest = hashlib.sha256(data).hexdigest()
    await save_source_artifact(org["org"], digest, "fixture.stl", data)
    async with get_session_factory()() as session:
        session.add(CostDecision(user_id=org["user"], org_id=org["org"], mesh_hash=digest,
                                 params_hash="fixture", engine_version="legacy", filename="part.stl",
                                 file_type="stl", result_json={}, approval_status="approved"))
        await session.commit()
    payload = body(digest)
    payload["design"].update(revision=revision, units=units)
    return (await post(owner, API, payload))["id"]


async def test_two_revisions_and_real_isolation_replay_and_invalidation(shop):
    from src.services.engineering_geometry import replay

    org, users, clients, mesh = shop
    owner = clients["owner"]
    earlier = (await post(owner, API, body(mesh)))["id"]
    previous = await post(owner, BASE + earlier + "/checks", cmd(expected_latest=None, rule=RULE))
    left = trimesh.creation.box(extents=[1, 1, 2])
    right = trimesh.creation.box(extents=[3, 2, 1]).apply_translation([5, 0, 0])
    uid = await mapped(org, owner, left + right, "C", "inch")
    usage, path = API + "/" + uid, BASE + uid
    await grant(owner, usage, users["viewer"], "read")
    await grant(owner, usage, users["engineering"], "read")
    seat = await grant(owner, usage, users["engineering"], "engineering")
    assert (await clients["other"].get(path)).status_code == 404
    assert (await clients["viewer"].get(path)).json()["alternatives"] == []
    initial = (await owner.get(path)).json()
    assert [r["id"] for r in initial["alternatives"]] == [earlier]
    assert [r["grant_id"] for r in initial["reviewers"]] == [seat["id"]]
    assert (await clients["viewer"].post(path + "/checks", json=cmd(expected_latest=None, rule=RULE))).status_code == 403
    create = cmd(expected_latest=None, rule=RULE)
    receipt = await post(owner, path + "/checks", create)
    assert (await post(owner, path + "/checks", create))["id"] == receipt["id"]
    assert (await owner.post(path + "/checks", json=cmd(expected_latest=None, rule=RULE))).status_code == 409
    original = receipt["snapshot"]
    bodies = original["bodies"]
    assert len(bodies) == 2 and original["verdict"] == "exceeds"
    assert previous["snapshot"]["bodies"][0]["span_mm"] == "80"
    body_c = next(b for b in bodies if b["outcome"] == "exceeds")
    assert body_c["span_mm"] == "76.2" and body_c["limit_mm"] == "63.5" and body_c["uncertainty_mm"] == "0.254"
    assert replay(original, receipt["sha256"])
    corrupt = deepcopy(original)
    corrupt["bodies"][0]["span_mm"] = "0"
    assert not replay(corrupt, receipt["sha256"])
    view = path + "/checks/" + receipt["id"] + "/bodies/" + body_c["id"] + ".glb?expected_version=1"
    glb = await clients["viewer"].get(view)
    assert glb.status_code == 200 and "no-store" in glb.headers["cache-control"]
    part = trimesh.load(io.BytesIO(glb.content), file_type="glb", force="mesh", process=False)
    assert part.extents == pytest.approx([76.2, 50.8, 25.4])
    assert sorted(set(part.triangles[body_c["faces"], :, 0].flatten())) == pytest.approx(
        sorted(set(part.vertices[:, 0])))
    assert len(body_c["faces"]) == 4
    assert (await clients["other"].get(view)).status_code == 404
    assert (await owner.get(view.replace(body_c["id"], "f" * 64))).status_code == 404
    assert (await owner.post(path + "/assign", json=cmd(grant_id="invalid"))).status_code == 409
    assigned = await post(owner, path + "/assign", cmd(grant_id=seat["id"]), 200)
    assert assigned["version"] == 2 and assigned["assignee"] == users["engineering"]
    assert (await owner.get(view)).status_code == 409
    rerun = cmd(2, expected_latest=receipt["id"], rule=RULE)
    second = await post(owner, path + "/checks", rerun)
    assert second["snapshot"]["bodies"] == bodies
    updated = await owner.patch(usage, json=cmd(2, requirements={"service_environment": {"medium": "Dry air"}}))
    assert updated.status_code == 200
    record = (await owner.get(path)).json()
    assert record["checks"][0]["id"] == second["id"] and not record["checks"][0]["current"]
    assert record["checks"][1]["snapshot"] == original
    assert (await owner.get(BASE + earlier)).json()["checks"][0]["current"]
    assert (await owner.post(path + "/checks", json=cmd(2, expected_latest=second["id"], rule=RULE))).status_code == 409
    await post(owner, usage + "/grants/" + seat["id"] + "/revoke", cmd(3, reason="Rotated seat"), 200)
    assert (await owner.get(path)).json()["reviewers"] == []
    assert (await owner.post(path + "/assign", json=cmd(3, grant_id=seat["id"]))).status_code == 409


async def test_unsealed_and_boundary_cases_never_look_qualified(shop):
    org, _, clients, mesh = shop
    owner = clients["owner"]
    model = trimesh.creation.box(extents=[50, 20, 10])
    model.update_faces(list(range(11)))
    uid = await mapped(org, owner, model, "A")
    unsupported = (await post(owner, BASE + uid + "/checks", cmd(expected_latest=None, rule=RULE)))["snapshot"]
    assert unsupported["verdict"] == "unsupported" and "closed" in unsupported["reason"] and not unsupported["bodies"]
    path = BASE + (await post(owner, API, body(mesh)))["id"] + "/checks"
    for change in ({"unit": "ft"}, {"limit": True}, {"uncertainty": "-1"}, {"limit": "NaN"}, {"axis": "x"}):
        assert (await owner.post(path, json=cmd(expected_latest=None, rule={**RULE, **change}))).status_code == 422
    data = {**RULE, "unit": "mm", "limit": "80"}
    results = await asyncio.gather(*(owner.post(path, json=cmd(expected_latest=None, rule=data)) for _ in range(2)))
    assert sorted(r.status_code for r in results) == [201, 409]
    pending = next(r.json() for r in results if r.status_code == 201)
    assert pending["snapshot"]["verdict"] == "uncertain"


async def test_snapshot_export_and_mid_render_revocation(shop, monkeypatch):
    from src.services import engineering_geometry
    from src.services.usage_service import digest

    _, users, clients, mesh = shop
    owner, reader = clients["owner"], clients["viewer"]
    uid = (await post(owner, API, body(mesh)))["id"]
    usage = API + "/" + uid
    permission = await grant(owner, usage, users["viewer"], "read")
    path = BASE + uid + "/checks"
    record = await post(owner, path, cmd(expected_latest=None, rule=RULE))
    view = path + "/" + record["id"]
    body_id = record["snapshot"]["bodies"][0]["id"]
    download = view + "/calculation.json"
    from httpx import ASGITransport, AsyncClient
    async with AsyncClient(transport=ASGITransport(app=owner._transport.app), base_url="http://test") as guest:
        assert (await guest.get(download)).status_code == 401
        assert (await guest.get(BASE + uid)).status_code == 401
    raw = await reader.get(download)
    assert raw.status_code == 200 and raw.json()["snapshot"] == record["snapshot"]
    assert "private" in raw.headers["cache-control"] and record["sha256"] in raw.headers["content-disposition"]
    assert (await clients["other"].get(download)).status_code == 404
    changed = raw.json()["snapshot"]
    changed["bodies"][0]["limit_mm"] = "400"
    assert not engineering_geometry.replay(changed, digest(changed))

    measure = engineering_geometry.inspect_geometry

    async def revoke_during_build(*args, **kwargs):
        result = await measure(*args, **kwargs)
        await asyncio.wait_for(post(owner, usage + "/grants/" + permission["id"] + "/revoke",
                                    cmd(reason="Review ended while rendering"), 200), 5)
        return result

    monkeypatch.setattr(engineering_geometry, "inspect_geometry", revoke_during_build)
    result = await reader.get(view + "/bodies/" + body_id + ".glb?expected_version=1")
    assert result.status_code == 404 and b"glTF" not in result.content
    assert (await reader.get(download)).status_code == 404


async def test_changed_inputs_during_measurement_cannot_save_a_stale_check(shop, monkeypatch):
    from src.services import engineering_geometry

    _, _, clients, mesh = shop
    owner = clients["owner"]
    uid = (await post(owner, API, body(mesh)))["id"]
    path = BASE + uid
    measure = engineering_geometry.inspect_geometry

    async def change_during_measurement(*args, **kwargs):
        result = await measure(*args, **kwargs)
        body = cmd(requirements={"service_environment": {"medium": "Dry air"}})
        updated = await asyncio.wait_for(owner.patch(API + "/" + uid, json=body), 5)
        assert updated.status_code == 200
        return result

    monkeypatch.setattr(engineering_geometry, "inspect_geometry", change_during_measurement)
    result = await owner.post(path + "/checks", json=cmd(expected_latest=None, rule=RULE))
    assert result.status_code == 409
    assert (await owner.get(path)).json()["checks"] == []
