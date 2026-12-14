"""Quantity scenarios through the authenticated API and the real planning revision store."""

import pytest
from src.db.planning import ScenarioRevision
from src.planning import service

from tests import test_planning_api_pg as api
from tests.test_own_plans import PAIRS, STOCK
from tests.test_usages_pg import API, body, cmd, future, grant, post

plant, planning, pytestmark = api.plant, api.planning, api.pytestmark
SCENARIOS = api.SCENARIOS
PREVIEW = api.BASE + "/preview"


@pytest.mark.parametrize(
    "sector,quantity,changed,expected",
    [
        ("spares", STOCK, {"schedule": [{"day": 2, "confirmed_receipts": 10, "additional_demand": 2}]},
         {"first_shortage_day": 0, "closing_balance": 2}),
        ("tooling", PAIRS, {"shift": {"minutes": 400, "setup_minutes": 20, "minutes_per_start": 3}},
         {"shift_capacity": 126, "short_starts": 1}),
    ],
)
async def test_private_quantity_history_without_examples(planning, monkeypatch, sector, quantity, changed, expected):
    monkeypatch.delenv("ENABLE_LOCAL_PLANNING_EXERCISES", raising=False)
    owner, viewer = planning["owner"], planning["viewer"]
    draft = {"sector": sector, "inputs": {"quantity": quantity}}
    before = await api.count(ScenarioRevision)
    assert (await owner.get(api.BASE + "/examples")).json() == []
    assert (await planning["anonymous"].post(PREVIEW, json=draft)).status_code == 401
    preview = await post(viewer, PREVIEW, draft, 200)
    assert preview["inputs"] == draft["inputs"] and preview["quantity_kind"] == quantity["kind"]
    assert preview["report"]["status"] == "hold" and preview["report"]["portfolio"] is None
    save = {**draft, "title": "Stock · مخزون 部品", "command_id": "first", "preview_sha256": preview["input_sha256"]}
    assert (await viewer.post(SCENARIOS, json=save)).status_code == 403
    wrong = {**save, "inputs": {"quantity": {**quantity, "demand": 0}}}
    assert (await owner.post(SCENARIOS, json=wrong)).status_code == 409
    assert await api.count(ScenarioRevision) == before
    original = await post(owner, SCENARIOS, save)
    assert await post(owner, SCENARIOS, save) == original
    assert original["report"] == preview["report"] and original["result_sha256"] == preview["result_sha256"]
    assert original["reference"] is None and not original["release_authorized"]
    path = SCENARIOS + "/" + original["id"]
    assert (await owner.get(path + "/packet")).status_code == 409
    for role in ("viewer", "engineering", "other"):
        client = planning[role]
        assert (await client.get(path)).status_code == 404
        assert (await client.post(path + "/replay")).status_code == 404
        assert (await client.get(SCENARIOS)).json()["scenarios"] == []

    inputs = {"quantity": {**quantity, **changed}}
    preview = await post(owner, PREVIEW, {"sector": sector, "inputs": inputs}, 200)
    edit = {"expected_version": 1, "preview_sha256": preview["input_sha256"], "inputs": inputs}
    updated = await post(owner, path + "/revisions", edit)
    assert updated == await post(owner, path + "/revisions", edit)
    assert updated["version"] == 2 and updated["posting_trace"] is None
    assert updated["report"] == preview["report"]
    result = updated["report"]["sector"]["result"]
    assert {key: result[key] for key in expected} == expected
    assert (await owner.post(path + "/revisions", json={**edit, "title": "Concurrent edit"})).status_code == 409
    assert await api.count(ScenarioRevision) == before + 2
    item, = (await owner.get(SCENARIOS)).json()["scenarios"]
    assert item["version"] == 2 and item["quantity_kind"] == quantity["kind"] and not item["stale"]
    assert (await owner.get(api.BASE + "/exceptions")).json()["exceptions"] == []
    for snapshot in (original, updated):
        version = snapshot["version"]
        read = await owner.get(f"{path}?version={version}")
        assert read.headers["cache-control"] == "private, no-store" and read.json()["inputs"] == snapshot["inputs"]
        replay = (await owner.post(f"{path}/replay?version={version}")).json()
        assert replay["matches"] and replay["report"] == snapshot["report"] and replay["stale"] == (version == 1)


async def test_linked_quantity_rechecks_live_grants_without_loading_prices(planning, plant, monkeypatch):
    _, users, clients, mesh, _ = plant
    admin = clients["owner"]
    usage = await post(admin, API, body(mesh))
    ref = API + "/" + usage["id"]
    owner, member = planning["owner"], planning["engineering"]
    draft = {"sector": "tooling", "inputs": {"quantity": PAIRS}, "usage_id": usage["id"], "usage_version": 1}

    async def unexpected(*args, **kwargs):
        pytest.fail("A quantity check fetched sources outside the entered counts")

    for name in ("query_planning_evidence", "planning_sources", "planning_hold"):
        monkeypatch.setattr(service, name, unexpected)
    assert (await member.post(PREVIEW, json=draft)).status_code == 404
    saved = await post(owner, SCENARIOS, {**draft, "title": "First batch"})
    path = SCENARIOS + "/" + saved["id"]
    assert saved["reference"] == {"id": usage["id"], "version": 1, "active": True}
    assert saved["evidence"] == {"sources": [], "receipts": []}
    change_mode = {"expected_version": 1, "inputs": api.new()["inputs"]}
    assert (await owner.post(path + "/revisions", json=change_mode)).status_code == 409
    read = await grant(admin, ref, users["engineering"], "read")
    await grant(admin, ref, users["engineering"], "engineering")
    approved = {"expected_version": 1, "input_sha256": saved["input_sha256"], "role": "engineering",
                "decision": "reviewed", "reason": "Checked", "valid_days": 5}
    assert (await member.post(path + "/reviews", json=approved)).status_code == 409
    assert (await member.get(path + "/packet")).status_code == 409
    item = (await member.get(path)).json()
    assert not item["can_review"] and not item["pending_reviews"] and item["review_state"] == "unassigned"
    next_inputs = {"quantity": {**PAIRS, "capacity": 5}}
    change = {"expected_version": 1, "inputs": next_inputs}
    assert (await member.post(path + "/revisions", json=change)).status_code == 403
    await grant(admin, ref, users["engineering"], "write")
    edited = await post(member, path + "/revisions", change)
    assert edited["version"] == 2 and edited["usage_id"] == usage["id"] and edited["usage_version"] == 1
    assert (await member.get(SCENARIOS)).json()["scenarios"][0]["quantity_kind"] == "pairs"
    await post(admin, ref + "/grants/" + read["id"] + "/revoke", cmd(reason="Transferred"), 200)
    for client in (member, planning["other"]):
        assert (await client.get(SCENARIOS)).json()["scenarios"] == []
        assert (await client.get(path)).status_code == 404
        assert (await client.get(path + "/packet")).status_code == 404
        assert (await client.post(path + "/replay")).status_code == 404
        assert (await client.post(PREVIEW, json=draft)).status_code == 404
        assert (await client.post(path + "/revisions", json=change)).status_code == 404
    assert (await admin.patch(ref, json=cmd(requirements={"annual_volume": 50}))).status_code == 200
    assert (await owner.get(path)).json()["stale"]
    replay = (await owner.post(path + "/replay")).json()
    assert replay["stale"] and replay["matches"]
    change["expected_version"] = 2
    assert (await owner.post(path + "/revisions", json=change)).status_code == 409
    latest = await post(owner, path + "/revisions", {**change, "usage_version": 2})
    assert latest["usage_version"] == 2 and not latest["stale"]
    inactive = cmd(2, requirements={"valid_from": future()})
    assert (await admin.patch(ref, json=inactive)).status_code == 200
    assert (await owner.post(PREVIEW, json={**draft, "usage_version": 3})).status_code == 409
    blocked = {**change, "expected_version": 3, "usage_version": 3}
    assert (await owner.post(path + "/revisions", json=blocked)).status_code == 409
    stale = (await owner.get(path)).json()
    assert stale["version"] == 3 and stale["stale"] and not stale["release_authorized"]


async def test_full_and_quantity_plans_keep_independent_history_for_the_same_use(planning, plant):
    _, _, clients, mesh, _ = plant
    usage = await post(clients["owner"], API, body(mesh))
    reference = {"usage_id": usage["id"], "usage_version": 1}
    owner = planning["owner"]
    full = await post(owner, SCENARIOS, api.new("spares", **reference))
    quick = await post(owner, SCENARIOS, {
        **reference, "title": "Counts", "sector": "spares", "inputs": {"quantity": STOCK},
    })
    rows = (await owner.get(SCENARIOS)).json()["scenarios"]
    assert len(rows) == 2 and all(not row["stale"] for row in rows)
    assert {row.get("quantity_kind") for row in rows} == {None, "stock"}
    for saved, other in ((full, quick), (quick, full)):
        path = SCENARIOS + "/" + saved["id"]
        request = {"expected_version": 1, "inputs": other["inputs"]}
        assert (await owner.post(path + "/revisions", json=request)).status_code == 409
        assert (await owner.post(path + "/replay")).json()["matches"]
        assert (await owner.get(path)).json()["version"] == 1
    switch = {"expected_version": 1, "inputs": {"quantity": PAIRS}}
    assert (await owner.post(SCENARIOS + "/" + quick["id"] + "/revisions", json=switch)).status_code == 422
