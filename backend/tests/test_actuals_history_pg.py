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
from src.api.supplier_evidence import router as evidence_router
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.auth.rate_limit import limiter
from src.db.engine import get_session_factory
from src.db.models import (
    Batch,
    BatchItem,
    CostDecision,
    GroundTruthRecordRow,
    OrgCalibration,
    PartContext,
)
from src.services.calibration_service import apply_org_calibration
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
        app.include_router(evidence_router, prefix="/evidence")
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


@pytest.mark.parametrize("cached", [False, True])
async def test_catalog_import_keeps_the_buyers_newer_price_and_yearly_quantity(records, monkeypatch, cached):
    from src.jobs.batch_tasks import _declare_list_facts
    from src.services import part_context_service as pcs, usage_access
    from tests.test_rfq_supplier_copy_pg import PLATE

    _, w = records
    org, part = w["org"], w["mesh"]
    lock = usage_access.lock_key
    edited = False
    async with get_session_factory()() as worker:
        if cached:
            # Retain an ORM reference from an earlier transaction in this batch.
            old = await pcs.upsert_context(worker, org, part, {"buy_price": pcs.normalize_buy_price(
                {"usd_each": 0.02}, source="parts_list")})
            await worker.commit()
            assert old.annual_volume is None

        async def buyer_first(session, *key):
            nonlocal edited
            if session is worker and not edited:
                async with get_session_factory()() as buyer, buyer.begin():
                    await pcs.upsert_context(buyer, org, part, {"annual_volume": 25, "buy_price": {"usd_each": 0.004}})
                edited = True
            await lock(session, *key)

        monkeypatch.setattr(usage_access, "lock_key", buyer_first)
        await _declare_list_facts(worker, org, w["user"], w["run"], PLATE,
                                  {"current_price_usd": 0.05, "quantity": 100})
        assert edited
        if cached:
            assert old.annual_volume == 25

    async with get_session_factory()() as db:
        row = await pcs.get_context(db, org, part)
        assert row.annual_volume == 25
        assert row.buy_price["usd_each"] == 0.004 and row.buy_price["source"] == "you"


async def test_catalog_spec_review_compares_the_last_committed_finish(records):
    from src.jobs.batch_tasks import _declare_list_specs
    from src.services import part_context_service as pcs
    from tests.test_rfq_supplier_copy_pg import PLATE

    _, w = records
    org, part = w["org"], w["mesh"]
    finish = {"finishes": ["anodize_ii"]}
    async with get_session_factory()() as worker:
        old = await pcs.upsert_context(worker, org, part, {"part_specs": finish})
        await worker.commit()
        async with get_session_factory()() as buyer, buyer.begin():
            await pcs.upsert_context(buyer, org, part, {"part_specs": {"finishes": ["anodize_iii"]}})
        assert old.part_specs == finish
        await _declare_list_specs(worker, org, w["user"], PLATE, finish)

    async with get_session_factory()() as db:
        assert (await pcs.get_context(db, org, part)).part_specs == finish
        decision = (await db.scalars(select(CostDecision).filter_by(ulid=w["rechecked"]))).one()
        assert decision.stale_reason == "part_specs_changed"


async def test_board_and_split_file_read_the_signed_supplier_price(records):
    from src.services import catalog_run_service as catalog

    _, w = records
    async with get_session_factory()() as db, db.begin():
        run = (await db.scalars(select(Batch).filter_by(ulid=w["run"]))).one()
        original = (await db.scalars(select(CostDecision).filter_by(ulid=w["original"]))).one()
        original.user_disposition = "supplier"
        original.disposition_basis = {"supplier": True, "quantity": 250, "usd_each": 0.004, "price_source": "you"}
        original.approved_by_user_id = w["user"]
        context = PartContext(org_id=w["org"], mesh_hash=w["mesh"])
        db.add(context)
        for amount, stale in [(0.004, False), (0.0049, True), (0.004, False)]:
            context.buy_price = {"usd_each": amount, "source": "you"}
            await db.flush()
            board = await catalog.build_board(db, run)
            row, = board["rows"]
            assert row["outcome"] == "supplier"
            assert row["signoff"]["by_user_id"] == w["user"]
            assert row["signoff"]["stale"] is stale
            assert board["answer"]["saving_usd"] is None
        split = {"housing.step": {"designs": [{"decision_ulid": original.ulid}]}}
        saved, _ = await catalog._split_records(db, w["org"], split)
        assert saved[original.ulid]["governance"]["disposition_basis"] == original.disposition_basis


async def test_all_parts_excludes_an_older_signature_but_the_selected_run_retains_it(records):
    client, w = records
    async with get_session_factory()() as db, db.begin():
        older = (await db.scalars(select(CostDecision).filter_by(ulid=w["original"]))).one()
        older.user_disposition = "supplier"
        older.disposition_basis = {"supplier": True, "quantity": 250, "usd_each": 0.004, "price_source": "you"}
        older.approved_by_user_id = w["user"]
        db.add(PartContext(org_id=w["org"], mesh_hash=w["mesh"], buy_price={"usd_each": 0.05, "source": "you"}))
        newer = (await db.scalars(select(CostDecision).filter_by(ulid=w["rechecked"]))).one()
        newer.filename = "new-name.step"
        newer.user_disposition = None
        newer.disposition_updated_at = None

    all_parts = await get(client, "/report")
    assert all_parts["decisions"] == []
    assert all_parts["signoffs"] == {"signed_off": 0, "out_of_date": 0, "recorded": 0}

    selected = await get(client, "/report?run=" + w["run"])
    choice, = selected["decisions"]
    assert choice["cost_decision_id"] == w["original"] and choice["quantity"] == 250
    assert choice["code"] == "supplier" and choice["file_name"] == "plate-with-boss.step"
    assert choice["signoff"]["stale_reason"] == "supplier_basis_changed"
    assert selected["signoffs"] == {"signed_off": 1, "out_of_date": 1, "recorded": 1}


async def test_an_older_supplier_signature_survives_the_fifty_row_report_limit(records):
    from datetime import timedelta

    client, w = records
    stamp = now() - timedelta(days=2)
    async with get_session_factory()() as db, db.begin():
        for i in range(50):
            when = stamp + timedelta(minutes=i)
            db.add(CostDecision(
                user_id=w["user"], org_id=w["org"], filename=f"prior-{i}.step", file_type="step",
                mesh_hash=hashlib.sha256(f"prior-{i}".encode()).hexdigest(), params_hash=f"prior-{i}",
                engine_version="fixture", result_json=_result(8.0, 80.0), quantities=[1, 100],
                user_disposition="outside" if i else "supplier", disposition_updated_at=when,
                disposition_basis=None if i else {"supplier": True, "quantity": 100, "usd_each": 0.004, "price_source": "you"},
                approval_status="approved", approved_at=when, created_at=when,
            ))

    report = await get(client, "/report")
    assert report["signoffs"] == {"signed_off": 51, "out_of_date": 1, "recorded": 51}
    assert len(report["decisions"]) == 50
    oldest, newest = report["decisions"][:2]
    assert oldest["file_name"] == "prior-0.step"
    assert oldest["signoff"]["stale_reason"] == "supplier_basis_changed"
    assert newest["file_name"] == "plate-with-boss.step"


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
    active = [h for h in state["history"] if h["in_effect"]]
    assert active == [applied]
    current = active[0]
    assert current["factors"]
    assert (await get(client, "/accuracy"))["calibration"] == current
    assert (await get(client, "/report"))["calibration"] == current


async def test_impact_tracks_a_saved_adjustment_past_undo_and_loss_of_sources(records):
    client, w = records
    applied = await apply_fixture(client, w)
    key = applied["id"]
    async with get_session_factory()() as db, db.begin():
        target = (await db.scalars(select(CostDecision).filter_by(ulid=w["single"]))).one()
        saved = await apply_org_calibration(db, w["org"], _result(4, 40))
        assert saved["calibration"]["id"] == key
        target.result_json = saved

    async def review(status, verified):
        report = await get(client, "/evidence/impact")
        assert "unverified_decision_lineage" in report["promotion_blockers"]
        legacy = report["legacy"]
        decision, = [r for r in legacy["decisions"] if r["id"] == w["single"]]
        assert decision["impact"] == "unknown" and not decision["quarantined"]
        assert [(r["quantity"], r["adjustment_id"], r["link"]) for r in decision["calibrated_routes"]] == [
            (1, key, "recorded"), (100, key, "recorded"),
        ]
        trace, = [a for a in legacy["shop_adjustments"] if a["id"] == key]
        assert trace["status"] == status and trace["sources_current"] is verified
        if verified:
            assert trace["factors"]["cnc_3axis"]["cost"] == applied["factors"]["cnc_3axis"]["cost"]
        else:
            assert trace["factors"] == {}
        return legacy["fingerprint"]

    original = await review("active", True)
    assert (await client.post("/calibration/undo?expected=" + key)).status_code == 200
    async with get_session_factory()() as db, db.begin():
        for _ in range(21):
            db.add(OrgCalibration(org_id=w["org"], status="undone", applied_by=w["user"], factors={}, basis={}))
    assert key not in {r["id"] for r in (await get(client, "/calibration"))["history"]}
    retired = await review("undone", True)
    assert retired != original
    async with get_session_factory()() as db, db.begin():
        source = (await db.scalars(select(GroundTruthRecordRow).filter_by(org_id=w["org"], part_id="job-3"))).one()
        source.actual_unit_cost_usd = 48
    changed = await review("undone", False)
    assert changed != retired
    body = {"fingerprint": retired, "reason": "Prior review"}
    assert (await client.post("/evidence/impact/quarantine", json=body)).status_code == 409
    assert await review("undone", False) == changed
    async with get_session_factory()() as db:
        target = (await db.scalars(select(CostDecision).filter_by(ulid=w["single"]))).one()
        assert target.result_json == saved


async def test_impact_never_resolves_another_workspaces_adjustment(records):
    client, w = records
    other = await _seed()
    try:
        async with get_session_factory()() as db, db.begin():
            foreign = OrgCalibration(org_id=other["org"], applied_by=other["user"], status="applied",
                                     factors={"cnc_3axis": {"cost": 1.35}}, basis={})
            db.add(foreign)
            await db.flush()
            key = foreign.ulid
            target = (await db.scalars(select(CostDecision).filter_by(ulid=w["single"]))).one()
            result = _result(4, 40)
            result["estimates"][0]["calibration"] = {"id": key, "cost_factor": 1.35}
            target.result_json = result
        report = await get(client, "/evidence/impact")
        assert key not in str(report) and report["legacy"]["shop_adjustments"] == []
        decision, = [r for r in report["legacy"]["decisions"] if r["id"] == w["single"]]
        route, = decision["calibrated_routes"]
        assert decision["impact"] == "unknown" and route["link"] == "unresolved"
        assert route["adjustment_id"] is None
    finally:
        await _cleanup(other)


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
        cost = values[match]["cost"]
        assert cost is not None, values[match]["note"]
        assert cost["actual"] == observed and cost["estimate"] == price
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
