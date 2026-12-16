"""Preserve a costed route's basis through comparison and buyer and supplier outputs."""
import csv
import io
from types import SimpleNamespace

import pytest

from src.costing.cost_model import cost_breakdown
from src.costing.decision import make_vs_buy
from src.costing.rates import COSTED_PROCESSES, build_rate_card
from src.costing.routing import select_material
from src.services import accuracy_service, cost_decision_service, outbound, rfq_package_service
from tests.test_process_cost_new import _drivers


COSTED_ROUTES = sorted(COSTED_PROCESSES, key=lambda p: p.value)


@pytest.mark.parametrize("process", COSTED_ROUTES)
def test_each_process_has_verifiable_operations_and_rejects_one_missing_line(process):
    from src.costing.route_scope import missing_operations

    rates = build_rate_card()
    material, family = next((m, cls) for cls in ("aluminum", "steel", "polymer", "stainless", "titanium")
                            if (m := select_material(process, cls, rates)))
    for quantity in (10, 20):
        est = cost_breakdown(process, _drivers(), material, family, quantity, rates, "US")
        coverage = est.operation_scope
        assert coverage["material_class"] == family and coverage["grade"] == material.name
        assert len(coverage["rate_sha256"]) == 64 and "machine_envelope" in coverage
        assert coverage["sources"]["feature"] == "measured" and coverage["sources"]["grade"] == "reference"
        assert "machine" in coverage["required"] and "amortized_fixed" in coverage["included"]
        assert est.route_complete is (not est.missing_operations)
        assert est.unit_cost_usd == pytest.approx(sum(est.line_items.values()), abs=1e-4)
        without_machine = {k: v for k, v in est.line_items.items() if k != "machine"}
        assert "machine" in missing_operations(coverage, without_machine)
        if est.finish_excluded:
            assert coverage["output"] == "near_net_blank" and "finish_machining" in est.missing_operations


def test_incomplete_route_never_wins_or_supplies_a_finished_export_price():
    partial = dict(process="cnc_3axis", quantity=250, material="Aluminum", unit_cost_usd=1.25,
                   line_items={"machine": 1.25}, variable_cost_usd=1.25, fixed_cost_usd=0,
                   dfm_ready=True, dfm_verdict="pass", dfm_blockers=[],
                   missing_operations=["inspection"], route_complete=False)
    good = {**partial, "process": "cnc_5axis", "unit_cost_usd": 7, "line_items": {"machine": 7},
            "variable_cost_usd": 7, "missing_operations": [], "route_complete": True}
    lookup = {(e["process"], 250): SimpleNamespace(**e) for e in (partial, good)}
    decision = make_vs_buy(lookup, [250], {})
    assert decision is not None
    assert decision.recommendation[250]["process"] == "cnc_5axis"
    result = {"estimates": [partial, good], "decision": {"recommendation": {
        "250": {"process": "cnc_3axis", "unit_cost_usd": 1.25, "quantity": 250}}}}
    assert rfq_package_service._estimate_at(result, 250) is None
    assert accuracy_service.estimate_at(result, "cnc_3axis", 250) is None
    exported = cost_decision_service.build_estimates_csv(result)
    first, second = list(csv.DictReader(io.StringIO(exported)))
    assert first["unit_cost_usd"] == "" and "inspection" in first["missing_operations"]
    assert second["unit_cost_usd"] == "7"
    copy = outbound.cost_record(result)
    assert [row["process"] for row in copy["estimates"]] == ["cnc_5axis"]
    assert copy["decision"]["recommendation"]["250"]["process"] == "cnc_5axis"


def test_cnc_setup_is_allocated_once_at_each_lot_and_declarations_require_a_line():
    from src.analysis.models import ProcessType
    from src.costing.route_scope import mark

    rates = build_rate_card()
    process = ProcessType.CNC_3AXIS
    material = select_material(process, "aluminum", rates)
    small, large = [cost_breakdown(process, _drivers(), material, "aluminum", q, rates, "US") for q in (10, 20)]
    for name in ("amortized_fixed", "nre"):
        assert small.line_items[name] * 10 == pytest.approx(large.line_items[name] * 20)
    assert small.line_items["machine"] == large.line_items["machine"]
    mark(small, ["spec_fai_as9102"])
    assert small.route_complete is False and small.missing_operations == ["spec_fai_as9102"]
    small.line_items["spec_fai_as9102"] = 12.50
    mark(small)
    assert small.route_complete is True and not small.missing_operations


def test_quarantined_recommendation_is_hidden_from_pdf_catalog_and_buyer():
    from src.costing.route_scope import exportable
    from src.services.catalog_service import route_at_quantity

    row = {"process": "forging", "quantity": 250, "unit_cost_usd": 3, "finish_machining_excluded": {"once_usd": 88}}
    source = {"estimates": [row], "decision": {"recommendation": {"250": {"process": "forging", "unit_cost_usd": 3}}}}
    result = exportable(source)
    assert not result["estimates"] and result["decision"] is None
    assert result["incomplete_routes"][0]["missing_operations"] == ["finish_machining"]
    assert route_at_quantity(source, 250) is None
    assert source["estimates"] == [row]


def test_stale_complete_flag_cannot_reinstate_missing_lines_or_fall_back_to_another_lot():
    from src.costing.route_scope import complete, exportable
    from src.services import catalog_inputs, catalog_run_service, catalog_service

    stale = {"process": "cnc_3axis", "quantity": 25, "unit_cost_usd": 10,
             "route_complete": True, "missing_operations": [],
             "operation_scope": {"required": ["machine", "setup"]}, "line_items": {"machine": 10}}
    other = {**stale, "quantity": 100, "unit_cost_usd": 11, "line_items": {"machine": 10, "setup": 1}}
    source = {"estimates": [other, stale], "quantities": [25, 100], "decision": {"make_now_process": "cnc_3axis",
              "recommendation": {"25": {"process": "cnc_3axis", "unit_cost_usd": 10}}}}
    assert not complete(stale) and complete(other)
    assert exportable(source)["incomplete_routes"][0]["missing_operations"] == ["setup"]
    for result in (source, catalog_inputs.slim_cost(source)):
        assert catalog_service.make_now_estimate(result, at_opening_qty=True, declared=25) is None
        assert catalog_run_service._estimate(result, "cnc_3axis", 25) is None
        assert catalog_service.route_at_quantity(result, 25) is None
    last = list(csv.DictReader(io.StringIO(cost_decision_service.build_estimates_csv(source))))[-1]
    assert last["unit_cost_usd"] == "" and last["route_complete"] == "False" and last["missing_operations"] == "setup"


def test_priced_process_still_requires_operations_when_stored_register_is_incomplete():
    from src.costing.route_scope import complete

    fields = ["machine", "material", "labor", "amortized_fixed", "tooling"]
    scope = dict(output="finished_part", required=fields, included=fields, rate_sha256="f" * 64)
    result = dict(process="injection_molding", operation_scope=scope, line_items=dict.fromkeys(fields, 4.5))
    assert complete(result)
    lost = dict(result, operation_scope=dict(scope, required=fields[:-1], included=fields[:-1]),
                line_items=dict.fromkeys(fields[:-1], 4.5))
    assert not complete(lost)

    from src.costing.price_scope import saved_detail
    original = {"estimates": [{**lost, "quantity": 40, "route_complete": True, "missing_operations": []}]}
    opened = saved_detail(original)["estimates"][0]
    assert opened["route_complete"] is False and opened["missing_operations"] == ["tooling"]
    assert original["estimates"][0]["route_complete"] and not original["estimates"][0]["missing_operations"]
    assert not complete(dict(result, operation_scope=dict(scope, output="near_net_blank")))


@pytest.mark.parametrize("tolerance,expected_once", [("standard", 157.50), ("tight", 201.25)])
def test_slot_preview_keeps_both_setups_and_inspections_at_every_quantity(tolerance, expected_once):
    from src.costing import EstimateOptions, estimate_decision
    from src.costing.quantity_model import unit_cost_at

    from tests.test_mechanical_disconnects import _analyze, _undercut_block

    result, mesh, _, features = _analyze(_undercut_block())
    options = EstimateOptions(
        quantities=[1, 25, 100, 1000], material_class="aluminum", tolerance_class=tolerance,
    )
    report = estimate_decision(result, mesh, features, options)
    rows = [e for e in report.estimates if e["process"] == "cnc_3axis"]
    assert len(rows) == 4
    for row in rows:
        q = row["quantity"]
        assert unit_cost_at(rows[0], q) == pytest.approx(row["unit_cost_usd"], abs=0.0051)
        # Two setups of 45 min, two first-article checks of 30 min and one 2 h program.
        # Tight tolerance adds 50% to setup and inspection. Programming stays the same.
        assert row["fixed_cost_usd"] == row["qty_model"]["once_usd"] == expected_once
        assert row["line_items"]["amortized_fixed"] == pytest.approx(52.50 / q, abs=0.00005)
        assert row["line_items"]["nre"] == pytest.approx(70 / q, abs=0.00005)


def test_turning_the_part_over_does_not_create_a_second_outside_finishing_order():
    from src.analysis.models import ProcessType
    from src.costing.quantity_model import model_at

    process = ProcessType.CNC_3AXIS
    rates = build_rate_card({"finish_lot_charge.CNC_3AXIS": 150, "finish_per_part.CNC_3AXIS": 4})
    material = select_material(process, "aluminum", rates)
    for setups in (1, 2):
        estimate = cost_breakdown(
            process, _drivers(), material, "aluminum", 25, rates, "US", n_setups_override=setups,
        )
        assert estimate.line_items["finishing"] == 150 / 25 + 4
        assert estimate.qty_model is not None
        assert model_at(estimate.qty_model, 25) == pytest.approx(estimate.unit_cost_usd, abs=0.0005)


def test_setup_basis_records_model_inputs_and_retains_required_shop_work(monkeypatch):
    from src.analysis.models import ProcessType
    from src.costing.route_scope import omissions

    process = ProcessType.CNC_3AXIS
    rates = build_rate_card({"setup_hr.CNC_3AXIS": 1.25, "finish_lot_charge.CNC_3AXIS": 50})
    material = select_material(process, "aluminum", rates)

    def slot():
        return cost_breakdown(
            process, _drivers(), material, "aluminum", 10, rates, "US", n_setups_override=2,
        )

    est = slot()
    scope = est.operation_scope
    for key in ("nre", "inspection", "finishing", "consumables"):
        damaged = {k: v for k, v in est.line_items.items() if k != key}
        assert omissions(dict(vars(est), line_items=damaged)) == [key]
    assert scope["setup"] == {"count": 2, "setup_hr": 1.25, "fai_hr": 0.5, "nre_hr": 2.0}
    assert scope["sources"]["setup_count"] == "inferred"
    assert scope["sources"]["setup_hr"] == "declared"
    assert scope["sources"]["nre_hr"] == scope["sources"]["fai_hr"] == "reference"

    monkeypatch.setenv("CADVERIFY_CNC_NRE", "0")
    disabled = slot().operation_scope
    assert disabled["sources"]["nre_hr"] == disabled["sources"]["fai_hr"] == "missing"
    assert disabled["setup"]["nre_hr"] is None and disabled["setup"]["fai_hr"] is None
    assert {"nre", "inspection"}.isdisjoint(disabled["required"])
