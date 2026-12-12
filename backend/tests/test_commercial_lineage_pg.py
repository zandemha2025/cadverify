"""Purchasing permissions are scoped to the exact review, not just the person."""
from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select
from src.db.engine import get_session_factory
from src.db.models import AuditLog
from src.db.supplier_evidence import EvidenceFit
from src.services.usage_access import now
from src.services.usage_service import grant_action

from tests.test_supplier_evidence_pg import (  # noqa: F401
    client,
    command,
    ctx,
    plant,
    receipt,
    success,
)
from tests.test_supplier_integrity_pg import accept, pg, stage

pytestmark = [pytest.mark.asyncio, pg]


async def test_missing_actual_fields_and_excluded_lines_are_independently_counted(plant):  # noqa: F811
    w = plant
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer, client(w, "buyer2") as outsider:
        first = await accept(buyer, reviewer, receipt(
            w, kind="actual", quantity_accepted=250, measurements={"unattended_minutes": "0"},
        ))
        pending = await stage(buyer, receipt(
            w, kind="actual", reference="later", quantity_accepted=250, purposes=["training"], amount="812.34",
        ))
        await accept(buyer, reviewer, receipt(w, reference="quotation"))
        report = success(await buyer.get("/report"))
        assert report["actual_count"] == 1 and len(report["lots"]) == 2
        assert report["missing_predictions"]["unattended_minutes"] == 1
        missing = report["missing_observations"]
        assert "unattended_minutes" not in missing
        assert missing["scrap_units"] == missing["delivered_unit_usd"] == 1
        lot, = [lot for lot in report["lots"] if lot["id"] == first]
        assert set(lot["missing_observations"]) == set(missing)
        assert lot["decision_id"] == w["decision_id"] and lot["snapshot_hash"] == w["snapshot_hash"]
        assert lot["source_doc_sha256"] == "b" * 64
        omitted, = report["exclusion_rows"]
        assert omitted["id"] == pending and set(omitted["reasons"]) == set(report["exclusions"])
        assert "permission_missing" in omitted["reasons"] and len(omitted["reasons"]) == 2
        assert "812.34" not in str(report)
        hidden = success(await outsider.get("/report"))
        assert hidden["exclusion_rows"] == hidden["lots"] == [] and hidden["actual_count"] == 0
        success(await reviewer.post(f"/register/{first}/review", json={
            "decision": "withdrawn", "reason": "Synthetic withdrawal",
        }))
        retired = success(await buyer.get("/report"))
        assert retired["actual_count"] == 0 and retired["missing_observations"] == {}
        assert {"id": first, "reasons": ["withdrawn"]} in retired["exclusion_rows"]


async def delegate(w, action="purchasing", previous=None):
    async with get_session_factory()() as db, db.begin():
        buyer = ctx(w, "buyer")
        if previous:
            await grant_action(db, buyer, w["usage_id"], command(), revoke_id=previous)
        current = await grant_action(db, buyer, w["usage_id"], command(
            action=action, user_id=w["buyer2"], expires_at=(now() + timedelta(days=5)).isoformat(),
        ))
        return current["id"]


async def proposal(w, buyer, reviewer):
    saved = await accept(buyer, reviewer, receipt(
        w, purposes=["training", "comparison"], kind="actual", quantity_accepted=250,
    ))
    fit = success(await buyer.post("/fits", json={"evidence_ids": [saved], "reason": "Local study"}))
    return f"/fits/{fit['id']}", {"fingerprint": fit["fingerprint"], "reason": "Verify", "decision": "approve"}


@pytest.mark.parametrize("change", ["reassigned", "missing_reviewer", "missing_receipt", "reopened"])
async def test_approval_needs_original_authority_and_receipt(plant, change):  # noqa: F811
    w = plant
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer, client(w, "buyer2") as delegate_user:
        url, approve = await proposal(w, buyer, reviewer)
        assert (await delegate_user.get(url)).status_code == 404
        await delegate(w, action="read")
        grant = await delegate(w)
        approved = success(await delegate_user.post(url + "/review", json=approve))
        assert approved["status"] == "approved" and approved["factor"] and approved["inputs"]
        if change == "reassigned":
            assert await delegate(w, previous=grant) != grant
        else:
            async with get_session_factory()() as db, db.begin():
                row = await db.get(EvidenceFit, approved["id"])
                if change == "missing_reviewer":
                    row.reviewed_by = None
                elif change == "missing_receipt":
                    event = (await db.scalars(select(AuditLog).filter_by(
                        org_id=w["org"], resource_id=row.id, action="evidence.approve",
                    ))).one()
                    event.detail_json = {"fingerprint": approved["fingerprint"]}
                else:
                    row.status = "pending"
                    row.reviewed_by = row.reviewed_at = None
        assert len(success(await buyer.get("/report"))["lots"]) == 1
        held = success(await buyer.get(url))
        assert held["status"] == "quarantined"
        assert not held["factor"] and held["inputs"] == [] and held["hold_reason"]
        assert (await delegate_user.post(url + "/review", json=approve)).status_code == 409
        scoped, = success(await buyer.get("/fits"))["fits"]
        assert scoped["status"] == "quarantined" and not scoped["factor"]
        assert not success(await buyer.get("/impact"))["fits"][0]["inputs"]


async def test_rollback_replay_is_terminal_and_history_never_restores_values(plant):  # noqa: F811
    w = plant
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer:
        url, approve = await proposal(w, buyer, reviewer)
        approved = success(await reviewer.post(url + "/review", json=approve))
        rollback = {**approve, "decision": "rollback", "reason": "Simulated retirement"}
        for _ in range(2):
            retired = success(await reviewer.post(url + "/review", json=rollback))
            assert retired["status"] == "rolled_back" and not retired["factor"] and not retired["inputs"]
        async with get_session_factory()() as db:
            events = list(await db.scalars(select(AuditLog.action).filter_by(
                org_id=w["org"], resource_type="fit", resource_id=retired["id"],
            ).order_by(AuditLog.id)))
        assert events == ["evidence.approve", "evidence.rollback"]
        assert retired == success(await buyer.get(url))
        assert [event["decision"] for event in retired["history"]] == ["approve", "rollback"]
        assert retired["history"][:1] == approved["history"]
        assert all(set(event) == {"decision", "actor", "at"} for event in retired["history"])
        assert (await reviewer.post(url + "/review", json=approve)).status_code == 409


@pytest.fixture
def partial_prediction(monkeypatch):
    from tests import test_supplier_evidence_pg as seed

    route = {**seed.RESULT["estimates"][0],
             "measurements": {"inspection_minutes": "NaN", "yield_fraction": "1.4", "labor_minutes": "-8",
                              "secondary_minutes": "unavailable", "unattended_minutes": "0"},
             "confidence": {"method": "assumption-band", "validated": False, "low_usd": 500, "high_usd": 120}}
    monkeypatch.setattr(seed, "RESULT", {**seed.RESULT, "estimates": [route]})


async def test_unusable_prediction_and_reversed_interval_do_not_grade_a_job(partial_prediction, plant):  # noqa: F811
    w = plant
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer:
        measures = {"inspection_minutes": "40", "yield_fraction": "1", "labor_minutes": "6",
                    "secondary_minutes": "100", "unattended_minutes": "0"}
        await accept(buyer, reviewer, receipt(w, kind="actual", quantity_accepted=250, measurements=measures))
        report = success(await buyer.get("/report"))
        assert set(report["missing_predictions"]) == measures.keys() - {"unattended_minutes"}
        assert report["metrics"]["actual"]["count"] == 1
        assert report["metrics"]["actual"]["interval_count"] == 0
        assert report["metrics"]["unattended_minutes"]["count"] == 1
        assert report["metrics"]["unattended_minutes"]["relative_count"] == 0
