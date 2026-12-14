"""Keep synthetic planning packets bound to the calculation, scope and review set the reader saw."""

from datetime import timedelta

import pytest
from sqlalchemy import update
from src.db.engine import get_session_factory
from src.db.planning import ScenarioRevision
from src.planning import service

from tests import test_quality_cases_pg as q

plant, lots, pytestmark = q.plant, q.lots, q.pytestmark
scenarios = q.planning.SCENARIOS


async def _linked(lots):
    api, usage, owner, path, _ = lots
    response = await owner.patch(
        path, json=q.u.cmd(requirements={"process": "inspection_fixture", "quantity": 180})
    )
    assert response.status_code == 200, response.text[:240]
    request = q.planning.new(usage_id=usage["id"], usage_version=2)
    data = request["inputs"]["tooling"]
    data["facility"]["site"] = usage["site"]
    for row in data["uses"]:
        row["mesh"] = usage["mesh_hash"]
    saved = await q.u.post(api["owner"], scenarios, request)
    assert saved["report"]["sector"]["reference_matches"]
    return scenarios + "/" + saved["id"], saved


def _review(item, decision="reviewed"):
    return {
        "expected_version": item["version"],
        "input_sha256": item["input_sha256"],
        "role": "quality",
        "decision": decision,
        "reason": "Scope and date checked",
        "valid_days": 3,
    }


async def test_unchanged_quality_hold_cannot_record_a_review(lots):
    api, usage, *_ = lots
    await q.u.post(api["owner"], q.BASE, q.start(usage))
    plan = await q.u.post(api["owner"], scenarios, q.planning.new(usage_id=usage["id"], usage_version=1))
    assert plan["stale"]
    path = scenarios + "/" + plan["id"]
    assert (await api["quality"].post(path + "/reviews", json=_review(plan))).status_code == 409
    assert (await api["owner"].get(path)).json()["reviews"] == []
    assert "quality_cases" in plan["held_sources"]


async def test_retry_with_changed_expiry_conflicts(lots):
    api, *_ = lots
    path, saved = await _linked(lots)
    body = _review(saved)
    for _ in range(2):
        assert (await api["quality"].post(path + "/reviews", json=body)).status_code == 200
    assert (await api["quality"].post(path + "/reviews", json={**body, "valid_days": 30})).status_code == 409


async def test_packet_rechecks_expiry_and_current_review_set(lots, monkeypatch):
    api, *_ = lots
    path, saved = await _linked(lots)
    packet = path + "/packet?version=1"
    assert (await api["owner"].get(packet)).status_code == 200
    reviewed = await q.u.post(api["quality"], path + "/reviews", _review(saved), 200)
    assert (await api["owner"].get(packet + "&review_sha256=" + "f" * 64)).status_code == 409
    assert saved["review_sha256"] != reviewed["review_sha256"]
    assert (await api["owner"].get(packet + "&review_sha256=" + saved["review_sha256"])).status_code == 409
    exact = packet + "&review_sha256=" + reviewed["review_sha256"]
    evidence = (await api["owner"].get(exact)).json()
    assert evidence["review_sha256"] == reviewed["review_sha256"] and evidence["review_state"] == "pending"
    assert evidence["synthetic"] and not evidence["release_authorized"]
    instant = service.now()
    monkeypatch.setattr(service, "now", lambda: instant + timedelta(days=4))
    stale = (await api["owner"].get(path)).json()
    assert stale["review_state"] == "lapsed" and not stale["reviews"][0]["current"]
    assert (await api["owner"].get(exact)).status_code == 409
    assert (await api["owner"].get(packet)).status_code == 409


async def test_rejected_review_blocks_packet_until_a_clean_revision(lots):
    api, *_ = lots
    path, saved = await _linked(lots)
    await q.u.post(api["quality"], path + "/reviews", _review(saved, "rejected"), 200)
    assert (await api["owner"].get(path + "/packet")).status_code == 409
    new = await q.u.post(
        api["owner"], path + "/revisions", {"expected_version": 1, "inputs": saved["inputs"]}
    )
    assert not new["reviews"] and new["review_state"] == "pending"
    assert (await api["owner"].get(path + "/packet")).status_code == 200


@pytest.mark.parametrize("field", ["inputs", "report", "basis"])
async def test_quarantine_changed_snapshot_without_poisoning_the_list(lots, field):
    api, usage, *_ = lots
    path, saved = await _linked(lots)
    other = await q.u.post(api["owner"], scenarios, q.planning.new())
    async with get_session_factory()() as db:
        row = await db.get(ScenarioRevision, (usage["org_id"], saved["id"], 1))
        record = {**getattr(row, field), "summary": "unverified alteration"}
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=usage["org_id"], scenario_id=saved["id"], version=1)
            .values(**{field: record})
        )
        await db.commit()
    owner = api["owner"]
    assert (await owner.get(path + "/packet")).status_code == 409
    assert (await owner.get(path)).status_code == 409
    assert (await api["quality"].post(path + "/reviews", json=_review(saved))).status_code == 409
    assert (
        await owner.post(path + "/revisions", json={"expected_version": 1, "inputs": saved["inputs"]})
    ).status_code == 409
    assert (await owner.post(path + "/replay")).status_code == 409
    result = await owner.get(scenarios)
    items = {item["id"]: item for item in result.json()["scenarios"]}
    assert not items[saved["id"]]["integrity"] and items[saved["id"]]["stale"]
    assert items[other["id"]]["integrity"] and "unverified alteration" not in result.text


async def test_other_roles_cannot_sign_after_a_rejection(lots, plant):
    api, _, owner, usage_path, _ = lots
    users = plant[1]
    for action in ("read", "engineering"):
        await q.u.grant(owner, usage_path, users["engineering"], action)
    path, saved = await _linked(lots)
    await q.u.post(api["quality"], path + "/reviews", _review(saved, "rejected"), 200)
    engineer = api["engineering"]
    response = await engineer.post(path + "/reviews", json={**_review(saved), "role": "engineering"})
    assert response.status_code == 409
    assert not (await engineer.get(path)).json()["can_review"]


async def test_replacing_a_certificate_does_not_reactivate_previous_plan_reviews(lots):
    api, _, owner, usage_path, _ = lots
    path, saved = await _linked(lots)
    await q.u.post(api["quality"], path + "/reviews", _review(saved), 200)
    current = (await owner.get(usage_path)).json()
    item = await q.u.post(api["owner"], q.BASE, q.start(current))
    record = q.BASE + "/" + item["id"] + "/events"
    blocked = (await api["owner"].get(path)).json()
    assert blocked["held_sources"] == ["quality_cases"] and blocked["review_state"] == "stale"
    await q.u.post(api["owner"], record, q.certificate(1))
    await q.u.post(api["quality"], record, q.command(2, "accept"))
    earlier = (await api["owner"].get(path)).json()
    assert earlier["stale"] and not earlier["reviews"][0]["current"]
    revision = await q.u.post(
        api["owner"], path + "/revisions", {"expected_version": 1, "inputs": saved["inputs"]}
    )
    assert not revision["stale"] and revision["reviews"] == []
    await q.u.post(api["quality"], path + "/reviews", _review(revision), 200)
    assert (await api["owner"].get(path + "/packet?version=2")).status_code == 200
    await q.u.post(api["owner"], record, q.command(3, "replacement"))
    assert (await api["owner"].get(path + "/packet?version=2")).status_code == 409


async def test_legacy_fee_claim_with_extra_costs_requires_new_version(lots):
    api, usage, *_ = lots
    owner = api["owner"]
    data = q.planning.new()
    data["inputs"]["tooling"]["options"][0]["charges"] = {"freight": 1000}
    saved = await q.u.post(owner, scenarios, data)
    path = scenarios + "/" + saved["id"]
    async with get_session_factory()() as db:
        row = await db.get(ScenarioRevision, (usage["org_id"], saved["id"], 1))
        report = row.report
        for option in report["sector"]["options"]:
            option.pop("fee_ceiling_cents", None)
        report["sector"]["affordable_fee_cents"] = 7920
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=usage["org_id"], scenario_id=saved["id"], version=1)
            .values(report=report, result_sha256=service.digest(report))
        )
        await db.commit()
    previous = (await owner.get(path)).json()
    assert previous["integrity"] and previous["stale"] and previous["reprice"]
    assert (await owner.get(path + "/packet")).status_code == 409
    refreshed = await q.u.post(owner, path + "/revisions", {"expected_version": 1, "inputs": data["inputs"]})
    assert not refreshed["stale"] and refreshed["report"]["sector"]["options"][0]["fee_ceiling_cents"] == 6920


async def test_legacy_calendar_result_can_be_inspected_but_must_be_rerun(lots):
    api, usage, *_ = lots
    owner = api["owner"]
    data = q.planning.new()
    data["inputs"]["portfolio"]["calendars"]["workstation"][0][0] = 15
    saved = await q.u.post(owner, scenarios, data)
    path = scenarios + "/" + saved["id"]
    report = saved["report"]
    portfolio = report["portfolio"]
    portfolio.pop("reservation_conflicts")
    portfolio.update(conflicts=0, first_conflict=None, conflict_keys=[])
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=usage["org_id"], scenario_id=saved["id"], version=1)
            .values(report=report, result_sha256=service.digest(report))
        )
        await db.commit()
    old = (await owner.get(path)).json()
    assert old["integrity"] and old["stale"] and old["recheck_portfolio"]
    assert (await owner.get(path + "/packet")).status_code == 409
    refreshed = await q.u.post(owner, path + "/revisions", {"expected_version": 1, "inputs": data["inputs"]})
    assert not refreshed["stale"] and refreshed["report"]["portfolio"]["conflicts"] == 1


async def test_legacy_expired_recovery_needs_a_new_run_before_packet(lots):
    from src.planning.examples import preview_body

    api, usage, *_ = lots
    owner = api["owner"]
    data = preview_body("portfolio-exception")
    board = data["inputs"]["portfolio"]
    board["suppliers"][1].update(resource="other", subcontractor="other", expires=13)
    item = await q.u.post(owner, scenarios, dict(title="Subcontractor gap", **data))
    report = item["report"]
    assert not item["stale"] and not report["portfolio"]["eligible_suppliers"]
    report["portfolio"].update(eligible_suppliers=["Two"], allocation={"Two": 5}, uncovered={"mill": 5})
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=usage["org_id"], scenario_id=item["id"], version=1)
            .values(report=report, result_sha256=service.digest(report))
        )
        await db.commit()
    path = scenarios + "/" + item["id"]
    old = (await owner.get(path)).json()
    assert old["stale"] and old["recheck_portfolio"] and old["integrity"]
    assert (await owner.get(path + "/packet")).status_code == 409


async def test_dated_estimate_for_a_lost_order_is_historical_until_recalculation(lots):
    api, usage, *_ = lots
    owner = api["owner"]
    data = q.planning.new()
    board = data["inputs"]["portfolio"]
    board["jobs"][1]["qualified"] = False
    board["cash"].update(
        annual_benefit_cents={"order-1": 100, "order-2": 200},
        annual_costs_cents=0,
        capital_cents=0,
        discount_bps=0,
        flows=[{"day": 365, "cents": 300}],
    )
    item = await q.u.post(owner, scenarios, data)
    report = item["report"]
    assert not item["stale"] and report["portfolio"]["npv_cents"] is None
    report["portfolio"].pop("dated_flow_gap")
    report["portfolio"].update(npv_cents=300, discounted_schedule=board["cash"]["flows"])
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=usage["org_id"], scenario_id=item["id"], version=1)
            .values(report=report, result_sha256=service.digest(report))
        )
        await db.commit()
    path = scenarios + "/" + item["id"]
    old = (await owner.get(path)).json()
    assert old["stale"] and old["recheck_portfolio"] and old["integrity"]
    assert (await owner.get(path + "/packet")).status_code == 409
    board["cash"].update(flow_orders=["order-1"], flows=[{"day": 365, "cents": 100}])
    fresh = await q.u.post(owner, path + "/revisions", {"expected_version": 1, "inputs": data["inputs"]})
    assert not fresh["stale"] and fresh["report"]["portfolio"]["npv_cents"] == 100
    assert (await owner.get(path + "?version=1")).json()["report"]["portfolio"]["npv_cents"] == 300


async def test_legacy_forecast_reused_across_options_cannot_enter_a_packet(lots):
    api, usage, *_ = lots
    owner = api["owner"]
    data = q.planning.new()
    cash = data["inputs"]["portfolio"]["cash"]
    cash.update(
        selected=cash["candidates"][0]["id"],
        annual_benefit_cents={"order-1": 100, "order-2": 200},
        annual_costs_cents=0,
        capital_cents=0,
        discount_bps=0,
        flows=[{"day": 365, "cents": 300}],
    )
    saved = await q.u.post(owner, scenarios, data)
    report = saved["report"]
    totals = report["portfolio"]
    assert not saved["stale"] and totals["npv_cents"] is None
    assert len(totals["capital_options"]) == 2
    for row in [totals, *totals["capital_options"]]:
        row.pop("dated_candidate_gap")
        row.update(npv_cents=300, discounted_schedule=cash["flows"])
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=usage["org_id"], scenario_id=saved["id"], version=1)
            .values(report=report, result_sha256=service.digest(report))
        )
        await db.commit()
    path = scenarios + "/" + saved["id"]
    old = (await owner.get(path)).json()
    assert old["stale"] and old["recheck_portfolio"] and old["integrity"]
    assert (await owner.get(path + "/packet")).status_code == 409
    cash["flow_candidate"] = cash["selected"]
    fresh = await q.u.post(owner, path + "/revisions", {"expected_version": 1, "inputs": data["inputs"]})
    assert not fresh["stale"] and fresh["report"]["portfolio"]["npv_cents"] == 300
    assert (await owner.get(path + "?version=1")).json()["report"] == report


async def test_legacy_payback_without_cash_currency_must_be_rechecked_before_export(lots):
    api, usage, *_ = lots
    owner = api["owner"]
    data = q.planning.new()
    board = data["inputs"]["portfolio"]
    del board["finance_currency"]
    saved = await q.u.post(owner, scenarios, data)
    path = scenarios + "/" + saved["id"]
    report = saved["report"]
    totals = report["portfolio"]
    assert not saved["stale"] and totals["payback_years"] is None
    # Older receipts showed a three-year payback even as the order register refused the currency.
    totals.pop("cash_hold")
    totals.update(
        annual_gross_cents=30000, annual_outlay_cents=10000, annual_net_cents=20000,
        initial_cents=60000, payback_years=3, payback_status="scenario",
    )
    report["blockers"] = [row for row in report["blockers"] if row["code"] != "investment"]
    next(row for row in report["metrics"] if row["label"] == "Simple payback").update(value="3", reason=None)
    original = service.digest(report)
    async with get_session_factory()() as db:
        await db.execute(
            update(ScenarioRevision)
            .filter_by(org_id=usage["org_id"], scenario_id=saved["id"], version=1)
            .values(report=report, result_sha256=original)
        )
        await db.commit()
    old = (await owner.get(path)).json()
    assert old["integrity"] and old["stale"] and old["recheck_portfolio"]
    assert (await owner.get(path + "/packet")).status_code == 409
    board["finance_currency"] = "USD"
    fresh = await q.u.post(owner, path + "/revisions", {"expected_version": 1, "inputs": data["inputs"]})
    assert not fresh["stale"] and fresh["report"]["portfolio"]["payback_years"] == 3
    assert (await owner.get(path + "/packet?version=2")).status_code == 200
    first = (await owner.get(path + "?version=1")).json()
    assert first["result_sha256"] == original and first["report"] == report
