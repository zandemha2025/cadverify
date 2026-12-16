"""Signed full planning requests against the disposable migrated PostgreSQL fixture."""

from copy import deepcopy

import pytest
from sqlalchemy import update
from src.db.engine import get_session_factory
from src.db.planning import ScenarioRevision
from src.planning.common import digest
from src.planning.evaluate import evaluate
from src.planning.samples import inputs_for

from tests import test_planning_api_pg as api
from tests.test_planning_entered import csv_file, entered, historical

plant, planning, pytestmark = api.plant, api.planning, api.pytestmark
PREVIEW = api.BASE + "/preview"


@pytest.mark.parametrize("sector", ["spares", "tooling"])
async def test_private_full_plan_keeps_unknowns_through_revision_and_replay(planning, monkeypatch, sector):
    monkeypatch.delenv("ENABLE_LOCAL_PLANNING_EXERCISES", raising=False)
    owner, viewer = planning["owner"], planning["viewer"]
    inputs = entered(sector)
    body = {"sector": sector, "inputs": inputs}
    assert (await planning["anonymous"].post(PREVIEW, json=body)).status_code == 401
    preview = await api.post(viewer, PREVIEW, body, 200)
    assert preview["inputs"] == inputs and preview["report"]["status"] == "hold"
    command = {**body, "title": "First calculation", "preview_sha256": preview["input_sha256"]}
    assert (await viewer.post(api.SCENARIOS, json=command)).status_code == 403
    saved = await api.post(owner, api.SCENARIOS, command)
    assert saved["inputs"] == inputs and saved["report"] == preview["report"]
    assert not saved["release_authorized"] and not saved["stale"]
    assert saved["evidence"] == {"sources": [], "receipts": []}
    path = api.SCENARIOS + "/" + saved["id"]
    assert (await viewer.get(path)).status_code == 404
    assert (await planning["other"].post(path + "/replay")).status_code == 404
    changed = deepcopy(inputs)
    if sector == "spares":
        changed["spares"]["movements"][1]["confirmed"] = True
    else:
        changed["tooling"]["shift_min"] = 406
    edit = {"expected_version": 1, "inputs": changed}
    stale = {**edit, "preview_sha256": saved["input_sha256"]}
    assert (await owner.post(path + "/revisions", json=stale)).status_code == 409
    fresh = await api.post(owner, path + "/revisions", edit)
    assert fresh["version"] == 2 and fresh["status"] == "hold" and not fresh["release_authorized"]
    assert fresh["inputs"] == changed and fresh["input_sha256"] != saved["input_sha256"]
    result = fresh["report"]["sector"]
    if sector == "spares":
        assert result["end_balance"] == 497 and not result["source_accepted"]
        assert result["assumption_cost"]["scenario_difference_cents"] is None
    else:
        assert result["options"][0]["short_min"] == 0 and result["options"][0]["total_cents"] is None
        assert result["transfer_status"] == "hold"
    assert (await owner.get(path + "?version=1")).json()["inputs"] == inputs
    for record in (saved, fresh):
        replay = (await owner.post(path + "/replay?version=" + str(record["version"]))).json()
        assert replay["matches"] and replay["report"] == record["report"]


async def test_incomplete_confirmations_and_private_validation_errors_never_write(planning):
    owner = planning["owner"]
    body = {"title": "Stock", "sector": "spares", "inputs": entered("spares")}
    saved = await api.post(owner, api.SCENARIOS, body)
    path = api.SCENARIOS + "/" + saved["id"]
    before = await api.count(ScenarioRevision)
    bad = deepcopy(body["inputs"])
    bad["spares"]["movements"][1].pop("confirmed")
    for target, payload in (
        (PREVIEW, {"sector": "spares", "inputs": bad}),
        (api.SCENARIOS, {**body, "inputs": bad}),
        (path + "/revisions", {"expected_version": 1, "inputs": bad}),
        (api.BASE + "/worksheet", {
            "sector": "spares", "inputs": body["inputs"], "table": "movements",
            "source": csv_file("id,day,quantity\nreceipt,1,999\n"),
        }),
    ):
        reply = await owner.post(target, json=payload)
        assert reply.status_code == 422 and "confirmed" in reply.text
    for sector, hint in (("spares", "spare costs"), ("tooling", "tooling costs")):
        bad = entered(sector)
        bad[sector]["private-key"] = "private-extra"
        if sector == "spares":
            bad[sector]["cost"]["baseline_cents"] = "private-value"
        else:
            bad[sector]["target_cents_per_pair"] = "private-value"
        reply = await owner.post(PREVIEW, json={"sector": sector, "inputs": bad})
        assert reply.status_code == 422 and hint in reply.text.lower()
        assert "private-" not in reply.text and "ToolPlan" not in reply.text
        assert reply.headers["cache-control"] == "private, no-store"
    assert await api.count(ScenarioRevision) == before
    assert (await owner.get(path)).json()["inputs"] == saved["inputs"]


async def test_implicit_historical_assumptions_replay_but_cannot_be_reviewed_or_resubmitted(planning, plant):
    owner = planning["owner"]
    saved = await api.post(owner, api.SCENARIOS, api.new("spares"))
    path = api.SCENARIOS + "/" + saved["id"]
    old = historical("spares")
    report = evaluate("spares", old)
    fingerprint = digest({"sector": "spares", "inputs": old, "basis": {}})
    async with get_session_factory()() as session:
        await session.execute(
            update(ScenarioRevision)
            .filter_by(org_id=plant[0]["org"], scenario_id=saved["id"], version=1)
            .values(inputs=old, input_sha256=fingerprint, report=report, result_sha256=digest(report))
        )
        await session.commit()
    record = (await owner.get(path)).json()
    assert record["inputs"] == old and record["integrity"] and record["stale"]
    assert record["recheck_portfolio"] and record["recheck_industrial"]
    assert (await owner.get(path + "/packet")).status_code == 409
    replay = (await owner.post(path + "/replay")).json()
    assert replay["matches"] and replay["report"] == report
    edit = {"expected_version": 1, "inputs": old}
    assert (await owner.post(path + "/revisions", json=edit)).status_code == 422
    changed = await api.post(owner, path + "/revisions", {**edit, "inputs": inputs_for("spares")})
    assert changed["version"] == 2 and not changed["stale"]
    assert (await owner.get(path + "?version=1")).json()["inputs"] == old
