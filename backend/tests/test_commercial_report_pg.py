"""Private comparisons keep their units, source scope and missing predictions."""
from datetime import timedelta
from decimal import Decimal
import os

import pytest

from src.services.supplier_receipts import Receipt
from src.services.supplier_reports import _metrics, summarize
from src.services.usage_access import now
from tests.test_supplier_evidence_pg import client, plant, receipt, success  # noqa: F401

pg = pytest.mark.skipif(not os.environ.get("DATABASE_URL", "").startswith("postgresql"),
                        reason="Needs disposable migrated PostgreSQL")


def test_cycle_time_is_per_piece_and_never_an_unattended_time_or_a_yield_prediction():
    w = dict(usage_id="A", decision_id="D", snapshot_hash="2" * 64, cad="3" * 64)
    r = Receipt.model_validate(receipt(w, kind="actual", quantity_accepted=249, measurements={
        "run_minutes_good_unit": "4", "setup_minutes_batch": "55", "unattended_minutes": "0",
        "labor_minutes": "720", "inspection_minutes": "48", "secondary_minutes": "90",
        "scrap_units": "1", "yield_fraction": "0.996"}))
    cycle = {"name": "cycle_time", "value": 0.05, "unit": "hr"}
    route = {"drivers": [cycle, {"name": "setup_cost", "source": "setup 1.5 hr"},
                         {"name": "labor_cost", "source": "post-process 0.1 hr"},
                         {"name": "inspection_cost", "source": "inspection = 0.02 hr × $10/hr"}]}
    predicted = {name: p for name, p, _, _ in _metrics(r, route)}
    assert predicted["run_minutes_good_unit"] == 3
    assert predicted["setup_minutes_batch"] == 90
    assert predicted["labor_minutes"] == 1500
    assert predicted["inspection_minutes"] == 300
    for absent in ("unattended_minutes", "yield_fraction", "secondary_minutes", "scrap_units"):
        assert predicted[absent] is None
    for changed in ({"unit": "min"}, {"value": -1}, {"value": True}, {"value": "unknown"}):
        rows = list(_metrics(r, {"drivers": [{**cycle, **changed}]}))
        assert next(p for name, p, _, _ in rows if name == "run_minutes_good_unit") is None


def test_measured_zero_and_missing_interval_remain_distinct_from_zero_error():
    pairs = [(Decimal(4), Decimal(8), Decimal(2), Decimal(6)), (Decimal(2), Decimal(2), None, None),
             (Decimal(7), Decimal(0), None, None)]
    assert summarize(pairs) == dict(count=3, relative_count=2, signed_bias=-0.25, median_signed=-0.25,
                                    median_absolute=0.25, p90_absolute=0.5, interval_count=1, interval_coverage=0)


@pytest.mark.asyncio
@pg
async def test_partial_retry_job_scope_reconciliation_and_comparison_trace(plant):  # noqa: F811
    w = plant
    yesterday = (now() - timedelta(days=1)).date().isoformat()
    job = receipt(w, reference="Job-1", kind="actual", quantity_accepted=249, quantity_invoiced=250,
                  quantity_ordered=250, quantity_quoted=250, quantity_received=250, quoted_at=yesterday,
                  charges=dict(tooling="225", setup="75", freight="18", tax="9", minimum="0", inspection="2"),
                  measurements={"unattended_minutes": "0", "scrap_units": "1", "yield_fraction": "0.996"})
    invalid = [receipt(w, reference="fake", measurements={"scrap_units": "1"}),
               receipt(w, reference="bad-q", quantity_quoted=125),
               {**job, "reference": "bad-job", "quantity_invoiced": 125},
               {**job, "reference": "bad-yield", "measurements": {"yield_fraction": "1.3"}},
               {**job, "reference": "bad-scrap", "measurements": {"scrap_units": "2.42"}}]
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer:
        async def ingest(rows):
            preview = success(await buyer.post("/imports/preview", json={"rows": rows}))
            posted = success(await buyer.post(f"/imports/{preview['id']}/commit"))
            return preview, posted
        dry, first = await ingest([job, *invalid])
        assert [item["status"] for item in dry["rows"]] == ["ready", *(["rejected"] * len(invalid))]
        saved = first["rows"][0]["evidence_id"]
        repeated, recovered = await ingest([job, receipt(w, reference="fake")])
        assert [item["status"] for item in repeated["rows"]] == ["duplicate", "ready"]
        assert recovered["counts"]["imported"] == 1
        assert len(success(await buyer.get("/register"))["records"]) == 2
        review_url = f"/register/{saved}/review"
        success(await reviewer.post(review_url, json={"decision": "accepted", "reason": "Synthetic test"}))
        report = success(await reviewer.get("/report"))
        lot, = report["lots"]
        assert not report["validated"] and not lot["fully_reconciled"] and lot["difference"]
        assert lot["quantities"]["accepted"] == 249 and lot["tooling_once"] == "225"
        assert lot["timing"] == "source_before_estimate"
        metrics = {row["metric"]: row for row in lot["observations"]}
        assert Decimal(metrics["actual"]["observed"]) == Decimal("180") * 250 / 249
        assert Decimal(metrics["actual"]["estimated"]) == Decimal("193.18")
        assert Decimal(metrics["delivered_unit_usd"]["observed"]) == Decimal("45329") / 249
        assert metrics["unattended_minutes"]["observed"] == "0"
        assert metrics["unattended_minutes"]["estimated"] is None
        assert report["missing_predictions"]["unattended_minutes"] == 1
        assert {b["group"] for b in report["breakdown"]} >= {"period", "shop", "family", "timing", "split"}
        success(await reviewer.post(review_url, json={"decision": "withdrawn", "reason": "Permission removed"}))
        assert success(await reviewer.get("/report"))["lots"] == []


@pytest.mark.asyncio
@pg
@pytest.mark.parametrize("plant", ["weldment"], indirect=True)
async def test_fabrication_breakdown_reconciles_each_operation_and_labels_the_worksheet(plant):  # noqa: F811
    w = plant
    line = receipt(w, kind="actual", process="weldment_fab", material_class="steel", material="A36",
                   quantity=10, quantity_accepted=10, amount="21",
                   weldment={**w["fab"], **w["costs"], "material": "11"})
    async with client(w, "buyer") as buyer, client(w, "purchasing") as reviewer:
        preview = success(await buyer.post("/imports/preview", json={"rows": [line]}))
        staged = success(await buyer.post(f"/imports/{preview['id']}/commit"))
        key = staged["rows"][0]["evidence_id"]
        success(await reviewer.post(f"/register/{key}/review", json={"decision": "accepted", "reason": "Synthetic"}))
        report = success(await reviewer.get("/report"))
        sample, = report["lots"]
        assert sample["basis"] == "buyer_declared_usd_per_assembly"
        actuals = {r["metric"]: r for r in sample["observations"]}
        assert {k: str(v) for k, v in w["costs"].items()} == {
            k: actuals[f"assembly_{k}_usd"]["estimated"] for k in w["costs"]}
        assert actuals["assembly_material_usd"]["observed"] == "11"
        assert report["metrics"]["assembly_material_usd"]["signed_bias"] == pytest.approx(-1 / 11)
        assert not report["validated"]
