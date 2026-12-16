"""Authenticated, noncritical, synthetic industrial decisions. No source writes."""

from copy import deepcopy

import pytest
from sqlalchemy import update
from src.db.engine import get_session_factory
from src.db.planning import ScenarioRevision
from src.planning.common import digest
from src.planning.examples import preview_body

from tests import test_planning_api_pg as api
from tests.test_planning_footwear_pg import WORKSHEET, preview, source

plant, planning, pytestmark = api.plant, api.planning, api.pytestmark


def request(table):
    return {**preview_body("spares-replay"), "table": table}


@pytest.mark.parametrize("table", ["usages", "inspections", "offers"])
async def test_round_trip_identical_replay_and_unknown_columns(planning, table):
    owner = planning["owner"]
    body = request(table)
    csv = (await api.post(owner, WORKSHEET, body, 200))["csv"]
    header, first, *rows = csv.splitlines()
    receipt = await preview(owner, body, csv + first + "\r\n")
    assert receipt["synthetic"] and receipt["inputs"]["spares"] == body["inputs"]["spares"]
    report = receipt["report"]
    assert report["worksheets"][table]["rows"] == len(rows) + 2
    assert report["worksheets"][table]["unique"] == len(rows) + 1
    assert report["sector"]["source_writes"] == 0
    assert report["sector"]["realized_savings"] is None
    assert "qualification" in report["denied_actions"]
    extra = header + ",approved\n" + first + ",yes"
    assert (await owner.post(WORKSHEET, json={**body, "source": source(extra)})).status_code == 422


async def test_inspection_revision_replay_correction_and_certificate_conflict(planning):
    owner = planning["owner"]
    body = request("inspections")
    csv = (await api.post(owner, WORKSHEET, body, 200))["csv"]
    too_long = csv.replace(",30000,", ",30051,")
    bad = await preview(owner, body, too_long)
    result = bad["report"]["sector"]
    assert (
        not result["lot_reviewed"]
        and result["inspection_results"][0]["status"] == "outside acceptance criteria"
    )
    saved = await api.post(
        owner, api.SCENARIOS, {"sector": "spares", "title": "Fictional store", "inputs": bad["inputs"]}
    )
    path = api.SCENARIOS + "/" + saved["id"]
    assert (await planning["other"].get(path)).status_code == 404
    edited = deepcopy(bad["inputs"])
    edited["spares"]["evidence"]["checks"][0]["value"] = 30000
    rejected = await owner.post(path + "/revisions", json={"expected_version": 1, "inputs": edited})
    assert rejected.status_code == 422 and "detach" in rejected.text
    for mismatch in (
        csv.replace("DEMO-LOT", "OTHER"),
        csv.replace("DEMO lab", "Different lab"),
        csv.replace("H1", "H2"),
        csv.replace(",Y\r", ",X\r"),
        csv.replace(body["inputs"]["spares"]["evidence"]["baseline_sha256"], "0" * 64),
    ):
        assert mismatch != csv
        response = await owner.post(WORKSHEET, json={**body, "source": source(mismatch)})
        assert response.status_code == 422 and "certificate" in response.text
    amended = await preview(owner, {**body, "inputs": bad["inputs"]}, csv.replace(",30000,", ",30050,"))
    fixed = await api.post(owner, path + "/revisions", {"expected_version": 1, "inputs": amended["inputs"]})
    assert fixed["version"] == 2 and fixed["report"]["sector"]["lot_reviewed"]
    assert not fixed["report"]["sector"]["packet_current"]
    assert (await owner.post(path + "/replay?version=1")).json()["matches"]
    assert (await owner.get(path + "?version=1")).json()["inputs"]["sheets"]["inspections"] == source(
        too_long
    )


async def test_reassignment_without_valid_scope_blocks_a_packet(planning):
    owner = planning["owner"]
    body = request("usages")
    csv = (await api.post(owner, WORKSHEET, body, 200))["csv"]
    first = csv.splitlines()[1]
    clash = await owner.post(
        WORKSHEET, json={**body, "source": source(csv + first.replace("noncritical", "unknown"))}
    )
    assert clash.status_code == 422 and "conflicts" in clash.text
    for data in [
        csv.replace("noncritical", "unknown"),
        csv.replace("outdoor,B,holder01,,", "label holder,B,holder01,noncritical,"),
    ]:
        trial = await preview(owner, body, data)
        report = trial["report"]["sector"]
        assert not report["scope_eligible"] and not report["alternatives"]
        saved = await api.post(
            owner, api.SCENARIOS, {"sector": "spares", "title": "Excluded", "inputs": trial["inputs"]}
        )
        assert (await owner.get(api.SCENARIOS + "/" + saved["id"] + "/packet")).status_code == 409


async def test_missing_price_returns_a_limit_only_for_costed_routes(planning):
    owner = planning["owner"]
    body = request("offers")
    csv = (await api.post(owner, WORKSHEET, body, 200))["csv"]
    unpriced = csv.replace(",920,", ",,")
    data = await preview(owner, body, unpriced)
    route = data["report"]["sector"]["alternatives"][2]
    assert route["total_cents"] is None and route["ceiling_cents"] == 957
    assert route["missing_terms"] == ["unit"]
    data = await preview(owner, body, unpriced.replace(",300,", ",,"))
    route = data["report"]["sector"]["alternatives"][2]
    assert route["missing_terms"] == ["unit", "freight"] and route["ceiling_cents"] is None
    header, _, first, *_ = csv.splitlines()
    oversized = header + "\n" + "\n".join(first.replace(",Y,", f",Y{i},") for i in range(33))
    assert (await owner.post(WORKSHEET, json={**body, "source": source(oversized)})).status_code == 422


async def test_pre_baseline_revision_cannot_use_a_historical_green_result(planning, plant):
    owner = planning["owner"]
    saved = await api.post(owner, api.SCENARIOS, {**preview_body("spares-replay"), "title": "Storage sample"})
    path = api.SCENARIOS + "/" + saved["id"]
    report = saved["report"]
    report["sector"].pop("source_issues")
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=plant[0]["org"], scenario_id=saved["id"], version=1)
            .values(report=report, result_sha256=digest(report))
        )
        await db.commit()
    old = (await owner.get(path)).json()
    assert old["integrity"] and old["stale"] and old["recheck_industrial"]
    assert (await owner.get(path + "/packet")).status_code == 409


async def test_duplicated_origin_credit_keeps_history_but_blocks_packet_until_recalculated(planning, plant):
    owner = planning["owner"]
    body = preview_body("spares-replay")
    rows = body["inputs"]["spares"]["content"]["rows"]
    rows[2] = dict(rows[0])
    saved = await api.post(owner, api.SCENARIOS, {**body, "title": "Origin records"})
    path = api.SCENARIOS + "/" + saved["id"]
    assert not saved["stale"] and not saved["recheck_industrial"]
    assert saved["report"]["sector"]["finance"]["documented_local_cents"] == 0
    assert (await owner.get(path + "/packet")).status_code == 200

    # Recreate the prior calculator's internally consistent but double-counted report.
    previous = deepcopy(saved["report"])
    credit = previous["sector"]["finance"]
    credit.update(documented_local_cents=6000, excluded_origin_cents=4000)
    for i in (0, 2):
        credit["origins"][i]["reason"] = None
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=plant[0]["org"], scenario_id=saved["id"], version=1)
            .values(report=previous, result_sha256=digest(previous))
        )
        await db.commit()
    old = (await owner.get(path)).json()
    assert old["integrity"] and old["stale"] and old["recheck_industrial"]
    assert old["review_state"] == "stale" and old["report"] == previous
    assert (await owner.get(path + "/packet")).status_code == 409
    replay = (await owner.post(path + "/replay?version=1")).json()
    assert replay["stale"] and not replay["matches"] and replay["report"] == saved["report"]

    rows[2]["reference"] = "DEMO-ORIGIN-B"
    fresh = await api.post(owner, path + "/revisions", {"expected_version": 1, "inputs": body["inputs"]})
    assert fresh["version"] == 2 and not fresh["stale"] and not fresh["recheck_industrial"]
    packet = await owner.get(path + "/packet")
    assert packet.status_code == 200
    assert packet.json()["report"]["sector"]["finance"]["documented_local_cents"] == 6000
    assert (await owner.get(path + "?version=1")).json()["report"] == previous
    assert (await owner.get(path + "/packet?version=1")).status_code == 409


async def test_unbound_calendar_keeps_history_but_must_be_rechecked_before_review(planning, plant):
    owner = planning["owner"]
    body = preview_body("spares-replay")
    body["inputs"]["spares"]["calendar"].pop("site")
    saved = await api.post(owner, api.SCENARIOS, {**body, "title": "Unbound calendar"})
    path = api.SCENARIOS + "/" + saved["id"]
    assert not saved["stale"] and saved["report"]["sector"]["calendar_hold"]
    previous = saved["report"]
    previous["sector"].pop("calendar_hold")
    previous["sector"].update(arrival_min=395, supplier_lead_days=1)
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=plant[0]["org"], scenario_id=saved["id"], version=1)
            .values(report=previous, result_sha256=digest(previous))
        )
        await db.commit()
    old = (await owner.get(path)).json()
    assert old["integrity"] and old["stale"] and old["recheck_industrial"]
    assert (await owner.get(path + "/packet")).status_code == 409
    saved["inputs"]["spares"]["calendar"]["site"] = "Y"
    fresh = await api.post(owner, path + "/revisions", {"expected_version": 1, "inputs": saved["inputs"]})
    assert not fresh["stale"] and fresh["report"]["sector"]["arrival_min"] == 395
    assert "site" not in (await owner.get(path + "?version=1")).json()["inputs"]["spares"]["calendar"]


async def test_an_arrival_that_omitted_setup_from_free_minutes_requires_a_new_review(planning, plant):
    owner = planning["owner"]
    body = preview_body("spares-replay")
    minutes = body["inputs"]["spares"]["free_minutes"]
    # The earlier result for 369 free minutes priced the same route as an exact fit.
    minutes["mill"] = 370
    previous = (await api.post(owner, api.BASE + "/preview", body, 200))["report"]
    assert previous["sector"]["arrival_min"] == 395
    minutes["mill"] = 369
    saved = await api.post(owner, api.SCENARIOS, {**body, "title": "Two mill setups"})
    path = api.SCENARIOS + "/" + saved["id"]
    current = saved["report"]["sector"]
    assert current["overload_min"]["mill"] == 1 and current["arrival_min"] is None
    assert current["alternatives"][-1]["total_cents"] is None
    previous["sector"]["packet_sha256"] = current["packet_sha256"]
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=plant[0]["org"], scenario_id=saved["id"], version=1)
            .values(report=previous, result_sha256=digest(previous))
        )
        await db.commit()

    old = (await owner.get(path)).json()
    assert old["integrity"] and old["stale"] and old["recheck_industrial"]
    assert old["report"] == previous and (await owner.get(path + "/packet")).status_code == 409
    replay = (await owner.post(path + "/replay?version=1")).json()
    assert replay["stale"] and not replay["matches"] and replay["report"] == saved["report"]

    minutes["mill"] = 370
    fresh = await api.post(owner, path + "/revisions", {"expected_version": 1, "inputs": body["inputs"]})
    assert not fresh["stale"] and fresh["report"]["sector"]["arrival_min"] == 395
    assert (await owner.get(path + "/packet")).status_code == 200
    assert (await owner.get(path + "/packet?version=1")).status_code == 409
    assert (await owner.get(path + "?version=1")).json()["report"] == previous
