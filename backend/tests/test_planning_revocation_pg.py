"""A surviving write grant and an old preview cannot restore access to a linked plan."""

from copy import deepcopy

from sqlalchemy import func, select
from src.db.engine import get_session_factory
from src.db.models import AuditLog
from src.db.planning import Scenario, ScenarioRevision, ScenarioReview

from tests import test_planning_api_pg as api
from tests.test_planning_entered import csv_file, entered
from tests.test_usages_pg import API, body, cmd, grant, post

plant, planning, pytestmark = api.plant, api.planning, api.pytestmark
SCENARIOS = api.SCENARIOS
PREVIEW = api.BASE + "/preview"
SHEET = api.BASE + "/worksheet"


async def planning_writes(org):
    async with get_session_factory()() as session:
        counts = [
            await session.scalar(select(func.count()).select_from(model).where(model.org_id == org))
            for model in (Scenario, ScenarioRevision, ScenarioReview)
        ]
        events = await session.scalars(
            select(AuditLog.action).where(AuditLog.org_id == org, AuditLog.action.like("planning.%"))
        )
        return counts, sorted(events)


async def test_revoke_read_only_on_the_authors_linked_spare_plan(planning, plant):
    tenant, users, clients, mesh, _ = plant
    admin, owner, peer = clients["owner"], planning["owner"], planning["engineering"]
    use = await post(admin, API, body(mesh))
    ref = API + "/" + use["id"]
    read = await grant(admin, ref, users["engineering"], "read")
    write = await grant(admin, ref, users["engineering"], "write")
    inputs = entered("spares")
    inputs["spares"]["cost"]["price_cents"] = 8365217
    original = {"sector": "spares", "inputs": inputs, "usage_id": use["id"], "usage_version": 1}
    preview = await post(peer, PREVIEW, original, 200)
    create = {
        **original, "title": "Linked stock 73", "command_id": "first", "preview_sha256": preview["input_sha256"],
    }
    saved = await post(peer, SCENARIOS, create)
    assert await post(peer, SCENARIOS, create) == saved
    path = SCENARIOS + "/" + saved["id"]
    packet = path + "/packet?version=1&review_sha256=" + saved["review_sha256"]
    assert saved["version"] == 1 and saved["usage_id"] == use["id"] and saved["inputs"] == inputs
    assert saved["report"]["status"] == "hold" and not saved["release_authorized"]
    assert (await peer.get(path)).json() == saved
    assert (await peer.get(SCENARIOS)).json()["scenarios"][0]["id"] == saved["id"]
    assert (await peer.post(path + "/replay?version=1")).json()["matches"]
    assert (await peer.get(packet)).status_code == 409

    draft = deepcopy(original)
    draft["inputs"]["spares"]["cost"]["price_cents"] = 9174329
    ready = await post(peer, PREVIEW, draft, 200)
    assert ready["input_sha256"] != saved["input_sha256"]
    export = {**draft, "table": "movements"}
    assert "pending" in (await post(peer, SHEET, export, 200))["csv"]
    source = csv_file("id,day,quantity,confirmed\nreceipt,1,999,yes\n")
    replace = {**export, "source": source}
    replaced = await post(peer, SHEET, replace, 200)
    assert replaced["report"]["sector"]["end_balance"] == 1006
    assert replaced["report"]["worksheets"]["movements"]["file_sha256"] == source["file_sha256"]

    before = await planning_writes(tenant["org"])
    assert before == ([1, 1, 0], ["planning.created"])
    retained = (await owner.get(path)).json()
    assert retained["inputs"] == inputs and retained["version"] == 1
    revoked = await post(admin, ref + "/grants/" + read["id"] + "/revoke", cmd(reason="Reassigned"), 200)
    assert revoked["revoked_at"] and revoked["id"] == read["id"]
    history = (await admin.get(ref + "/history")).json()["grants"]
    assert any(g["id"] == write["id"] and g["action"] == "write" and not g["revoked_at"] for g in history)
    assert (await clients["engineering"].get(ref)).status_code == 404
    assert (await peer.get(SCENARIOS)).json() == {"scenarios": []}

    change = {
        "inputs": draft["inputs"], "title": "Unsaved stock 61", "usage_version": 1,
        "preview_sha256": ready["input_sha256"], "expected_version": 1,
    }
    pending = {
        **draft, "title": change["title"], "command_id": "second", "preview_sha256": ready["input_sha256"],
    }
    for route, payload in (
        (path, None), (path + "?version=1", None), (packet, None), (path + "/replay?version=1", {}),
        (PREVIEW, draft), (SHEET, export), (SHEET, replace),
        (SCENARIOS, create), (SCENARIOS, pending), (path + "/revisions", change),
    ):
        denied = await (peer.get(route) if payload is None else peer.post(route, json=payload))
        assert denied.status_code == 404, route
        assert denied.json() == {"detail": "Usage not found"}

    assert await planning_writes(tenant["org"]) == before
    assert (await owner.get(path)).json() == retained
    assert (await owner.post(path + "/replay?version=1")).json()["matches"]
    (remaining,) = (await owner.get(SCENARIOS)).json()["scenarios"]
    assert remaining["id"] == saved["id"] and remaining["version"] == 1
