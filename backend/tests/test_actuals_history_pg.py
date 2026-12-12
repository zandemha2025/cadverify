"""Compare synthetic observations to the selected run and preserve held history."""
from __future__ import annotations

import hashlib
import os

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from src.api.actuals import router
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.auth.rate_limit import limiter
from src.db.engine import get_session_factory
from src.db.models import (
    Batch,
    BatchItem,
    CostDecision,
    GroundTruthRecordRow,
    OrgCalibration,
)
from src.services.cost_decision_service import CALIBRATION_HOLD
from src.services.usage_access import now

from tests.test_actuals_api import _result
from tests.test_rfq_supplier_copy_pg import _cleanup, _seed

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="Needs disposable PostgreSQL"),
]


@pytest_asyncio.fixture
async def records(tmp_path, monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_DISABLED", "1")
    monkeypatch.setenv("DASHBOARD_SESSION_SECRET", os.urandom(32).hex())
    monkeypatch.setenv("OBJECT_STORE_LOCAL_ROOT", str(tmp_path / "store"))
    monkeypatch.setenv("CADVERIFY_CALIBRATION_DIR", str(tmp_path / "fixtures"))
    w = await _seed()
    try:
        async with get_session_factory()() as db, db.begin():
            run = (await db.scalars(select(Batch).filter_by(org_id=w["org"]))).one()
            old = (await db.scalars(select(CostDecision).join(
                BatchItem, BatchItem.cost_decision_id == CostDecision.id).filter(BatchItem.batch_id == run.id))).one()
            other = (await db.scalars(select(CostDecision).filter_by(ulid=w["rechecked"]))).one()
            old.result_json = _result(4.0, 40.0)
            old.user_disposition = "inhouse"
            old.disposition_updated_at = old.created_at
            other.result_json = _result(8.0, 80.0)
            other.user_disposition = "outside"
            other.disposition_updated_at = other.created_at
            w.update(run=run.ulid, original=old.ulid, mesh=old.mesh_hash)
            for name, units, amount, origin in (
                ("small", 100, 36, "actual"),
                ("single", 1, 225, "actual"),
                ("unknown", 100, 90, "archive"),
            ):
                db.add(GroundTruthRecordRow(
                    org_id=w["org"], user_id=w["user"], part_id=name, evidence_sha256=old.mesh_hash,
                    quantity=units, process="cnc_3axis", source_type=origin, material_class="aluminum",
                    actual_unit_cost_usd=amount, source=name, match_basis="file_hash",
                ))
        app = FastAPI()
        app.state.limiter = limiter
        app.include_router(router)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                               cookies={COOKIE_NAME: sign(w["user"])}) as client:
            yield client, w
    finally:
        await _cleanup(w)


async def get(client, url):
    response = await client.get(url)
    assert response.status_code == 200, response.text
    return response.json()


async def test_run_stays_bound_to_original_decision_and_outcome(records):
    client, w = records
    current = await get(client, "/accuracy")
    assert {r["record_id"] for r in current["rows"]} == {w["rechecked"]}
    for path, key in [("/accuracy", "rows"), ("/report", "accuracy_rows")]:
        report = await get(client, path + "?run=" + w["run"])
        costs = {r["reference"]: r for r in report[key]}
        assert costs["small"]["record_id"] == w["original"]
        assert costs["small"]["cost"]["estimate"] == 40
        assert costs["single"]["cost"]["estimate"] == 120
        assert costs["single"]["cost"]["actual"] == 225
        if path == "/report":
            assert [r["code"] for r in report["decisions"]] == ["inhouse"]


async def test_unknown_origin_cannot_join_a_shop_comparison(records):
    client, _ = records
    result = await get(client, "/accuracy")
    item, = [r for r in result["rows"] if r["reference"] == "unknown"]
    assert item["cost"] is None and item["hours"] is None
    assert "source" in item["note"].lower()
    assert result["summary"]["compared"] == 2


async def test_quarantined_run_never_borrows_a_later_price(records):
    client, w = records
    async with get_session_factory()() as db, db.begin():
        row = (await db.scalars(select(CostDecision).filter_by(ulid=w["original"]))).one()
        row.stale_at = now()
        row.stale_reason = CALIBRATION_HOLD
    result = await get(client, "/accuracy?run=" + w["run"])
    assert result["summary"]["compared"] == 0
    assert all(not r["cost"] and not r["hours"] for r in result["rows"])
    assert (await get(client, "/accuracy"))["summary"]["compared"] == 2
    for path in ("/report", "/report.pdf"):
        assert (await client.get(path + "?run=" + w["run"])).status_code == 409


async def test_undo_does_not_restore_unverified_historical_factors(records):
    client, w = records
    async with get_session_factory()() as db, db.begin():
        db.add(OrgCalibration(org_id=w["org"], status="applied", applied_by=w["user"],
                              factors={"cnc_3axis": {"cost": 1.234}}, basis={"parts": 8}))
    held, = (await get(client, "/calibration"))["history"]
    assert held["held"] and held["factors"] == {}
    undo = await client.post("/calibration/undo")
    assert undo.status_code == 200, undo.text
    retired, = undo.json()["history"]
    assert retired["status"] == "undone" and not retired["in_effect"]
    assert retired["factors"] == {}
    assert (await get(client, "/calibration"))["history"] == [retired]


async def apply_fixture(client, w):
    async with get_session_factory()() as db, db.begin():
        for i in range(8):
            mesh = hashlib.sha256(f"fixture-{i}".encode()).hexdigest()
            db.add(CostDecision(
                user_id=w["user"], org_id=w["org"], mesh_hash=mesh, params_hash="fixture", engine_version="t",
                filename=f"job-{i}.stl", file_type="stl", result_json=_result(4, 40),
            ))
            db.add(GroundTruthRecordRow(
                org_id=w["org"], user_id=w["user"], part_id=f"job-{i}", evidence_sha256=mesh,
                quantity=100, process="cnc_3axis", source_type="actual", material_class="aluminum",
                actual_unit_cost_usd=36, source=f"job-{i}", match_basis="file_hash",
            ))
    response = await client.post("/calibration/apply", json={})
    assert response.status_code == 200, response.text
    return response.json()["applied"]


async def test_numerous_undos_cannot_hide_the_active_adjustment(records):
    client, w = records
    applied = await apply_fixture(client, w)
    async with get_session_factory()() as db, db.begin():
        for _ in range(21):
            db.add(OrgCalibration(org_id=w["org"], status="undone", applied_by=w["user"],
                                  factors={"cnc_3axis": {"cost": 1.1}}, basis={}))
    state = await get(client, "/calibration")
    current, = [h for h in state["history"] if h["in_effect"]]
    assert current == applied and current["factors"]
    assert (await get(client, "/accuracy"))["calibration"] == current
    assert (await get(client, "/report"))["calibration"] == current


@pytest.mark.parametrize("failure", ["missing", "held", "changed"])
async def test_shop_adjustment_depends_on_original_estimates(records, failure):
    client, w = records
    applied = await apply_fixture(client, w)
    async with get_session_factory()() as db, db.begin():
        target = (await db.scalars(select(CostDecision).filter_by(org_id=w["org"], filename="job-3.stl"))).one()
        if failure == "missing":
            await db.delete(target)
        elif failure == "held":
            target.stale_at = now()
            target.stale_reason = CALIBRATION_HOLD
        else:
            target.result_json = _result(4, 49)
    current, = (await get(client, "/calibration"))["history"]
    assert current["id"] == applied["id"] and current["held"]
    assert not current["in_effect"] and current["factors"] == {}
    assert "decision_ids" not in current["basis"] and "source_ids" not in current["basis"]
    assert (await get(client, "/report"))["calibration"] is None


async def test_two_runs_with_the_same_file_keep_separate_quantity_breaks(records):
    client, w = records
    async with get_session_factory()() as db, db.begin():
        later = (await db.scalars(select(CostDecision).filter_by(ulid=w["rechecked"]))).one()
        later.result_json = {**later.result_json, "estimates": [
            {**later.result_json["estimates"][1], "quantity": 500},
        ]}
        batch = Batch(user_id=w["user"], org_id=w["org"], job_type="catalog", status="completed",
                      input_mode="zip", manifest_json={"catalog": {"quantity": 500, "items": {}}})
        db.add(batch)
        await db.flush()
        db.add(BatchItem(batch_id=batch.id, org_id=w["org"], filename=later.filename,
                         status="completed", cost_decision_id=later.id))
        db.add(GroundTruthRecordRow(org_id=w["org"], user_id=w["user"], part_id="later",
                                    quantity=500, process="cnc_3axis", evidence_sha256=later.mesh_hash,
                                    material_class="aluminum", source="later", actual_unit_cost_usd=75))
        newer = batch.ulid
    for run, match, skip, observed, price in [(w["run"], "small", "later", 36, 40),
                                               (newer, "later", "small", 75, 80)]:
        payload = await get(client, "/accuracy?run=" + run)
        values = {r["reference"]: r for r in payload["rows"]}
        assert values[match]["cost"]["actual"] == observed and values[match]["cost"]["estimate"] == price
        assert values[skip]["cost"] is None and values[skip]["note"]
        assert payload["summary"]["record_basis"] == "run"



async def test_undo_targets_only_the_application_the_buyer_reviewed(records):
    client, w = records
    prior = await apply_fixture(client, w)
    async with get_session_factory()() as db, db.begin():
        newer = OrgCalibration(org_id=w["org"], status="applied", applied_by=w["user"],
                               factors={"cnc_3axis": {"cost": 1.15}}, basis={"parts": 8})
        db.add(newer)
        await db.flush()
        target = newer.ulid
    assert (await client.post("/calibration/undo?expected=" + prior["id"])).status_code == 409
    assert (await client.post("/calibration/undo")).status_code == 409
    path = "/calibration/undo?expected=" + target
    result = await client.post(path)
    assert result.status_code == 200
    assert result.json()["undone"] == target and result.json()["in_effect"] == prior
    assert (await client.post(path)).status_code == 409
    assert (await get(client, "/accuracy"))["calibration"] == prior
    assert (await client.post("/calibration/undo?expected=" + prior["id"])).json()["in_effect"] is None


async def test_run_and_part_filter_never_revert_to_latest(records):
    client, w = records
    path = "/accuracy?run=" + w["run"] + "&part="
    data = await get(client, path + w["mesh"])
    assert data["scope"] == {"part": w["mesh"], "run": w["run"]}
    assert {r["record_id"] for r in data["rows"]} == {w["original"]}
    assert (await client.get(path + "f" * 64)).status_code == 404


async def test_single_run_with_conflicting_prices_requires_review(records):
    client, w = records
    async with get_session_factory()() as db, db.begin():
        run = (await db.scalars(select(Batch).filter_by(ulid=w["run"]))).one()
        other = (await db.scalars(select(CostDecision).filter_by(ulid=w["rechecked"]))).one()
        db.add(BatchItem(batch_id=run.id, org_id=w["org"], filename="different-name.step",
                         status="completed", cost_decision_id=other.id))
    payload = await get(client, "/accuracy?run=" + w["run"])
    assert payload["summary"]["compared"] == 0
    assert (await client.get("/report?run=" + w["run"])).status_code == 409


async def test_new_estimate_does_not_reassign_an_applied_adjustment(records):
    client, w = records
    current = await apply_fixture(client, w)
    async with get_session_factory()() as db, db.begin():
        target = (await db.scalars(select(CostDecision).filter_by(org_id=w["org"], filename="job-3.stl"))).one()
        db.add(CostDecision(user_id=w["user"], org_id=w["org"], mesh_hash=target.mesh_hash,
                            params_hash="other", engine_version="new", filename=target.filename,
                            file_type="stl", result_json=_result(4, 94)))
    assert (await get(client, "/accuracy"))["calibration"] == current
    assert current["basis"]["job_count"] == 10 and current["basis"]["estimate_count"] == 9
