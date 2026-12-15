"""Regression coverage for quantity-matched portfolio annualization."""
from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from src.services import catalog_service as svc
from src.services.catalog_inputs import slim_cost


def _cost_result():
    return {
        "decision": {
            "recommendation": {
                "1": {"process": "fdm", "material": "PLA", "unit_cost_usd": 30.0},
                "100": {"process": "mjf", "material": "PP", "unit_cost_usd": 3.62},
                "1000": {"process": "mjf", "material": "PP", "unit_cost_usd": 3.48},
            },
            "if_redesigned": {"1": None, "100": None, "1000": None},
        },
        "estimates": [
            {"process": "fdm", "quantity": 1, "unit_cost_usd": 30.0, "dfm_ready": True},
            {
                "process": "mjf",
                "quantity": 100,
                "unit_cost_usd": 3.62,
                "dfm_ready": True,
                "confidence": {"validated": False},
            },
            {"process": "mjf", "quantity": 1000, "unit_cost_usd": 3.48, "dfm_ready": True},
        ],
    }


def test_annualization_uses_exact_recommended_quantity_not_qty_one():
    result = svc.annualization_at_quantity(_cost_result(), 100)
    assert result["annualized_unit_cost"] == {
        "usd": 3.62,
        "qty": 100,
        "currency": "USD",
        "process": "mjf",
        "material": "PP",
        "validated": False,
        "basis": "decision.recommendation",
    }
    assert result["annualized_cost_usd"] == 362.0


def test_annualization_withholds_when_declared_volume_has_no_engine_point():
    result = svc.annualization_at_quantity(_cost_result(), 750)
    assert result["annualized_unit_cost"] is None
    assert result["annualized_cost_usd"] is None
    assert "annual_volume 750" in result["annualized_reason"]
    assert "1, 100, 1000" in result["annualized_reason"]


def test_blocked_exact_recommendation_is_not_annualized():
    result_json = _cost_result()
    result_json["decision"]["recommendation"]["100"]["dfm_ready"] = False
    result = svc.annualization_at_quantity(result_json, 100)
    assert result["annualized_cost_usd"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("roots,flat,child,expected,basis", [
    (125, None, "part", 1000, "bom_rollup"),
    (126, None, "part", 1008, "bom_rollup"),
    (125, 55, "part", 1000, "bom_rollup"),
    (None, 50, "part", 50, "declared"),
    (125, 55, "missing", 55, "declared"),
    (None, None, "part", None, "default"),
])
async def test_portfolio_exposes_resolved_demand_even_without_a_price(monkeypatch, roots, flat, child, expected, basis):
    from src.services import bom_service as bom

    context = SimpleNamespace(mesh_hash="mesh", program="Assembly", annual_volume=flat,
                              bom_assembly_key="tree", bom_child_ref=child, bom_roots_per_year=roots)
    edges = [
        {"parent_ref": "root", "child_ref": "left", "qty_per_parent": 2},
        {"parent_ref": "left", "child_ref": "part", "qty_per_parent": 3},
        {"parent_ref": "root", "child_ref": "right", "qty_per_parent": 1},
        {"parent_ref": "right", "child_ref": "part", "qty_per_parent": 2},
    ]
    cost = svc.SourceRef("cost", "part.step", "step", datetime.now(timezone.utc), _cost_result())
    monkeypatch.setattr(svc, "_fold_org_parts", AsyncMock(return_value=([("mesh", None, cost)], False)))
    monkeypatch.setattr(svc.pcsvc, "list_contexts", AsyncMock(return_value=[context]))
    monkeypatch.setattr(bom, "load_org_trees", AsyncMock(return_value={"tree": edges}))
    portfolio = await svc.build_portfolio(None, "org")
    row = portfolio["rows"][0]
    assert row["resolved_annual_volume"] == expected
    assert row["annual_volume_basis"] == basis
    assert row["context"]["annual_volume"] == flat  # preserve the separate fallback
    assert portfolio["summary"]["programs"][0]["declared_volume_parts"] == int(expected is not None)
    if expected == 1000:
        assert row["annualized_unit_cost"]["qty"] == 1000
        assert row["annualized_cost_usd"] == 3480.0
    else:
        assert row["annualized_cost_usd"] is None
        assert row["annualized_unit_cost"] is None


def test_annual_cost_multiplies_the_persisted_rate_before_rounding():
    result = _cost_result()
    point = {"process": "cnc_3axis", "material": "6061", "unit_cost_usd": 7.1636, "dfm_ready": True}
    result["decision"]["recommendation"]["12000"] = point
    result["estimates"].append({**point, "quantity": 12_000})
    annual = svc.annualization_at_quantity(result, 12_000)
    assert annual["annualized_cost_usd"] == 85_963.20
    assert annual["annualized_unit_cost"]["usd"] == 7.1636
    assert annual["annualized_savings_usd"] is None


def _two_routes(usd, alternative, qty):
    now = {"process": "cnc_3axis", "material": "6061", "unit_cost_usd": usd, "dfm_ready": True}
    change = {"process": "casting", "material": "A356", "unit_cost_usd": alternative,
              "caveat": "Needs redesign"}
    return {
        "decision": {"recommendation": {str(qty): now}, "if_redesigned": {str(qty): change}},
        "estimates": [{**now, "quantity": qty}, {**change, "quantity": qty, "dfm_ready": False}],
    }


@pytest.mark.parametrize("current, redesign, quantity, rate, cost, saving", [
    (0.0149, 0.004, 100_000, 0.0109, 1490, 1090),
    (0.004, 0.0039, 100_000, 0.0001, 400, 10),
    (1.005, 0.9949, 1, 0.0101, 1.01, 0.02),
    (1.005, 1.0049, 7, 0.0001, 7.04, 0.01),
    (0.004, 0.0039, 1, 0.0001, 0, 0),
])
def test_annual_costs_use_stored_rates_and_compare_the_two_order_totals(current, redesign, quantity, rate, cost, saving):
    raw = _two_routes(current, redesign, quantity)
    original = deepcopy(raw)
    for result in (raw, slim_cost(raw)):
        summary = svc.derive_savings(result)
        exact = svc.savings_at_quantity(result, quantity)
        for row in (summary, exact):
            assert row["make_now_unit_usd"] == current
            assert row["redesigned_unit_usd"] == redesign
            assert row["save_unit_usd"] == rate
        assert summary["caveat"] == "Needs redesign"
        annual = svc.annualization_at_quantity(result, quantity)
        assert annual["annualized_unit_cost"]["usd"] == current
        assert annual["annualized_cost_usd"] == cost
        assert annual["annualized_savings_usd"] == saving
        assert svc.annualization_at_quantity(result, quantity + 1)["annualized_cost_usd"] is None
    assert raw == original


@pytest.mark.parametrize("bad", [0, -0.001, False, True, float("inf"), float("nan"), "1.00", None])
def test_missing_or_invalid_unit_price_never_becomes_an_annual_saving(bad):
    for now, alt in [(bad, 0.004), (1.005, bad)]:
        result = _two_routes(now, alt, 7)
        assert svc.derive_savings(result) is None
        assert svc.savings_at_quantity(result, 7) is None
        annual = svc.annualization_at_quantity(result, 7)
        assert annual["annualized_savings_usd"] is None
        assert annual["annualized_cost_usd"] == (7.04 if now == 1.005 else None)


def _job_shop():
    report = _two_routes(26.17, 0.004, 100_000)
    report["estimates"][0]["confidence"] = {"validated": True}
    decision = report["decision"]
    decision.update(make_now_process="cnc_3axis", make_now_material="6061")
    machine = decision["recommendation"]["100000"]
    offer = {**machine, "unit_cost_usd": 19.7301}
    decision["recommendation"]["100000"] = {**offer, "same_process_outside": True, "in_house": False}
    decision["options"] = {
        "100000": {"pick": "outside", "outside": {**offer, "same_process": True}, "in_house": machine},
    }
    return report


def test_selected_shop_keeps_its_own_rate_and_never_the_buyers_confidence():
    report = _job_shop()
    for data in (report, slim_cost(report)):
        annual = svc.annualization_at_quantity(data, 100_000)
        basis = annual["annualized_unit_cost"]
        assert (basis["usd"], basis["validated"]) == (19.7301, False)
        assert annual["annualized_cost_usd"] == 1_973_010
        assert svc.make_now_estimate(data)["unit_cost_usd"] == basis["usd"]


@pytest.mark.parametrize("conflict", [
    {"unit_cost_usd": 19.73}, {"material": "7075"}, {"process": "cnc_5axis"},
    {"dfm_ready": False}, {"same_process": False}, {"quantity": 1},
])
def test_conflicting_outside_option_cannot_price_the_parts_list_or_annual_cost(conflict):
    report = _job_shop()
    report["decision"]["options"]["100000"]["outside"].update(conflict)
    original = deepcopy(report)
    for data in (report, slim_cost(report)):
        assert svc.recommendation_basis_at_quantity(data, 100_000) is None
        assert svc.make_now_estimate(data) is None
        assert svc.derive_savings(data) is None
        assert svc.route_at_quantity(data, 100_000) is None
    assert report == original


def test_the_grade_at_this_quantity_owns_the_confidence_rating():
    report = _two_routes(1.005, 0.9949, 7)
    now = report["estimates"][0]
    report["estimates"].insert(0, {**now, "material": "7075", "confidence": {"validated": True}})
    for data in (report, slim_cost(report)):
        assert svc.recommendation_basis_at_quantity(data, 7)["validated"] is False
    now["confidence"] = {"validated": True}
    for data in (report, slim_cost(report)):
        assert svc.recommendation_basis_at_quantity(data, 7)["validated"] is True


@pytest.mark.parametrize("changed", [
    {"unit_cost_usd": 1.0049}, {"material": "7075"}, {"dfm_ready": False}, {"dfm_verdict": "fail"},
])
def test_estimate_that_disagrees_with_the_pick_cannot_set_annual_cost(changed):
    report = _two_routes(1.005, 0.9949, 7)
    report["estimates"][0].update(changed, confidence={"validated": True})
    for data in (report, slim_cost(report)):
        assert svc.recommendation_basis_at_quantity(data, 7) is None
        assert svc.derive_savings(data) is None


def test_ambiguous_rows_do_not_supply_a_confidence_claim():
    report = _two_routes(1.005, 0.9949, 7)
    report["estimates"].append({**report["estimates"][0], "confidence": {"validated": True}})
    for data in (report, slim_cost(report)):
        assert svc.recommendation_basis_at_quantity(data, 7) is None


def test_older_saved_recommendation_without_an_estimate_is_unvalidated():
    report = _two_routes(1.005, 0.9949, 7)
    del report["estimates"]
    for data in (report, slim_cost(report)):
        basis = svc.recommendation_basis_at_quantity(data, 7)
        assert basis["usd"] == 1.005 and basis["validated"] is False


@pytest.mark.parametrize("changed", [{"quantity": 1}, {"in_house": True}, {"dfm_verdict": "fail"}])
def test_conflicting_shop_recommendation_is_held_across_catalog_views(changed):
    report = _job_shop()
    report["decision"]["recommendation"]["100000"].update(changed)
    for data in (report, slim_cost(report)):
        assert svc.make_now_estimate(data) is None
        assert svc.route_at_quantity(data, 100_000) is None
        assert svc.annualization_at_quantity(data, 100_000)["annualized_cost_usd"] is None
