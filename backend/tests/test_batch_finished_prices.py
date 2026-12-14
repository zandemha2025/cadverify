"""A batch or assembly summary cannot turn an excluded route into a finished price."""
import csv
import sys
from contextlib import nullcontext
from copy import deepcopy
from types import SimpleNamespace as Row
from unittest.mock import AsyncMock

import pytest

from src import costing
from src.jobs import batch_tasks
from src.services import assembly_analysis_service, batch_service, body_check_service


EXCLUSIONS = [
    {"finish_machining_excluded": True},
    {"spec_excluded": True},
    {"environment_excluded": True},
]
ROUTES = [
    (None, None, 75, 250),
    *((flags, None, None, None) for flags in EXCLUSIONS),
    *((None, flags, 75, None) for flags in EXCLUSIONS),
]


def _report(make=None, tool=None, *, process="cnc_3axis"):
    def estimate(route, unit, flags):
        return {
            "process": route, "material": "6061", "quantity": 10, "dfm_ready": True,
            "dfm_verdict": "pass", "unit_cost_usd": unit, "confidence": {"validated": False},
            **(flags or {}),
        }

    return {
        "status": "OK",
        "quantities": [10],
        "estimates": [estimate(process, 75, make), estimate("investment_casting", 92, tool)],
        "decision": {
            "make_now_process": process, "make_now_material": "6061",
            "tooling_process": "investment_casting", "crossover_qty": 250,
            "recommendation": {"10": {"process": process, "material": "6061", "unit_cost_usd": 75}},
        },
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("make,tool,price,crossover", ROUTES)
async def test_cost_csv_and_webhook_agree_without_changing_evidence(monkeypatch, make, tool, price, crossover):
    report = _report(make, tool)
    original = deepcopy(report)
    batch = Row(id=1, user_id=42, api_key_id=None, ulid="batch", org_id=None,
                input_mode="zip", manifest_json=None)
    item = Row(id=1, ulid="part", filename="part.stl", quantities="10", region=None, shop=None,
               material_class=None, status="processing", error_message=None)
    # Listing columns still have their original values even when the price is now excluded.
    saved = Row(id=2, ulid="decision", result_json=report, quantities=[10],
                make_now_process="cnc_3axis", crossover_qty=250)
    persist = AsyncMock(return_value=saved)
    monkeypatch.setattr("src.services.cost_decision_service.persist_cost_decision", persist)
    monkeypatch.setattr(batch_service, "read_batch_blob", lambda *_: b"fixture")
    monkeypatch.setattr(batch_service, "update_batch_counters", AsyncMock())
    monkeypatch.setattr(batch_tasks.compute_budget, "hold", lambda *_, **__: nullcontext())
    monkeypatch.setattr(batch_tasks.compute_budget, "run_within_budget",
                        AsyncMock(return_value=(Row(status="OK"), ".stl")))
    monkeypatch.setattr(costing, "report_to_dict", lambda _: report)
    monkeypatch.setattr("src.services.calibration_service.apply_org_calibration", AsyncMock(return_value=report))
    session = AsyncMock()
    event = await batch_tasks._run_cost_item(session, batch, item)
    session.execute.return_value = Row(all=lambda: [(item, saved)])
    chunks = [row async for row in batch_service.generate_results_csv(session, batch_id=1, job_type="cost")]
    [export] = csv.DictReader(chunks)
    assert event["cost_decision_id"] == saved.ulid and item.cost_decision_id == saved.id
    assert event["make_now_process"] == (None if make else "cnc_3axis")
    assert event["unit_cost_usd"] == price
    assert event["crossover_qty"] == crossover
    assert export["make_now_process"] == ("" if make else "cnc_3axis")
    assert export["unit_cost_usd"] == (str(price) if price is not None else "")
    assert export["crossover_qty"] == (str(crossover) if crossover is not None else "")
    assert export["cost_decision_url"] == "/api/v1/cost-decisions/decision"
    assert export["quantities"] == "10"
    assert persist.await_args.kwargs["result_json"] == report == original


def test_excluded_first_estimate_cannot_be_replaced_by_another_lot():
    report = _report()
    report["quantities"].insert(0, 50)
    report["estimates"].insert(0, {**report["estimates"][0], "quantity": 50,
                                   "unit_cost_usd": 7, "environment_excluded": True})
    report["decision"]["recommendation"]["50"] = {"process": "cnc_3axis", "material": "6061", "unit_cost_usd": 7}
    fields, _ = batch_service.cost_batch_fields(report)
    assert fields["unit_cost_usd"] is None
    assert fields["crossover_qty"] is None


def _engine(monkeypatch, report):
    scores = [Row(process=Row(value=e["process"]), verdict="pass", score=98.0, issues=[])
              for e in report["estimates"]]
    result = Row(process_scores=scores, overall_verdict="pass", universal_issues=[])
    monkeypatch.setitem(sys.modules, "src.api.routes", Row(
        _run_cost_engine_ctx=lambda *_: (result, None, Row(features=[])),
        _run_cost_engine=lambda *_: (result, None, []),
    ))
    monkeypatch.setattr(costing, "estimate_decision", lambda *_: None)
    monkeypatch.setattr(costing, "report_to_dict", lambda _: report)
    monkeypatch.setattr(assembly_analysis_service, "_dfm_summary", lambda *_, **__: {})
    monkeypatch.setattr(assembly_analysis_service, "classify_cots_fastener", lambda *_, **__: None)


@pytest.mark.parametrize("flags", [None, *EXCLUSIONS])
def test_body_total_and_plate_cut_require_a_usable_route(monkeypatch, flags):
    report = _report(flags, process="sheet_metal")
    # Same process, different lot without an exclusion. In memory the engine uses integer keys.
    report["quantities"].append(12)
    report["estimates"].append({"process": "sheet_metal", "material": "6061", "quantity": 12,
                                "dfm_ready": True, "unit_cost_usd": 70})
    report["decision"]["recommendation"][12] = {"process": "sheet_metal", "material": "6061", "unit_cost_usd": 70}
    _engine(monkeypatch, report)
    body = Row(design=1, index=0, name="", stock={"kind": "plate"}, closed=True, mesh={}, volume=0)
    summary = body_check_service._check_design(
        body, 2, stem="plate", quantities=[5, 6], material_class="aluminum", material_class_is_user=True,
        region="US", owned_processes=frozenset(), rates=None, weldment=True,
    )
    totals, _ = body_check_service._totals([summary], [5, 6])
    assert summary["by_quantity"]["6"]["per_file_usd"] == totals["6"] == 140
    assert summary["cut_blank"]["6"]["unit_cost_usd"] == 70
    if flags:
        assert summary["by_quantity"]["5"] is None and totals["5"] is None
        assert summary["crossover_qty"] is None and "5" not in summary["cut_blank"]
    else:
        assert summary["by_quantity"]["5"]["per_file_usd"] == totals["5"] == 150
        assert summary["cut_blank"]["5"]["unit_cost_usd"] == 75
        assert summary["crossover_qty"] == 250


@pytest.mark.parametrize("make,tool,price,crossover", ROUTES)
def test_assembly_preserves_only_usable_routes(monkeypatch, make, tool, price, crossover):
    report = _report(make, tool)
    for row in report["estimates"]:
        lines = {"material": 15, "machine": 40, "labor": 10, "amortized_fixed": 10}
        if row["process"] == "investment_casting":
            lines.update(tooling=7, finish_machining=10)
        row["line_items"] = lines
        row["operation_scope"] = {
            "output": "finished_part", "required": list(lines), "included": list(lines),
            "sources": {}, "rate_sha256": "a" * 64, "material_class": "aluminum", "grade": "6061",
        }
    original = deepcopy(report)
    _engine(monkeypatch, report)
    part = Row(id=1, name="base", tree_path="base", mesh=Row(faces=[1]),
               world=Row(volume=5000, bbox_size=[20, 30, 40]))
    summary = assembly_analysis_service.analyze_one_part(
        part, quantity=1, cost_quantity=10, material_class="aluminum", region="US",
    )["should_cost"]
    assert summary.get("make_now_process") == (None if make else "cnc_3axis")
    pick = (summary.get("recommendation") or {}).get("10")
    assert (pick or {}).get("unit_cost_usd") == price
    expected = ([] if make else [75]) + ([] if tool else [92])
    assert [row["unit_cost_usd"] for row in summary["estimates"]] == expected
    assert summary.get("crossover_qty") == crossover
    assert report == original
