"""Authenticated worksheet revision history on an isolated migrated database."""

import hashlib
from copy import deepcopy

import pytest
from sqlalchemy import update
from src.db.engine import get_session_factory
from src.db.planning import Scenario, ScenarioRevision
from src.planning.common import digest
from src.planning.examples import preview_body
from src.planning.samples import inputs_for

from tests import test_planning_api_pg as api
from tests.test_planning_pilot import document, forecast, invoice

plant, planning, pytestmark = api.plant, api.planning, api.pytestmark
WORKSHEET = api.BASE + "/worksheet"


def source(text):
    return {"csv": text, "file_sha256": hashlib.sha256(text.encode()).hexdigest()}


def request(table):
    if table in {"plants", "movements"}:
        return {"sector": "spares", "inputs": inputs_for("spares"), "table": table}
    return {**preview_body("tooling-ramp"), "table": table}


async def preview(client, body, csv):
    return await api.post(client, WORKSHEET, {**body, "source": source(csv)}, 200)


async def test_scoped_templates_follow_the_same_sign_in_and_never_write(planning):
    viewer = planning["viewer"]
    before = await api.count(Scenario)
    assert (await planning["anonymous"].post(WORKSHEET, json=request("uses"))).status_code == 401
    for table in ("uses", "demand", "evidence", "sites", "movements", "plants"):
        body = request(table)
        contents = await viewer.post(WORKSHEET, json=body)
        assert contents.status_code == 200 and contents.headers["cache-control"] == "private, no-store"
        csv = "\ufeff" + contents.json()["csv"]
        output = await preview(viewer, body, csv)
        assert output["synthetic"]
        assert output["report"]["worksheets"][table]["file_sha256"] == source(csv)["file_sha256"]
        assert output["inputs"][body["sector"]] == body["inputs"][body["sector"]]
    assert await api.count(Scenario) == before
    assert (await viewer.post(WORKSHEET, json={**request("plants"), "table": "uses"})).status_code == 422


async def test_conflicting_rows_cannot_replace_saved_file_or_masquerade_as_replayed(planning):
    owner = planning["owner"]
    body = request("uses")
    contents = await api.post(owner, WORKSHEET, body, 200)
    csv = contents["csv"]
    row = csv.splitlines()[1]
    replay = await preview(owner, body, csv + row + "\r\n")
    assert replay["report"]["worksheets"]["uses"]["rows"] == 9
    assert replay["report"]["sector"]["use_count"] == 8
    initial = {"title": "Family trial", "sector": "tooling", "inputs": replay["inputs"]}
    saved = await api.post(owner, api.SCENARIOS, initial)
    path = api.SCENARIOS + "/" + saved["id"]
    assert (await planning["other"].get(path)).status_code == 404
    assert (await planning["viewer"].post(api.SCENARIOS, json=initial)).status_code == 403
    issue = await owner.post(WORKSHEET, json={**body, "source": source(csv + row.replace("pair", "piece"))})
    assert issue.status_code == 422 and "Row 10 conflicts" in issue.text
    assert (await owner.get(path)).json()["inputs"] == replay["inputs"]
    revision = deepcopy(initial["inputs"])
    revision["tooling"]["uses"][0]["style"] = "Local edit"
    rejected = await owner.post(path + "/revisions", json={"expected_version": 1, "inputs": revision})
    assert rejected.status_code == 422 and "detach" in rejected.text
    corrected = await preview(owner, body, csv.replace("Practice", "New market"))
    fresh = await api.post(owner, path + "/revisions", {"expected_version": 1, "inputs": corrected["inputs"]})
    assert fresh["version"] == 2 and fresh["input_sha256"] != saved["input_sha256"]
    assert (await owner.post(path + "/replay?version=1")).json()["matches"]
    history = (await owner.get(path + "?version=1")).json()
    assert history["stale"] and history["inputs"] == replay["inputs"]
    assert (await owner.get(path + "/packet?version=1")).status_code == 409
    assert (await owner.post(path + "/replay?version=2")).json()["matches"]


async def test_site_directory_cannot_move_job_or_lend_sister_approval(planning):
    owner = planning["owner"]
    body = request("sites")
    csv = (await api.post(owner, WORKSHEET, body, 200))["csv"]
    header, row = csv.splitlines()
    sister = row.replace("DEMO-Y", "DEMO-X").replace(",Y,Y,", ",X,X,")
    mismatch = await preview(owner, body, header + "\n" + sister)
    assert mismatch["inputs"]["tooling"]["facility"]["site"] == "Y"
    assert mismatch["report"]["sector"]["facility_status"] == "unknown"
    assert not mismatch["report"]["worksheets"]["sites"]["matched"]
    corrected = await preview(owner, {**body, "inputs": mismatch["inputs"]}, csv + sister)
    assert corrected["report"]["sector"]["facility_status"] == "review"
    assert corrected["report"]["worksheets"]["sites"]["scope_counts"] == {"review": 2}
    wrong = await preview(owner, body, csv.replace("DEMO-Y", "SISTER"))
    assert wrong["report"]["sector"]["facility_status"] == "unknown"
    revoked = await preview(owner, body, csv.replace("active", "revoked"))
    assert revoked["report"]["sector"]["facility_status"] == "denied"
    injected = header + ",run_day\n" + row + ",15"
    assert (await owner.post(WORKSHEET, json={**body, "source": source(injected)})).status_code == 422


async def test_pre_coverage_history_is_read_only_until_recalculated(planning, plant):
    owner = planning["owner"]
    saved = await api.post(owner, api.SCENARIOS, {**preview_body("tooling-ramp"), "title": "Late decision"})
    path = api.SCENARIOS + "/" + saved["id"]
    report = saved["report"]
    report["sector"].pop("material_review")
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=plant[0]["org"], scenario_id=saved["id"], version=1)
            .values(report=report, result_sha256=digest(report))
        )
        await db.commit()
    old = (await owner.get(path)).json()
    assert old["integrity"] and old["stale"] and old["recheck_footwear"]
    assert (await owner.get(path + "/packet")).status_code == 409
    fresh = await api.post(owner, path + "/revisions", {"expected_version": 1, "inputs": saved["inputs"]})
    assert not fresh["stale"] and fresh["report"]["sector"]["material_review"]["RSL"]["covered"] == 8


@pytest.mark.parametrize("missing", ["invoice_route", "rejected_left"])
async def test_unsupported_invoice_figures_stay_in_history_but_cannot_enter_a_new_packet(
    planning, plant, missing
):
    owner = planning["owner"]
    body = preview_body("tooling-actuals")
    case = body["inputs"]["tooling"]
    if missing == "rejected_left":
        for row in case["invoices"]:
            row["rejected_left"] = 0
    priced = await api.post(owner, api.BASE + "/preview", body, 200)
    assert priced["report"]["sector"]["error_each_cents"] == 1
    if missing == "invoice_route":
        del case["invoice_route"]
    else:
        for row in case["invoices"]:
            row.pop("rejected_left", None)
    saved = await api.post(owner, api.SCENARIOS, {**body, "title": "Invoice comparison"})
    path = api.SCENARIOS + "/" + saved["id"]
    assert not saved["stale"]
    if missing == "invoice_route":
        assert saved["report"]["sector"]["error_each_cents"] is None
        assert saved["report"]["sector"]["invoice_comparison_hold"]
    else:
        assert saved["report"]["sector"]["rejected_pieces"] == {"L": None, "R": 3}
        assert saved["report"]["sector"]["error_each_cents"] == 1
    # Recreate the intact pre-fix result with an inferred route or a missing count treated as zero.
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=plant[0]["org"], scenario_id=saved["id"], version=1)
            .values(report=priced["report"], result_sha256=priced["result_sha256"])
        )
        await db.commit()
    old = (await owner.get(path)).json()
    assert old["integrity"] and old["stale"] and old["recheck_footwear"]
    assert (await owner.get(path + "/packet")).status_code == 409
    replay = (await owner.post(path + "/replay?version=1")).json()
    assert not replay["matches"] and replay["report"] == saved["report"]
    corrected = deepcopy(saved["inputs"])
    corrected["tooling"]["options"].reverse()
    corrected["tooling"]["invoice_route"] = "refurbish"
    if missing == "rejected_left":
        for row in corrected["tooling"]["invoices"]:
            row["rejected_left"] = 0
    fresh = await api.post(owner, path + "/revisions", {"expected_version": 1, "inputs": corrected})
    assert not fresh["stale"] and fresh["report"]["sector"]["error_each_cents"] == 1
    if missing == "rejected_left":
        assert fresh["report"]["sector"]["rejected_pieces"] == {"L": 0, "R": 3}
    assert (await owner.get(path + "/packet")).status_code == 200
    history = (await owner.get(path + "?version=1")).json()
    assert history["inputs"] == saved["inputs"] and history["input_sha256"] == saved["input_sha256"]
    assert history["report"] == priced["report"] and history["result_sha256"] == priced["result_sha256"]


async def test_prior_refurbishment_overbooking_requires_a_new_revision(planning, plant):
    owner = planning["owner"]
    body = preview_body("tooling-ramp")
    body["inputs"]["tooling"]["tool"]["reserved"] = 150
    saved = await api.post(owner, api.SCENARIOS, {**body, "title": "Reserved cycles"})
    path = api.SCENARIOS + "/" + saved["id"]
    report = saved["report"]
    old = report["sector"]["options"][0]
    old.pop("cycle_limit")
    old.update(cycles_short=0, plan="review")
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=plant[0]["org"], scenario_id=saved["id"], version=1)
            .values(report=report, result_sha256=digest(report))
        )
        await db.commit()
    previous = (await owner.get(path)).json()
    assert previous["integrity"] and previous["stale"] and previous["recheck_footwear"]
    assert (await owner.get(path + "/packet")).status_code == 409
    fresh = await api.post(owner, path + "/revisions", {"expected_version": 1, "inputs": saved["inputs"]})
    assert not fresh["stale"] and fresh["report"]["sector"]["options"][0]["cycles_short"] == 51
    assert fresh["report"]["sector"]["options"][0]["calendar"]["arrival_min"] is None


@pytest.mark.parametrize("change", ["week", "material", "receipt", "bid", "fixture", "shift"])
async def test_prior_tooling_claims_are_readable_but_cannot_anchor_new_returns(planning, plant, change):
    owner = planning["owner"]
    body = {"sector": "tooling", "inputs": forecast()}
    prior = await api.post(owner, api.BASE + "/preview", body, 200)
    case = body["inputs"]["tooling"]
    if change == "week":
        case["demand"][1]["week"] = 1
    elif change == "material":
        case["calendar"].pop("material_ready")
    elif change == "receipt":
        case["transfer"].pop("receipts")
    elif change == "shift":
        case["shift_min"] -= 1
    elif change == "fixture":
        for use in case["uses"]:
            if use["id"] in {"MLNA", "MRNA"}:
                use["fixture"] = "F-03"
    else:
        case["bid"].pop("uses")
    saved = await api.post(owner, api.SCENARIOS, {**body, "title": "Historic tooling estimate"})
    assert not saved["stale"] and saved["report"]["sector"]["plan"] == "hold"
    path = api.SCENARIOS + "/" + saved["id"]
    # Recreate an intact old snapshot with a claim predating this guard.
    if change == "shift":
        windows = {row["action"]: row["calendar"] for row in prior["report"]["sector"]["options"]}
        prior["report"] = deepcopy(saved["report"])
        repair = next(row for row in prior["report"]["sector"]["options"] if row["action"] == "refurbish")
        assert repair["short_min"] == 1 and repair["calendar"]["arrival_min"] is None
        repair["calendar"] = windows["refurbish"]
        assert repair["calendar"]["arrival_min"] == 582
        prior["result_sha256"] = digest(prior["report"])
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=plant[0]["org"], scenario_id=saved["id"], version=1)
            .values(report=prior["report"], result_sha256=prior["result_sha256"])
        )
        await db.commit()
    old = (await owner.get(path)).json()
    assert old["integrity"] and old["stale"] and old["recheck_footwear"]
    assert old["report"] == prior["report"] and (await owner.get(path + "/packet")).status_code == 409
    replay = (await owner.post(path + "/replay?version=1")).json()
    assert not replay["matches"] and replay["report"] == saved["report"]
    returns = {
        **document(invoice(use_id=saved["id"])),
        "scenario_id": saved["id"],
        "version": 1,
        "result_sha256": old["result_sha256"],
        "input_sha256": old["input_sha256"],
    }
    request = {"sector": "tooling", "inputs": {**body["inputs"], "returns": returns}}
    assert (await owner.post(api.BASE + "/preview", json=request)).status_code == 409
    fresh = await api.post(owner, path + "/revisions", {"expected_version": 1, "inputs": saved["inputs"]})
    assert not fresh["stale"] and fresh["report"] == saved["report"]
    if change == "fixture":
        assert fresh["report"]["sector"]["fixture_gap"]["uses"] == ["MLNA"]
        assert (await owner.get(path + "/packet")).status_code == 409
        returns.update(version=2, input_sha256=fresh["input_sha256"], result_sha256=fresh["result_sha256"])
        assert (await owner.post(api.BASE + "/preview", json=request)).status_code == 409
        restored = await api.post(
            owner, path + "/revisions", {"expected_version": 2, "inputs": forecast()}
        )
        assert not restored["stale"] and restored["report"] == prior["report"]
        assert (await owner.get(path + "/packet")).status_code == 200


async def test_untrusted_content_never_changes_identity_or_creates_a_real_claim(planning):
    owner = planning["owner"]
    body = request("uses")
    csv = (await api.post(owner, WORKSHEET, body, 200))["csv"]
    header, row, *_ = csv.splitlines()
    for file in [
        source(header),
        source(header + ",id\n" + row + ",alias"),
        source(csv.replace("Practice", "=1+2")),
        source(csv.replace(",pair,", ",dozen,")),
        source(csv.replace("Practice", "a" * 161)),
        source(csv.replace("Practice", "ա" * 160) * 300),
        source(header + "\n" + (row + "\n") * 1001),
        {**source(csv), "csv": csv.replace("Practice", "changed")},
    ]:
        response = await owner.post(WORKSHEET, json={**body, "source": file})
        assert response.status_code == 422
    label = "سنغافورة, 東京"
    csv = csv.replace("Practice", '"' + label + '"').replace("size_system", " Size System ")
    got = await preview(owner, body, csv)
    assert got["inputs"]["tooling"]["uses"][0]["style"] == label
    assert got["synthetic"] and "qualification" in got["report"]["denied_actions"]
    assert got["report"]["portfolio"]["realized_cents"] is None


async def test_directory_and_selected_site_share_permission_effectivity_checks(planning):
    owner = planning["owner"]
    body = request("sites")
    for role, permissions in [
        ("prototype", ["trial"]),
        ("prototype", ["prototype"]),
        ("fixture", ["production"]),
    ]:
        site = body["inputs"]["tooling"]["facility"]
        site.update(role=role, permissions=permissions)
        csv = (await api.post(owner, WORKSHEET, body, 200))["csv"]
        report = (await preview(owner, body, csv))["report"]
        assert report["sector"]["facility_status"] == "denied"
        assert report["worksheets"]["sites"]["scope_counts"] == {"denied": 1}
        assert report["sector"]["plan"] == "hold"
