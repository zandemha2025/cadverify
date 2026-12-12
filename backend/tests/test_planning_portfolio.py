"""Failures that an aggregate-only capacity or cost report would conceal."""

from itertools import permutations

import pytest
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.samples import inputs_for


def report(data):
    sector = "spares" if "spares" in data else "tooling"
    model = Preview.model_validate({"sector": sector, "inputs": data})
    return evaluate(sector, model.inputs.model_dump(exclude_unset=True))


def run(data):
    return report(data)["portfolio"]


def outage():
    return preview_body("portfolio-exception")["inputs"]


def test_late_transfer_releases_all_batch_windows_and_names_first_conflict():
    data = inputs_for("tooling")
    jobs = data["portfolio"]["jobs"]
    jobs[0].update(units=3, minutes_per_unit=40, batch_size=2, transfer_min=20, due=249)
    result = run(data)
    assert result["first_conflict"]["alternative_minute"] == 250
    assert [r["start"] for r in result["assignments"]] == [90]
    jobs[0]["due"] += 1
    result = run(data)
    assert result["assignments"][0]["available"] == 250
    assert result["assignments"][1]["start"] == 230


def test_conflicting_commitments_have_an_actionable_first_conflict():
    data = inputs_for("tooling")
    board = data["portfolio"]
    board["commitments"].append(dict(board["commitments"][0], start=10))
    result = run(data)
    assert result["conflicts"] and result["first_conflict"]["id"] == "workstation"


def test_unqualified_booking_contributes_no_cash_or_dated_proceeds():
    data = outage()
    cash = data["portfolio"]["cash"]
    for route in cash["candidates"]:
        route.pop("qualified", None)
    result = run(data)
    assert all(not row["orders"] for row in result["allocations"])
    assert result["npv_cents"] is None and result["finance"]["opportunity_cents"] is None


def test_cash_cases_use_only_selected_demand_and_specific_costs():
    data = outage()
    choices = run(data)["capital_options"]
    assert {row["kind"] for row in choices} == {"overtime", "outsource", "alternate", "acquisition"}
    assert all(row["annual_net_cents"] is not None for row in choices)
    selected = next(row for row in choices if row["selected"])
    assert selected["annual_net_cents"] == run(data)["annual_net_cents"]
    assert run(data)["finance"]["opportunity_cents"] == 30000
    cash = data["portfolio"]["cash"]
    cash["selected"] = cash["candidates"][0]["id"]
    before = run(data)
    assert before["payback_status"] == "scenario"
    candidate = cash["candidates"][0]
    candidate["annual_extras"]["staffing"] += 1
    assert run(data)["annual_net_cents"] == before["annual_net_cents"] - 1
    candidate["annual_extras"]["staffing"] = None
    assert run(data)["payback_status"] == "unknown" and run(data)["npv_cents"] is None
    candidate["annual_extras"]["staffing"] = 1
    candidate["ready_day"] = cash["start_day"] + 1
    held = run(data)
    assert held["payback_status"] == "none" and held["npv_cents"] is None
    assert held["unassigned_orders"] == ["order-1", "order-2"]


def test_eligible_idle_facility_counts_but_alias_cannot_survive_outage():
    data = outage()
    board = data["portfolio"]
    left, right = board["suppliers"]
    right.pop("subcontractor")
    assert run(data)["uncovered"]["mill"] == 10
    board["outage_site"] = None
    right.update(resource="other", capacity=9)
    left.update(capacity=11)
    risk = run(data)
    assert risk["exposure"]["site"]["capacity"]["denominator"] == 20
    assert risk["allocation"] == {"One": 10}
    right.update(expires=1)
    assert run(data)["exposure"]["site"]["capacity"]["denominator"] == 11
    right.pop("status")
    right["expires"] = 30
    assert run(data)["supplier_holds"]["Two"] == "qualification missing"


def test_supplier_parent_gap_and_correlated_aliases_are_visible():
    data = outage()
    board = data["portfolio"]
    board["outage_site"] = None
    a, b = board["suppliers"]
    a["resource"] = "A"
    b["resource"] = "B"
    b["parent"] = None
    result = run(data)
    assert result["parent_hhi"] is None
    assert result["uncovered"] == {"mill": 4}
    assert result["supplier_holds"]["Two"] == "shared capacity"


def test_family_discovery_limits_impact_and_costs_to_selected_group():
    data = outage()
    board = data["portfolio"]
    left, right = board["parts"]
    right["hand"] = left["hand"]
    board["parts"].append(dict(left, id="far", dimensions="other"))
    board["occurrences"].extend(
        [
            {"id": "top", "child": "assembly", "parent": "system"},
            {"id": "unrelated", "child": "far", "parent": "site"},
        ]
    )
    board["family_anchor"] = "left"
    result = run(data)
    assert result["family_members"] == ["left", "right"] and result["unmatched_members"] == ["far"]
    assert result["affected_occurrences"] == ["o-1", "top"]
    assert result["net_cents"] == 480 and not result["automatic_substitution"]
    board["family_cost"]["commitments"] += 600
    assert run(data)["net_cents"] == -120
    right["material"] = "other grade"
    assert run(data)["net_cents"] is None


def inventory(events):
    data = inputs_for("spares")
    case = data["spares"]
    case["movements"] = events
    case["stock"].update(on_hand=10, reserved=0, horizon_day=365, minimum=1)
    return data


def test_same_day_reversal_of_invalid_issue_never_changes_balance():
    for ids in permutations(["A", "B"]):
        original, reverse = ids
        data = inventory(
            [
                {"id": original, "day": 1, "quantity": 5, "kind": "issue"},
                {"id": reverse, "day": 1, "quantity": -5, "kind": "reversal", "reverses": original},
            ]
        )
        result = report(data)["sector"]
        assert result["end_balance"] == 10 and sorted(result["conflict_ids"]) == ["A", "B"]


@pytest.mark.parametrize("kind", ["reservation", "backorder"])
def test_reserved_units_are_consumed_once_with_partial_reversal(kind):
    data = inventory(
        [
            {"id": "hold", "day": 1, "quantity": -6, "kind": kind},
            {"id": "issue", "day": 2, "quantity": -4, "kind": "issue", "consumes": "hold"},
        ]
    )
    movements = data["spares"]["movements"]
    assert report(data)["sector"]["end_balance"] == 4
    movements.append({"id": "second", "day": 3, "quantity": -3, "kind": "issue", "consumes": "hold"})
    result = report(data)["sector"]
    assert result["end_balance"] == 4 and result["conflict_ids"] == ["second"]
    movements.pop()
    movements.append({"id": "rev", "day": 3, "quantity": 4, "kind": "reversal", "reverses": "issue"})
    assert report(data)["sector"]["open_reservations"] == {"hold": 6}
    movements.append({"id": "undo", "day": 4, "quantity": 6, "kind": "reversal", "reverses": "hold"})
    result = report(data)["sector"]
    assert result["end_balance"] == 10 and result["open_reservations"] == {}


def test_zero_demand_and_recovered_gap_need_owner_confirmation_for_downtime():
    data = inventory([])
    stock = data["spares"]["stock"]
    stock.update(
        stops_work=True,
        redundant=False,
        loss_per_hour_cents=300,
        lost_hours=2,
        carrying_bps=1000,
        unit_value_cents=1000,
    )
    sector = report(data)["sector"]
    assert sector["carrying_cents"] == 1000 and sector["downtime_cents"] is None
    data["spares"]["movements"] = [
        {"id": "use", "day": 10, "quantity": -10, "kind": "issue"},
        {"id": "late", "day": 20, "quantity": 1, "kind": "receipt", "promised_day": 15},
    ]
    sector = report(data)["sector"]
    assert sector["downtime_cents"] is None and sector["shortage_days"] == 10
    stock["owner_review"] = "DEMO stop decision"
    sector = report(data)["sector"]
    assert sector["downtime_cents"] == 600 and not sector["shortage_open"]
    stock["redundant"] = True
    assert report(data)["sector"]["downtime_cents"] is None


def test_control_by_order_catches_equal_and_opposite_mispostings():
    data = outage()
    ledger = data["portfolio"]["ledger"]
    result = run(data)
    a, b = result["order_ledger"]
    assert [a["actual_cents"], b["actual_cents"]] == [5770, 9240]
    assert sum(row["accepted"] for row in (a, b)) == 8
    assert sum(row["difference_cents"] for row in (a, b)) == 990
    assert result["residual_cents"] == 0 and result["realized_cents"] is None
    left, right = ledger["lines"]
    left["posted_cents"] += 2
    right["posted_cents"] -= 2
    held = run(data)
    assert held["actual_cents"] == 15010 and held["simulated_benefit_cents"] is None
    assert [r["variance_cents"] for r in held["order_ledger"]] == [-2, 2]
    assert "ledger" in {row["code"] for row in report(data)["blockers"]}


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("currency", "EUR"),
        ("period", "2027"),
        ("terms", "unmatched"),
        ("units", 6),
        ("order", "order-2"),
        ("posted_cents", None),
    ],
)
def test_order_currency_period_terms_and_quantity_must_match(key, value):
    data = outage()
    data["portfolio"]["ledger"]["lines"][0][key] = value
    result = run(data)
    assert result.get("ledger_hold") and result["simulated_benefit_cents"] is None


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("allocation", {}),
        ("baseline_ref", None),
        ("baseline_day", 6),
        ("comparable", False),
        ("disputed", True),
        ("cancelled", True),
    ],
)
def test_unverified_differences_are_explained(key, value):
    data = outage()
    data["portfolio"]["ledger"][key] = value
    result = run(data)
    assert result.get("ledger_hold") and result["simulated_benefit_cents"] is None
    if key == "allocation":
        assert result["residual_cents"] == 2010


def test_posted_orders_match_all_100_jobs_and_reconcile_by_minor_unit():
    data = preview_body("portfolio-100")["inputs"]
    result = run(data)
    assert len(result["order_ledger"]) == 100 and result["matched_postings"]
    orders = {j["id"]: j["units"] for j in data["portfolio"]["jobs"]}
    assert {r["order"]: r["units"] for r in result["order_ledger"]} == orders
    assert sum(orders.values()) - 10 == result["accepted"]
    assert result["actual_cents"] == sum(orders.values()) * 1400 - 500 * 10 + 3383
    ledger = data["portfolio"]["ledger"]
    ledger["lines"][40]["posted_cents"] += 1
    ledger["lines"][41]["posted_cents"] -= 1
    assert run(data)["matched_postings"]
    ledger["lines"][40]["posted_cents"] += 1
    ledger["lines"][41]["posted_cents"] -= 1
    assert not run(data)["matched_postings"]


def test_expiry_or_suspension_cannot_be_avoided_by_a_sibling_name():
    data = preview_body("spares-replay")["inputs"]
    case = data["spares"]
    right = case["plants"][1]
    case["plants"].append({**right, "name": "other registration"})
    right["suspensions"] = [[12, 14]]
    result = report(data)["sector"]
    assert not result["eligible_plants"] and result["arrival_min"] is None


def test_forbidden_scope_has_no_replenishment_plan_or_reorder_advice():
    data = preview_body("spares-replay")["inputs"]
    assert report(data)["sector"]["replenishment_scenarios"]
    data["spares"]["scope"]["criticality"] = "unknown"
    sector = report(data)["sector"]
    assert sector["scope_eligible"] is False and not sector["replenishment_scenarios"]


def test_reversed_receipts_do_not_distort_arrival_history():
    data = inventory(
        [
            {"id": "A", "kind": "receipt", "day": 20, "quantity": 5, "ordered_day": 1, "promised_day": 5},
            {"id": "R", "kind": "reversal", "day": 23, "quantity": -5, "reverses": "A"},
            {"id": "B", "kind": "receipt", "day": 25, "quantity": 5, "ordered_day": 20, "promised_day": 25},
        ]
    )
    sector = report(data)["sector"]
    assert sector["end_balance"] == 15 and sector["lead_samples"] == 1
    assert sector["median_lead_days"] == 5 and not sector["late_deliveries"]


def test_unconverted_order_does_not_combine_foreign_cash_or_show_a_variance():
    data = outage()
    data["portfolio"]["ledger"]["lines"][0]["currency"] = "EUR"
    order = run(data)["order_ledger"][0]
    assert order["reason"] and order["variance_cents"] is None and order["actual_cents"] is None


def test_100_equal_mispostings_can_break_period_control():
    data = preview_body("portfolio-100")["inputs"]
    lines = data["portfolio"]["ledger"]["lines"]
    for line in lines:
        line["posted_cents"] += 1
    result = run(data)
    assert not result["matched_postings"] and "period" in result["ledger_hold"]


def test_distinct_equipment_occurrences_are_not_duplicates_or_a_single_decision():
    data = preview_body("spares-replay")["inputs"]
    uses = data["spares"]["usages"]
    uses.append({**uses[0], "equipment": "another rack", "occurrence": "02"})
    result = report(data)["sector"]
    assert result["uses"][0]["key"] != result["uses"][2]["key"]
    assert not result["scope_eligible"] and result["break_even_each_cents"] is None


@pytest.mark.parametrize("key", ["program", "occurrence", "variant"])
def test_a_known_drawing_and_geometry_cannot_borrow_a_different_usage(key):
    data = preview_body("spares-replay")["inputs"]
    use = data["spares"]["usages"][0]
    use["variant"] = "original"
    usage = {
        "active": True,
        "site": use["site"],
        "duty": use["duty"],
        "part_number": use["part"],
        "mesh_hash": use["geometry"],
        "revision": use["revision"],
        "program": use["program"],
        "occurrence": use["occurrence"],
        "variant": use["variant"],
        "id": "fixture",
        "version": 1,
    }
    result = evaluate("spares", data, {"usage": usage})
    assert result["sector"]["reference_matches"]
    usage[key] = "different"
    status = evaluate("spares", data, {"usage": usage})["sector"]
    assert not status["reference_matches"] and not status["scope_eligible"]
    assert status["break_even_each_cents"] is None


def test_off_shift_commitment_withholds_capital_until_it_moves():
    data = preview_body("portfolio-100")["inputs"]
    plan = data["portfolio"]
    plan["calendars"]["operator-0"][0][0] = 31
    held = run(data)
    assert held["conflicts"] == 1 and held["annual_net_cents"] is None
    assert held["finance"]["opportunity_cents"] is None
    (issue,) = held["reservation_conflicts"]
    assert issue == {
        "reservation": 3,
        "resource": "operator-0",
        "start": 0,
        "end": 30,
        "reason": "Outside staffed hours",
        "blocked_start": 0,
        "blocked_end": 30,
        "alternative_start": 31,
    }
    plan["commitments"][2].update(start=31, end=61)
    fixed = run(data)
    assert fixed["conflicts"] == 0 and fixed["finance"]["opportunity_cents"] == 30000
    assert next(a["start"] for a in fixed["assignments"] if a["id"] == "order-000") == 61


def test_exact_half_open_commitments_against_each_staffed_minute():
    from src.planning.schedule import schedule

    for mask in range(32):
        staffed = {minute for minute in range(5) if mask & (1 << minute)}
        windows = [[minute, minute + 1] for minute in sorted(staffed)]
        for start in range(5):
            for end in range(start + 1, 6):
                entry = {"resource": "crew", "start": start, "end": end}
                result = schedule({"calendars": {"crew": windows}, "commitments": [entry]})
                gaps = set(range(start, end)) - staffed
                assert result["conflicts"] == int(bool(gaps)), (windows, entry)
                if gaps:
                    (issue,) = result["reservation_conflicts"]
                    assert issue["blocked_start"] == min(gaps)
                    assert issue["blocked_end"] == next(
                        (m for m in range(min(gaps), end) if m in staffed), end
                    )


def test_reservation_and_maintenance_overlap_names_the_precise_slot():
    plan = inputs_for("tooling")["portfolio"]
    from src.planning.schedule import simulate

    def booking(start, end):
        return {"resource": "workstation", "start": start, "end": end}

    plan["commitments"].append(booking(60, 120))
    plan["trial"] = {"job_id": plan["jobs"][0]["id"], "outage": booking(150, 720)}
    result = simulate(plan)
    (conflict,) = result["reservation_conflicts"]
    assert conflict["reason"] == "Overlaps reservation 1" and conflict["reservation"] == 2
    assert (conflict["blocked_start"], conflict["blocked_end"]) == (60, 90)
    assert conflict["alternative_start"] == 90
    plan["commitments"][1] = booking(90, 150)
    assert not simulate(plan)["conflicts"]  # A maintenance window can extend beyond the shift.
    plan["trial"]["outage"]["start"] = 149
    (conflict,) = simulate(plan)["reservation_conflicts"]
    assert (conflict["reason"], conflict["reservation"]) == ("Overlaps outage", 2)
    assert (conflict["blocked_start"], conflict["blocked_end"]) == (149, 150)


def test_duplicate_posting_disqualifies_every_matching_order_in_both_orders():
    data = preview_body("portfolio-100")["inputs"]
    lines = data["portfolio"]["ledger"]["lines"]
    lines[1]["reference"] = lines[0]["reference"]
    for _ in range(2):
        result = run(data)
        assert not result["matched_postings"] and result["simulated_benefit_cents"] is None
        flags = [row for row in result["order_ledger"] if row["reason"]]
        assert [row["order"] for row in flags] == ["order-000", "order-001"]
        assert all(row["difference_cents"] is None for row in flags)
        lines.reverse()


@pytest.mark.parametrize("lines", [True, False])
def test_reversing_all_accepted_units_retains_cost_but_no_attributed_difference(lines):
    data = outage()
    ledger = data["portfolio"]["ledger"]
    ledger["returned"] = ledger["units"]
    if not lines:
        ledger["lines"] = []
    for row in ledger["lines"]:
        row["returned"] = row["units"]
    result = run(data)
    assert result["actual_cents"] == 15010 and result["accepted"] == 0
    assert result["simulated_benefit_cents"] is None and not result["matched_postings"]
    assert all(row["difference_cents"] is None for row in result["order_ledger"])
    assert result["ledger_hold"]


def test_alternatives_release_just_one_booking_and_preserve_outages_and_future_holds():
    from src.planning.schedule import schedule

    def interval(start, end):
        return {"resource": "crew", "start": start, "end": end}

    for mask in range(32):
        staffed = {minute for minute in range(5) if mask & (1 << minute)}
        windows = [[minute, minute + 1] for minute in sorted(staffed)]
        for duration in range(1, 5):
            for keep in range(5):
                bookings = [interval(0, 1), interval(0, duration), interval(keep, keep + 1)]
                case = {"calendars": {"crew": windows}, "commitments": bookings}
                issues = schedule(case, outage=interval(3, 4))["reservation_conflicts"]
                second = next(r for r in issues if r["reservation"] == 2)
                free = staffed - {0, 3, keep}
                expected = next((i for i in range(5) if set(range(i, i + duration)) <= free), None)
                assert second["alternative_start"] == expected, (windows, bookings)


def independent_routes():
    data = outage()
    board = data["portfolio"]
    board["outage_site"] = None
    board["suppliers"][1].update(resource="B", subcontractor="C")
    return data


def test_recovery_date_qualifies_only_rows_active_until_they_supply():
    data = independent_routes()
    board = data["portfolio"]
    alternate = board["suppliers"][1]
    for day in range(11, 17):
        alternate["expires"] = day
        result = run(data)
        assert result["allocation"] == ({"One": 6, "Two": 4} if day >= 15 else {"One": 6})
        assert result["uncovered"]["mill"] == (0 if day >= 15 else 4)
        assert result["recovery_days"] == (3 if day >= 15 else None)
        assert result["exposure"]["site"]["capacity"]["denominator"] == (11 if day >= 15 else 6)
    alternate.pop("recovery_days")
    assert run(data)["supplier_holds"]["Two"] == "recovery time unknown"
    board["outage_site"] = "typo"
    with pytest.raises(ValueError, match="supplier site"):
        run(data)


def test_missing_ownership_does_not_turn_sixty_percent_into_a_monopoly():
    data = independent_routes()
    board = data["portfolio"]
    alternate = board["suppliers"][1]
    alternate["parent"] = None
    result = run(data)
    for measure, total, first in (("spend", 10000, 6000), ("demand", 10, 5), ("capacity", 11, 6)):
        exposure = result["exposure"]["parent"][measure]
        assert exposure["denominator"] == total
        assert exposure["shares"] == {"Group 1": first / total}
        assert exposure["unattributed"] == total - first
        assert exposure["top"] is None and exposure["hhi"] is None
    alternate["parent"] = "other"
    alternate["spend"] = None
    incomplete = run(data)["exposure"]["parent"]["spend"]
    assert incomplete["denominator"] == 6000 and incomplete["unknown_amounts"] == 1
    assert incomplete["top"] is None and incomplete["hhi"] is None
    alternate.update(spend=4000, currency="EUR")
    assert run(data)["exposure"]["parent"]["spend"]["denominator"] is None


def test_shared_resource_and_shared_subcontractor_cannot_be_counted_twice():
    data = independent_routes()
    board = data["portfolio"]
    a, b = board["suppliers"]
    for field in ("resource", "subcontractor"):
        initial = b[field]
        b[field] = a[field]
        board["outage_site"] = "X"
        result = run(data)
        assert result["allocation"] == {} and result["uncovered"] == {"mill": 10}
        board["outage_site"] = None
        result = run(data)
        assert result["allocation"] == {"One": 6} and result["supplier_holds"] == {"Two": "shared capacity"}
        b[field] = initial


def test_missing_requirements_are_never_a_positive_family_match():
    data = outage()
    board = data["portfolio"]
    first, second = board["parts"]
    second["hand"] = first["hand"]
    assert run(data)["net_cents"] == 480
    for key in (
        "certification",
        "interchangeability",
        "fit",
        "duty",
        "maintenance",
        "interface",
        "function",
        "tolerance",
        "finish",
    ):
        value = first[key]
        first[key] = second[key] = None
        result = run(data)
        assert not result["reviewable_family"] and result["missing_fields"] == [key]
        assert result["net_cents"] is None and not result["automatic_substitution"]
        first[key] = second[key] = value
    board["occurrences"].append({"id": "o-2", "child": "assembly", "parent": "machine"})
    assert run(data)["affected"] == ["assembly", "left", "machine", "right"]
    board["occurrences"].append({"id": "o-3", "child": "machine", "parent": "left"})
    assert run(data)["net_cents"] is None and not run(data)["reviewable_family"]


def test_replenishment_projects_open_holds_at_receipt_and_does_not_count_consumption_twice():
    data = preview_body("spares-replay")["inputs"]
    case = data["spares"]
    case["stock"].update(minimum_lot=1, lead_days=[1, 3, 6, 10, 21])
    case["movements"].extend(
        [
            {"id": "hold", "kind": "reservation", "day": 11, "quantity": -5, "location": "A"},
            {"id": "use", "kind": "issue", "day": 12, "quantity": -3, "consumes": "hold", "location": "A"},
            {"id": "return", "kind": "return", "day": 16, "quantity": 2, "location": "A"},
            {"id": "receipt2", "kind": "receipt", "day": 20, "quantity": 5, "location": "A"},
        ]
    )
    failed = report(data)["sector"]
    assert not failed["reconciled"] and failed["replenishment_scenarios"] == []
    assert failed["finance"]["inventory_exposure_cents"] is None
    case["source"].update(movement_count=6, closing_units=2)
    result = report(data)["sector"]
    assert result["reconciled"] and result["open_reservations"] == {"hold": 2}
    options = result["replenishment_scenarios"]
    assert [x["balance_at_receipt"] for x in options] == [-6, -5, -3, 2, None]
    assert [x["quantity"] for x in options] == [7, 6, 4, 0, None]
    assert [x["after_receipt"] for x in options] == [1, 1, 1, 2, None]
    assert result["first_shortage"] == {"day": 10, "units": 1}
    assert not result["stock_change_authorized"]


def test_impossible_hours_and_unreconciled_events_withhold_monetary_claims():
    data = preview_body("spares-replay")["inputs"]
    stock = data["spares"]["stock"]
    stock.update(
        owner_review="DEMO", stops_work=True, redundant=False, lost_hours=48, loss_per_hour_cents=500
    )
    assert report(data)["sector"]["downtime_cents"] == 24000
    stock["lost_hours"] = 49
    result = report(data)["sector"]
    assert result["downtime_cents"] is None and result["downtime_hold"]
    stock.update(lost_hours=2, missing_periods=["November"])
    result = report(data)["sector"]
    assert not result["reconciled"] and result["downtime_cents"] is None
    assert result["carrying_cents"] is None and result["finance"]["inventory_exposure_cents"] is None


def test_an_unidentified_machine_cannot_duplicate_a_site_total():
    data = independent_routes()
    board = data["portfolio"]
    a, b = board["suppliers"]
    b.update(site="X", resource=None, subcontractor=None)
    result = run(data)
    assert result["allocation"] == {"One": 6} and result["uncovered"]["mill"] == 4
    assert result["supplier_holds"]["Two"] == "shared capacity"
    b["recovery_days"] = 0
    result = run(data)
    assert result["allocation"] == {"Two": 5} and result["uncovered"]["mill"] == 5
    b["resource"] = "separate"
    result = run(data)
    assert result["uncovered"]["mill"] == 0 and result["exposure"]["site"]["capacity"]["denominator"] == 11
    a["resource"] = None
    assert run(data)["uncovered"]["mill"] == 5


def test_unknown_stock_location_cannot_lend_foreign_receipts_to_a_shortage():
    data = preview_body("spares-replay")["inputs"]
    spare = data["spares"]
    spare["stock"]["location"] = None
    spare["movements"][1]["location"] = "B"
    result = report(data)["sector"]
    assert result["location_conflicts"] == ["issue", "receipt"]
    assert not result["reconciled"] and not result["replenishment_scenarios"]
    spare["stock"]["location"] = "A"
    result = report(data)["sector"]
    assert result["location_conflicts"] == ["receipt"] and result["end_balance"] == -1
    assert result["finance"]["inventory_exposure_cents"] is None
    spare["movements"][1]["location"] = "A"
    assert report(data)["sector"]["reconciled"]
