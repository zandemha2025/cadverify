"""A blank or excluded route is not the price of a finished part."""
from __future__ import annotations

import json
import os
from copy import deepcopy
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import pytest

from src.services import catalog_inputs as inputs
from src.services import catalog_run_service as board
from src.services import catalog_service as catalog
from src.services import machine_load_service as load


EXCLUSIONS = [
    pytest.param({"finish_machining_excluded": {"once_usd": 80}}, id="unfinished"),
    pytest.param({"spec_excluded": True}, id="spec"),
    pytest.param({"environment_excluded": True}, id="environment"),
    pytest.param({"route_complete": False}, id="incomplete"),
    pytest.param({"operation_scope": {"required": ["machine", "inspection"]},
                  "line_items": {"machine": 7}, "route_complete": True}, id="missing-inspection"),
]


def _report():
    make = {"process": "forging", "material": "Steel", "unit_cost_usd": 12.0}
    buy = {"process": "cnc_3axis", "material": "Steel", "unit_cost_usd": 18.0}
    redesign = {"process": "sheet_metal", "material": "Steel", "unit_cost_usd": 9.0}
    larger = {**make, "unit_cost_usd": 7.0}
    return {
        "quantities": [10, 100],
        "estimates": [
            {**make, "quantity": 10}, {**buy, "quantity": 10}, {**redesign, "quantity": 10},
            {**larger, "quantity": 100},
        ],
        "decision": {
            "make_now_process": "forging", "make_now_material": "Steel", "crossover_qty": 30,
            "recommendation": {"10": {**make, "in_house": True}, "100": larger},
            "if_redesigned": {"10": redesign},
            "options": {"10": {"in_house": make, "outside": buy, "pick": "in_house"}},
        },
        "verification": {
            "verdict": "makeable_in_house", "inventory_declared": True,
            "resource": {"process": "forging", "machine": "Press"},
        },
    }


def _cost(report):
    return catalog.SourceRef("D", "part.step", "step", datetime(2026, 1, 1, tzinfo=timezone.utc), report)


def _row(report, quantity=10, *, current=22.0):
    return board.derive_part_row(
        item={"ulid": "part", "status": "completed"}, analysis=None,
        decision={"ulid": "D", "result_json": report}, machines=[],
        meta={"quantity": quantity, "current_price_usd": current}, default_quantity=10,
    )


@pytest.mark.parametrize("excluded", EXCLUSIONS)
def test_excluded_opening_lot_is_never_replaced_by_the_cheaper_larger_lot(excluded):
    report = _report()
    report["estimates"][0].update(excluded)
    original = deepcopy(report)
    slim = inputs.slim_cost(report)
    assert slim["decision"]["recommendation"]["10"] is None
    assert slim["estimates"][0]["unit_cost_usd"] is None
    for result in (report, slim):
        row = catalog.derive_row(part_key="part", analysis=None, cost=_cost(result))
        assert row["recommended_route"] is None and row["unit_cost"] is None
        assert catalog.make_now_estimate(result) is None
        assert catalog.derive_savings(result) is None
        assert catalog.annualization_at_quantity(result, 10)["annualized_cost_usd"] is None
        assert catalog.route_at_quantity(result, 10) is None
        assert catalog.make_now_estimate(result, at_opening_qty=True, declared=100)["unit_cost_usd"] == 7
        assert catalog.annualization_at_quantity(result, 100)["annualized_cost_usd"] == 700
    drill = inputs.route_slice(slim)
    assert catalog.route_at_quantity(drill, 10) is None
    assert catalog.route_at_quantity(drill, None) is None
    assert catalog.route_at_quantity(drill, 100)["usd"] == 7
    flag = next((k for k in ("spec_excluded", "environment_excluded") if k in excluded), "route_complete")
    assert slim["estimates"][0][flag] is (flag != "route_complete")
    assert report == original


@pytest.mark.parametrize("excluded", EXCLUSIONS)
def test_board_keeps_fit_and_current_price_but_no_estimate_or_saving(excluded):
    report = _report()
    report["estimates"][0].update(excluded)
    row = _row(report)
    assert row["route"]["machine"] == "Press" and row["current_price"]["usd_each"] == 22
    assert row["unit_cost_usd"] is None and row["total_cost_usd"] is None
    assert row["make"] is None and row["saving"] is None and row["could_make"] is None
    assert "make_or_buy_basis" not in row and row["cheaper_outside"] is None
    assert _row(report, 100)["unit_cost_usd"] == 7


def test_a_blocked_redesign_cannot_supply_portfolio_savings():
    report = _report()
    report["estimates"][2]["finish_machining_excluded"] = {"once_usd": 80}
    for result in (report, inputs.slim_cost(report)):
        assert catalog.derive_savings(result) is None
        assert catalog.savings_at_quantity(result, 10) is None
        annual = catalog.annualization_at_quantity(result, 10)
        assert annual["annualized_cost_usd"] == 120 and annual["annualized_savings_usd"] is None


def test_a_machine_fit_does_not_restore_an_explicitly_excluded_pick():
    report = _report()
    report["decision"]["recommendation"]["10"]["spec_excluded"] = True
    report["estimates"][0]["drivers"] = [{"name": "cycle_time", "value": 0.5}]
    row = _row(report)
    assert row["route"]["machine"] == "Press"
    assert row["unit_cost_usd"] is None and row["total_cost_usd"] is None
    assert row["saving"] is None and row["price_withheld"]
    assert _row(report, 100)["unit_cost_usd"] == 7
    assert load.part_load(report, None, None, yearly=10)["hours"] is None
    slim = inputs.slim_cost(report)
    assert slim["estimates"][0]["spec_excluded"] and slim["estimates"][0]["unit_cost_usd"] is None
    assert "spec_excluded" not in report["estimates"][0]


def test_an_excluded_buy_option_cannot_win_or_influence_make_or_buy():
    report = _report()
    report["estimates"][1]["spec_excluded"] = True
    option = report["decision"]["options"]["10"]
    option.update(pick="outside", basis="outside_cheaper")
    option["outside"]["unit_cost_usd"] = 5
    row = _row(report, current=None)
    assert row["buy"] is None and row["could_make"] is None
    assert row["unit_cost_usd"] == 12 and row["bucket"] == "in_house"


def test_a_lot_without_an_estimate_cannot_borrow_a_different_lot():
    report = _report()
    report["estimates"] = report["estimates"][3:]
    report["decision"] = {"make_now_process": "forging"}
    assert catalog.make_now_estimate(report, at_opening_qty=True) is None
    assert _row(report)["total_cost_usd"] is None


@pytest.mark.asyncio
async def test_portfolio_withholds_stale_crossover_and_does_not_claim_the_blank_is_cheapest(monkeypatch):
    report = _report()
    report["estimates"][0]["spec_excluded"] = True
    monkeypatch.setattr(catalog, "_fold_org_parts", AsyncMock(return_value=([("part", None, _cost(report))], False)))
    monkeypatch.setattr(catalog.pcsvc, "list_contexts", AsyncMock(return_value=[]))
    portfolio = await catalog.build_portfolio(None, "org")
    row = portfolio["rows"][0]
    assert row["crossover_qty"] is None and row["savings"] is None
    assert row["make_now_process"] is None and "cheapest" not in row["reason"]


def test_complete_prices_and_nonfinancial_drawing_holds_remain_distinct():
    result = _report()
    assert _row(result)["saving"] == {"each": 10.0, "total": 100.0, "vs": "parts_list"}
    assert catalog.derive_savings(result)["save_unit_usd"] == 3
    assert catalog.route_at_quantity(inputs.route_slice(inputs.slim_cost(result)), 10)["usd"] == 12
    result["estimates"][0].update(dfm_ready=False, dfm_blockers=["Change wall"])
    row = catalog.derive_row(part_key="part", analysis=None, cost=_cost(result))
    assert row["unit_cost"]["withheld_reason"] == "Change wall" and row["unit_cost"]["usd"] is None


def test_machine_load_keeps_the_recorded_machine_without_a_blank_price_or_hours():
    report = _report()
    report["estimates"][0].update(
        finish_machining_excluded={"once_usd": 80}, drivers=[{"name": "cycle_time", "value": 0.5}],
    )
    check = load.part_load(report, None, None, yearly=10, buy_price={"usd_each": 2})
    assert check["basis"] == "checked" and check["machine"] == "Press" and check["hours"] is None
    assert "make_each" not in check
    signed = load.part_load(report, "inhouse", {"process": "forging", "quantity": 10})
    assert signed["basis"] == "decided" and signed["machine"] == "Press" and signed["hours"] is None
    del report["estimates"][0]["finish_machining_excluded"]
    assert load.part_load(report, None, None, yearly=10)["hours"] == 5
    assert load.part_load(report, None, None, yearly=10, buy_price={"usd_each": 2})["basis"] == "bought"


@pytest.mark.skipif(not os.environ.get("DATABASE_URL", "").startswith("postgresql"), reason="requires test Postgres")
@pytest.mark.asyncio
async def test_sql_board_retains_exclusions_without_fetching_full_estimates():
    from sqlalchemy import text

    import src.db.engine as engine

    reports = [_report()]
    for case in EXCLUSIONS:
        report = _report()
        report["estimates"][0].update(case.values[0], dfm_blocker_details=["x" * 4096])
        reports.append(report)
    statement = text(
        f"SELECT {board._BOARD_DECISION_SQL} FROM jsonb_array_elements(CAST(:reports AS jsonb)) "
        "WITH ORDINALITY AS cost_decisions(result_json, n) ORDER BY n"
    )
    async with engine.get_session_factory()() as session:
        projected = (await session.execute(statement, {"reports": json.dumps(reports)})).scalars().all()
    assert len(projected) == len(reports)
    for full, slim in zip(reports, projected):
        assert "dfm_blocker_details" not in slim["estimates"][0]
        assert _row(slim) == _row(full)
        assert _row(slim, 100) == _row(full, 100)
