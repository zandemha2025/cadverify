"""Private legacy rows are descriptive. Quarantined estimates are historical only."""
import os
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from src.db.engine import get_session_factory
from src.db.models import CostDecision
from src.services import accuracy_service, catalog_inputs, cost_decision_service, cost_pdf_service, groundtruth_service
from src.services.share_links import open_link
from tests.test_rfq_supplier_copy_pg import RESULT
from tests.test_supplier_evidence_pg import client, plant, success  # noqa: F401

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.environ.get("DATABASE_URL", "").startswith("postgresql"), reason="Requires migrated PostgreSQL")]


async def test_legacy_public_eligibility_matches_filtered_cost_pool(plant):  # noqa: F811
    w = plant
    async with get_session_factory()() as session:
        labels = ["job", "quote", "invoice", "hours", "foreign", "fixture"]
        for name, values in zip(labels, (
                {}, {"source_type": "quote"}, {"source_type": "invoice"},
                {"actual_unit_cost_usd": None, "actual_machine_hours": 2.5}, {"currency": "EUR"},
                {"source_type": "synthetic"})):
            raw = {"part_id": name + ".stl", "source": name, "quantity": 20, "process": "cnc_3axis",
                   "material_class": "steel", "actual_unit_cost_usd": 17, **values}
            row = await groundtruth_service.ingest_record(session, w["org"], w["buyer"], raw)
            if name in {"quote", "invoice"}:
                row.stand_in = False  # Historical storage did not distinguish a supplier import from a job.
            await session.flush()
        records = [groundtruth_service.row_to_public(r) for r in await groundtruth_service.list_records(session, w["org"])]
        selected = {r["part_id"] for r in records if r["calibration_eligible"]}
        assert selected == {r.part_id for r in await groundtruth_service.load_org_ground_truth(session, w["org"])}
        assert selected == {"job.stl"}
        assert all(r["calibration_exclusion"] for r in records if not r["calibration_eligible"])
        for r in records:
            if r["source_type"] in {"quote", "invoice"}:
                assert r["source"] == r["source_type"]


async def test_an_offer_is_not_a_paid_invoice_or_a_holdout():
    from tests.test_actuals_bought import RECORD, _actual

    rows = [accuracy_service.compare(_actual(kind, 17), RECORD) for kind in ("quote", "invoice")]
    both = accuracy_service.summarize(rows)
    assert both["bought"]["actuals"] == both["quoted"]["actuals"] == 1
    assert rows[0]["source_type"] == "quote" and rows[1]["source_type"] == "invoice"
    assert both["actuals"] == 0 and both["supplier_validation"] is False
    assert accuracy_service.proposal(rows)["processes"] == []


async def test_quarantine_blocks_warm_catalog_saved_link_new_share_signoff_and_export(plant):  # noqa: F811
    w = plant
    query = select(CostDecision).filter_by(org_id=w["org"], ulid=w["rechecked"])
    async with get_session_factory()() as db:
        item = await db.scalar(query)
        key = item.id, item.ulid
        mesh = item.mesh_hash
        prior = await db.scalar(select(CostDecision.ulid).filter_by(org_id=w["org"], mesh_hash=mesh)
                                .where(CostDecision.id != item.id))
        item.stale_at = datetime.now(timezone.utc)
        item.stale_reason = "rate_change"
        item.result_json = {**RESULT, "estimates": [{**RESULT["estimates"][0], "calibration": {"factor": 1.48}}]}
        open_link(item, w["buyer"], 5, "labpreview")
        await db.commit()
        assert (await catalog_inputs.current_flags(db, [key]))[key]
    async with client(w, "buyer") as admin:
        report = success(await admin.get("/impact"))
        assert "unverified_decision_lineage" in report["promotion_blockers"]
        confirm = {"fingerprint": report["legacy"]["fingerprint"], "reason": "Synthetic missing source"}
        assert success(await admin.post("/impact/quarantine", json=confirm))["stale"] == [w["rechecked"]]
    async with get_session_factory()() as db:
        saved = await db.scalar(query)
        assert saved.result_json["estimates"][0]["calibration"]["factor"] == 1.48
        assert not (await catalog_inputs.current_flags(db, [key])).get(key)
        latest = await accuracy_service.latest_records(db, w["org"], [mesh])
        assert latest[mesh]["id"] == prior != key[1]
        assert not saved.is_public
        with pytest.raises(HTTPException) as old:
            await cost_decision_service.get_shared("labpreview", db)
        assert old.value.status_code in (404, 410)
        with pytest.raises(HTTPException) as new:
            await cost_decision_service.create_share(key[1], w["buyer"], db)
        assert new.value.status_code == 409
        with pytest.raises(HTTPException) as approval:
            await cost_decision_service.approve_owned(db, key[1], w["buyer"])
        assert approval.value.status_code == 409
        with pytest.raises(HTTPException) as export:
            await cost_pdf_service.get_or_generate_cost_pdf(key[1], w["buyer"], db)
        assert export.value.status_code == 409
