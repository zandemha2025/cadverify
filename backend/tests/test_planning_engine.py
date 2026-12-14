"""Independent expected results for the synthetic calculations and their refusal paths."""

from itertools import product

import pytest
from pydantic import ValidationError
from src.planning.common import allocate
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.samples import inputs_for
from src.planning.schedule import schedule


def run(inputs, basis=None):
    sector = "spares" if "spares" in inputs else "tooling"
    parsed = Preview.model_validate({"sector": sector, "inputs": inputs})
    return evaluate(sector, parsed.inputs.model_dump(exclude_unset=True), basis)


def fit():
    inputs = inputs_for("tooling")
    inputs["tooling"]["shift_min"] = 642
    inputs["tooling"]["options"][0]["fee_cents"] = 7920
    return inputs


def test_against_exhaustive_six_minute_two_resource_calendar():
    windows = [[a, b] for a in range(6) for b in range(a + 1, 7)]
    job = {"id": "A", "resources": ["tool", "operator"], "minutes": 2, "ready": 1, "due": 6}
    for fixture, person in product(windows, repeat=2):
        slots = [t for t in range(1, 5) if all(a <= t and t + 2 <= b for a, b in (fixture, person))]
        result = schedule({"calendars": {"tool": [fixture], "operator": [person]}, "jobs": [job]})
        assert result["booked_count"] == int(bool(slots)), (fixture, person)
        if slots:
            assert result["assignments"][0]["start"] == min(slots)


def test_failed_batches_do_not_steal_a_slot_or_release_a_child():
    job = {"id": "A", "resources": ["tool", "operator"], "minutes": 1, "ready": 0, "due": 11}
    plan = {
        "calendars": {k: [[0, 5], [7, 11]] for k in job["resources"]},
        "jobs": [
            {**job, "minutes_per_unit": 2, "batch_size": 2, "units": 5, "transfer_min": 1},
            {**job, "id": "B", "after": ["A"]},
            {**job, "id": "C", "minutes": 5},
        ],
    }
    report = schedule(plan)
    assert report["sequence"] == ["C"] and report["assignments"][0]["start"] == 0
    assert {row["id"] for row in report["unbooked"]} == {"A", "B"}
    plan["jobs"][0].update(units=4, transfer_min=0)
    report = schedule(plan)
    assert [(b["start"], b["end"]) for b in report["assignments"][0]["batches"]] == [(0, 4), (7, 11)]


def test_earliest_finished_respects_material_setup_transfer_and_dependency():
    job = {
        "id": "A",
        "resources": ["tool", "operator"],
        "minutes": 5,
        "ready": 0,
        "due": 40,
        "family": "red",
        "station": "tool",
        "setup_min": 2,
        "transfer_min": 3,
        "skills": {"operator": "mill"},
    }
    calendar = {
        "calendars": {k: [[0, 40]] for k in job["resources"]},
        "skills": {"operator": ["mill"]},
        "jobs": [
            {**job, "material_ready": 7},
            {**job, "id": "B", "after": ["A"], "family": "blue", "changeover_min": 4},
        ],
    }
    assert [(a["start"], a["end"], a["available"]) for a in schedule(calendar)["assignments"]] == [
        (7, 14, 17),
        (17, 28, 31),
    ]
    for change in (
        {"qualified": False},
        {"skills": {"operator": "inspect"}},
        {"material_ready": None},
        {"external": True},
        {"after": ["B"]},
    ):
        calendar["jobs"][0] = {**job, **change}
        assert schedule(calendar)["booked_count"] == 0


@pytest.mark.parametrize(
    "path,value",
    [
        (["facility", "qualified_site"], "sibling"),
        (["facility", "expires"], 9),
        (["facility", "suspensions"], [[4, 6]]),
        (["facility", "status"], "revoked"),
        (["tool", "enabled_sides"], ["L"]),
        (["tool", "site"], "old"),
        (["tool", "revision"], "C"),
        (["tool", "reserved"], 160),
        (["transfer", "state"], "returned"),
        (["transfer", "first_article"], "fail"),
        (["transfer", "insert"], "C"),
        (["transfer", "sample"], {"material": "rubber"}),
        (["evidence", 0, "result"], "fail"),
        (["evidence", 1, "lot"], "wrong"),
        (["evidence", 0, "reviewed"], False),
        (["applicability", "edition"], "2"),
        (["paired_yield_percent"], 89),
        (["shift_min"], 641),
        (["options", 0, "fee_cents"], 7921),
        (["options", 0, "fee_cents"], None),
        (["process"], "foam"),
        (["paired_yield_percent"], None),
    ],
)
def test_exact_fit_fails_when_one_constraint_changes(path, value):
    inputs = fit()
    assert run(inputs)["status"] == "review"
    ref = inputs["tooling"]
    for key in path[:-1]:
        ref = ref[key]
    ref[path[-1]] = value
    result = run(inputs)
    assert result["status"] == "hold" and result["blockers"]


def test_tool_reservation_consumes_time_and_life_and_replay_is_safe():
    inputs = fit()
    case = inputs["tooling"]
    resources = ["tool", "station", "inspector"]
    case["calendar"] = {
        "calendars": {r: [[0, 552]] for r in resources},
        "resources": resources,
        "tool": "tool",
        "ready": 0,
        "material_ready": 0,
        "due": 552,
    }
    assert run(inputs)["status"] == "review"
    case["tool"]["reservations"] = [{"id": "x", "start": 180, "end": 190, "cycles": 10}]
    report = run(inputs)
    assert report["status"] == "hold" and report["sector"]["available_cycles"] == 150
    case["tool"]["reservations"] *= 2
    assert run(inputs)["sector"]["available_cycles"] == 150
    case["tool"]["reservations"].append({"id": "y", "start": 170, "end": 181, "cycles": 1})
    assert "x" in run(inputs)["sector"]["cycle_conflicts"]
    case["calendar"]["resources"] = ["station"]
    with pytest.raises(ValidationError):
        run(inputs)


def test_physical_cycles_count_scrap_and_documented_service_once():
    inputs = fit()
    tool = inputs["tooling"]["tool"]
    log = [
        {"id": "a", "kind": "scrap", "cycles": 50, "day": 1},
        {"id": "b", "kind": "test", "cycles": 10, "day": 2},
        {"id": "c", "kind": "service", "cycles": 20, "day": 3, "record": "ref-1"},
    ]
    tool["events"] = log * 2
    assert run(inputs)["sector"]["available_cycles"] == 120
    del log[2]["record"]
    assert run(inputs)["sector"]["available_cycles"] == 100
    assert run(inputs)["status"] == "hold"
    tool["events"] = [{"id": "f", "kind": "send", "cycles": 0, "day": 2}]
    assert run(inputs)["sector"]["in_transit"] and run(inputs)["status"] == "hold"


def test_invoice_matching_terms_fx_and_allocation():
    inputs = fit()
    case = inputs["tooling"]
    case["order"] = "0001"
    case["invoice_route"] = "refurbish"
    invoice = {
        "order": "0001",
        "id": "0007",
        "site": "Y",
        "revision": "B",
        "currency": "USD",
        "cents": 27180,
        "accepted": 180,
        "due": 10,
        "shipped": 11,
    }
    case["invoices"] = [invoice, invoice, {**invoice, "id": "0008", "revision": "A"}]
    case["bid"] = {
        "quantity": 180,
        "currency": "EUR",
        "reporting_currency": "USD",
        "unit": "pair",
        "site": "Y",
        "revision": "B",
        "valid_until": 15,
        "amount_cents": 1000,
        "costs": {"tooling": 900, "freight": 100},
        "included": ["tooling"],
        "fx": None,
    }
    assert run(inputs)["status"] == "hold"
    case["bid"]["fx"] = {"numerator": 3, "denominator": 2, "day": 1, "valid_until": 11}
    data = run(inputs)["sector"]
    assert (data["invoice_cents"], data["matched_count"], data["excluded_count"]) == (27180, 1, 1)
    assert data["late_shipments"] == 1 and data["error_each_cents"] == 1
    assert data["converted_bid_cents"] == 1650 and data["validation_samples"] == 0
    assert data["realized_cents"] is None and sum(data["options"][0]["fee_by_size_cents"].values()) == 7920
    case["bid"]["fx"]["valid_until"] = 9
    assert run(inputs)["sector"]["converted_bid_cents"] is None


def test_plant_reversal_effectivity_service_floor_and_content():
    inputs = inputs_for("spares")
    case = inputs["spares"]
    case["stock"].update(minimum=1, quarantined=1, horizon_day=365, loss_per_hour_cents=99, lost_hours=3)
    case["movements"][1]["ordered_day"] = 3
    case["movements"].extend(
        [
            {"id": "reverse", "reverses": "issue", "day": 15, "quantity": 5},
            {"id": "pending", "day": 8, "quantity": 100, "confirmed": False},
        ]
    )
    case["movements"] *= 2
    case["plants"][0].update(valid_through=10)
    result = run(inputs)["sector"]
    assert result["first_shortage"] == {"day": 10, "units": 3} and result["shortage_days"] == 5
    assert result["end_balance"] == 4 and result["median_lead_days"] == 9
    assert result["eligible_plants"] == ["X"] and result["downtime_cents"] is None
    assert result["local_cents"] + result["imported_cents"] + result["unallocated_cents"] == 10000
    assert result["unallocated_cents"] == 3500 and result["official_score"] is None
    case["stock"].update(stops_work=True, redundant=False, owner_review="DEMO owner")
    all_movements = case["movements"]
    case["movements"] = [row for row in all_movements if row.get("confirmed", True)]
    confirmed = run(inputs)["sector"]
    assert confirmed["reconciled"] and confirmed["downtime_cents"] == 297
    case["movements"] = all_movements
    case["plants"][0]["qualified_site"] = "sibling"
    case["movements"].append({"id": "reverse2", "reverses": "issue", "day": 17, "quantity": 5})
    result = run(inputs)["sector"]
    assert result["downtime_cents"] is None and result["eligible_plants"] == []
    assert not result["reconciled"] and result["end_balance"] == 4


def test_bad_scope_cannot_use_financial_outputs():
    inputs = inputs_for("spares")
    case = inputs["spares"]
    case["cost"]["price_cents"] = 845
    assert run(inputs)["sector"]["simulated_delta_cents"] == 50
    case["usages"][0]["match"] = "filename"
    report = run(inputs)
    assert not report["sector"]["scope_eligible"]
    assert report["sector"]["simulated_delta_cents"] is None
    assert report["sector"]["break_even_each_cents"] is None


def test_unmapped_incremental_demand_and_hhi_do_not_pass_as_independent():
    inputs = fit()
    case = inputs["portfolio"]
    case["cash"]["candidates"].append({"id": "rogue", "orders": ["unknown"]})
    case["cash"]["annual_benefit_cents"]["unknown"] = 90000
    case["cash"]["discount_bps"] = 1000
    case["cash"]["flows"] = [{"day": 365, "cents": 11000}]
    assert run(inputs)["portfolio"]["npv_cents"] is None
    case["cash"]["flow_orders"] = ["order-1", "order-2"]
    data = run(inputs)["portfolio"]
    assert data["payback_years"] == 3 and data["npv_cents"] == -50000
    assert data["parent_hhi"] == 1.0 and data["exposure"]["site"]["spend"]["hhi"] == 0.52
    for supplier in case["suppliers"]:
        supplier["subcontractor"] = "same"
    case["outage_site"] = "X"
    data = run(inputs)["portfolio"]
    assert data["uncovered"] == {"mill": 10} and data["recovery_days"] is None
    case["jobs"][1]["qualified"] = False
    assert run(inputs)["portfolio"]["annual_net_cents"] == 8000
    case["cash"]["annual_costs_cents"] = None
    assert run(inputs)["portfolio"]["payback_status"] == "unknown"


def test_family_impacts_include_ancestors_without_substitution():
    inputs = fit()
    case = inputs["portfolio"]
    case["occurrences"] = [
        {"id": "a", "child": "left", "parent": "sub"},
        {"id": "b", "child": "sub", "parent": "assembly"},
    ]
    data = run(inputs)["portfolio"]
    assert data["differences"] == ["hand"] and not data["automatic_substitution"]
    assert data["affected_occurrences"] == ["a", "b"] and "assembly" in data["affected"]
    case["parts"][1]["hand"] = "L"
    case["family_cost"] = {
        "gross": 100,
        "qualification": 1,
        "inventory": 2,
        "scrap": 3,
        "commitments": 4,
        "retooling": 5,
    }
    assert run(inputs)["portfolio"]["net_cents"] is None


def test_minor_units_reconcile_with_credits_and_known_residual():
    inputs = fit()
    ledger = inputs["portfolio"]["ledger"]
    assert allocate(101, {"a": 1, "b": 1}) == {"a": 51, "b": 50}
    ledger.update(allocation={"a": 1, "b": 2}, charges=[{"id": "tax", "amount": 7}] * 2)
    data = run(inputs)["portfolio"]
    assert sum(data["allocated_cents"].values()) == 2007 and data["simulated_benefit_cents"] == 993
    assert data["realized_cents"] is None
    ledger["disputed"] = True
    assert run(inputs)["portfolio"]["simulated_benefit_cents"] is None


def test_dated_transport_and_site_eligibility_control_the_comparison():
    inputs = inputs_for("spares")
    case = inputs["spares"]
    case["plants"][0]["valid_through"] = 20
    free = dict.fromkeys(case["free_minutes"], 500)
    case["free_minutes"] = free
    case["calendar"] = {
        "site": "X",
        "calendars": {r: [[0, 500]] for r in free},
        "ready": 0,
        "due": 500,
        "setup_min": 5,
        "transport_min": 10,
        "material_ready": 0,
    }
    quote = {
        "route": "on_demand",
        "plant": "X",
        "quantity": 10,
        "currency": "USD",
        "valid_through": 10,
        "unit_cents": 800,
        "carrying_cents": 0,
        "qualification_cents": 1200,
        "freight_cents": 300,
        "disposal_cents": 0,
        "interruption_cents": 0,
    }
    case["alternatives"] = [quote, {**quote, "plant": "Y"}, {**quote, "route": "stock", "currency": "SAR"}]
    data = run(inputs)["sector"]
    assert data["alternatives"][0]["estimated_delta_cents"] == 500
    assert [r["reason"] for r in data["alternatives"][1:]] == ["site ineligible", "terms differ"]
    case["calendar"]["commitments"] = [{"resource": "mill", "start": 0, "end": 130}]
    assert run(inputs)["sector"]["alternatives"][0]["reason"] == "delivery unconfirmed"
    case["calendar"].update(commitments=[], external=True)
    assert run(inputs)["sector"]["alternatives"][0]["total_cents"] is None


def test_facility_permissions_cannot_transfer_between_trial_and_production():
    inputs = fit()
    case = inputs["tooling"]
    case["facility"]["permissions"] = ["production"]
    assert run(inputs)["sector"]["facility_status"] == "denied"
    case["facility"]["permissions"] = ["trial"]
    assert run(inputs)["status"] == "review"
    case["transfer"].update(inspection="pass", received_day=8, installed_day=11)
    assert run(inputs)["status"] == "hold"


def test_unavailable_inspection_and_late_receiving_hold_the_run():
    inputs = fit()
    case = inputs["tooling"]
    resources = ["tool", "station", "inspector"]
    case["calendar"] = {
        "calendars": {key: [[0, 800]] for key in resources},
        "resources": resources,
        "tool": "tool",
        "ready": 0,
        "material_ready": 0,
        "due": 562,
        "required_skills": {"inspector": "FAI"},
    }
    assert run(inputs)["status"] == "hold"
    case["calendar"].update(skills={"inspector": ["FAI"]}, freight_min=10)
    assert run(inputs)["status"] == "review"
    case["calendar"]["receiving_min"] = 1
    result = run(inputs)
    assert result["status"] == "hold" and result["sector"]["options"][0]["calendar"]["arrival_min"] == 563
