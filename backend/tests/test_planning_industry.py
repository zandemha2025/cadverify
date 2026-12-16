"""Bounded counterexamples for noncritical spares and synthetic tooling transfers."""

from copy import deepcopy

import pytest
from src.planning.examples import preview_body

from tests.test_planning_acceptance import exercise


def spares():
    return preview_body("spares-replay")["inputs"]


def tools():
    return preview_body("tooling-ramp")["inputs"]


@pytest.mark.parametrize(
    "change",
    ["wrong unit", "late review", "missing result", "same preparer", "expired by release", "wrong facility"],
)
def test_each_inspection_requirement_needs_valid_dated_evidence(change):
    data = spares()
    case = data["spares"]
    assert exercise(data)["sector"]["lot_reviewed"]
    check = case["evidence"]["checks"][0]
    if change == "wrong unit":
        check["unit"] = "inch"
    elif change == "late review":
        check["review_day"] = 11
    elif change == "missing result":
        case["evidence"]["checks"] = []
    elif change == "same preparer":
        check["reviewer"] = case["baseline"]["prepared_by"]
    elif change == "wrong facility":
        case["evidence"]["site"] = "X"
    else:
        case["evidence"]["expires"] = 11
    result = exercise(data)["sector"]
    assert not result["lot_reviewed"] and not result["packet_current"]
    assert not result["on_demand_review"]


def test_dated_facility_release_and_alternative_horizon():
    data = spares()
    case = data["spares"]
    case["plants"][1]["suspensions"] = [[12, 15]]
    report = exercise(data)["sector"]
    assert report["review_plants"] == ["Y"] and not report["eligible_plants"]
    assert report["plant_holds"]["Y"] == "suspended"
    del case["plants"][1]["suspensions"]
    case["alternatives"][2]["horizon_day"] = 60
    result = exercise(data)["sector"]["alternatives"][2]
    assert result["reason"] == "terms differ" and result["total_cents"] is None
    case["alternatives"][2]["horizon_day"] = 30
    case["alternatives"][2]["unit_cents"] = None
    result = exercise(data)["sector"]["alternatives"][2]
    assert result["ceiling_cents"] == 957 and result["estimated_delta_cents"] is None
    case["alternatives"][2]["freight_cents"] = None
    assert exercise(data)["sector"]["alternatives"][2]["ceiling_cents"] is None


def test_origin_reclassification_preserves_total_and_rejects_expiry():
    data = spares()
    rows = data["spares"]["content"]["rows"]
    rows[0]["valid_through"] = 11
    result = exercise(data)["sector"]["finance"]
    assert result["documented_local_cents"] == 0 and result["excluded_origin_cents"] == 10000
    rows[0]["valid_through"] = 12
    rows[1].update(origin="local", reference="DEMO-2")
    result = exercise(data)["sector"]["finance"]
    assert result["documented_local_cents"] == 6500 and result["excluded_origin_cents"] == 3500


def test_one_source_and_one_use_per_limit():
    data = spares()
    case = data["spares"]
    existing = case["usages"][0]
    case["usages"].append({**existing, "duty": "unclassified", "criticality": None})
    report = exercise(data)["sector"]
    assert not report["scope_eligible"] and not report["eligible_plants"]
    assert report["break_even_each_cents"] is None


@pytest.mark.parametrize("key", ["issuer", "method", "reviewer", "applies_to"])
def test_partial_chemistry_record_cannot_extend_a_scoped_result(key):
    data = tools()
    case = data["tooling"]
    row = case["evidence"][1]
    row.pop(key)
    result = exercise(data)["sector"]
    assert result["missing_evidence"] == ["MRSL"] and result["plan"] == "hold"


def test_independent_inputs_and_output_require_all_affected_markets():
    data = tools()
    case = data["tooling"]
    row = case["evidence"][1]
    row["applies_to"].pop()
    case["evidence"].append({k: v for k, v in row.items() if k != "applies_to"})
    assert exercise(data)["sector"]["missing_evidence"] == ["MRSL"]
    case["evidence"] = [case["evidence"][0]]
    case["applicability"]["required"] = ["RSL"]
    assert exercise(data)["sector"]["missing_evidence"] == ["MRSL"]
    case["applicability"]["exemptions"] = {
        "MRSL": {"reason": "Fictional noncontact inspection", "reviewer": "Fixture specialist"}
    }
    assert exercise(data)["sector"]["missing_evidence"] == []


def test_fixture_change_affects_only_linked_uses_and_transfer_scope():
    data = tools()
    case = data["tooling"]
    case["transfer"]["fixture"] = "F-02"
    for row in case["uses"][:4]:
        row["fixture"] = "F-03"
    case["transfer"]["insert"] = "C"
    result = exercise(data)["sector"]
    assert result["affected_uses"] == sorted(row["id"] for row in case["uses"][4:])
    assert result["transfer_status"] == "hold"
    case["transfer"]["fixture"] = "missing"
    assert exercise(data)["sector"]["transfer_status"] == "hold"


@pytest.mark.parametrize("state", ["cancelled", "in_transit", "returned", "pending"])
def test_transfer_state_cannot_release_fixture(state):
    data = tools()
    data["tooling"]["transfer"]["state"] = state
    result = exercise(data)["sector"]
    assert result["transfer_status"] == "hold" and result["plan"] == "hold"
    if state == "in_transit":
        assert result["in_transit"] and result["available_cycles"] == 0
        assert all(not row["calendar"]["assignments"] for row in result["options"])


def test_maintenance_cannot_restore_above_rating_and_missing_log_is_visible():
    data = tools()
    case = data["tooling"]
    case["tool"]["events"] = [{"id": "x", "day": 1, "kind": "service", "cycles": 141, "record": "demo"}]
    result = exercise(data)["sector"]
    assert result["cycle_conflicts"] == ["x"] and result["available_cycles"] == 160
    case["tool"]["events"] = []
    case["tool"]["reserved"] = 160
    report = exercise(data)["sector"]
    assert report["available_cycles"] == 0 and report["replacement_promise"] is None
    assert report["cycle_sensitivity"]["rating_only"] == 0


def test_unverified_market_process_and_machine_cannot_borrow_a_sibling_approval():
    data = tools()
    site = data["tooling"]["facility"]
    site.pop("qualified_line")
    assert exercise(data)["sector"]["facility_status"] == "unknown"
    site["qualified_line"] = site["line"]
    site["qualified_site"] = "sister plant"
    assert exercise(data)["sector"]["facility_status"] == "unknown"
    site["qualified_site"] = site["site"]
    site["suspensions"] = [[5, 7]]
    assert exercise(data)["sector"]["facility_status"] == "denied"
    site["scope"] = "finished goods"
    assert exercise(data)["sector"]["facility_status"] != "review"


@pytest.mark.parametrize("change", ["route", "use", "quantity", "currency", "missing cost"])
def test_scope_matching_at_pair_threshold(change):
    data = tools()
    case = data["tooling"]
    bid = case["bid"]
    if change == "route":
        bid["route"] = "unsupported"
    elif change == "use":
        bid["uses"] = ["Unknown"]
    elif change == "quantity":
        bid["min_quantity"] = 181
    elif change == "currency":
        bid["fx"] = None
    else:
        bid["costs"]["freight"] = None
    result = exercise(data)["sector"]
    assert result["converted_bid_cents"] is None and result["plan"] == "hold"


def test_actuals_reconcile_to_source_order_after_duplicate_and_dispute():
    data = preview_body("tooling-actuals")["inputs"]
    rows = data["tooling"]["invoices"]
    original = exercise(data)["sector"]
    assert original["excluded_invoices"] == [{"id": "00020", "reason": "revision differs"}]
    assert original["duplicate_invoices"] == 1
    data["tooling"]["invoices"] = [*reversed(deepcopy(rows))]
    assert exercise(data)["sector"] == original
    data["tooling"]["invoices"] = [{**rows[0], "disputed": True}]
    result = exercise(data)["sector"]
    assert result["invoice_cents"] is None and result["excluded_invoices"][0]["reason"] == "disputed"
    assert result["validation_samples"] == 0 and result["realized_cents"] is None
