"""The submitted cash alternatives and supplier spend need distinct, explicit bases."""

from copy import deepcopy

import pytest
from src.planning.assumptions import confirmation_gaps, require_confirmations
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.portfolio import needs_recalculation
from src.planning.samples import inputs_for


def run(inputs):
    parsed = Preview.model_validate({"sector": "tooling", "inputs": inputs})
    data = parsed.inputs.model_dump(exclude_unset=True)
    require_confirmations(data)
    return evaluate("tooling", data)


def investment():
    inputs = inputs_for("tooling")
    cash = inputs["portfolio"]["cash"]
    cash.update(selected=cash["candidates"][0]["id"], horizon_years=4, discount_bps=0)
    return inputs


def test_untyped_route_cannot_discard_expenses_and_turn_a_loss_into_a_payback():
    inputs = investment()
    first, second = inputs["portfolio"]["cash"]["candidates"]
    old = run(inputs)
    assert old["portfolio"]["payback_years"] == 3 and old["portfolio"]["npv_cents"] == 20000
    first.update(
        annual_extras={"maintenance": 0, "staffing": 30000, "energy": 0, "ramp": 0, "floor": 0, "lost_use": 0},
        initial_extras={"installation": 0, "training": 0, "working_capital": 0, "purchase": 50000},
    )
    with pytest.raises(ValueError, match="route type"):
        run(inputs)
    assert "portfolio" in confirmation_gaps(inputs)
    assert needs_recalculation(inputs, old)
    replay = evaluate("tooling", inputs)["portfolio"]
    assert replay["annual_net_cents"] is None and replay["npv_cents"] is None
    assert "route type" in replay["cash_hold"]
    first["kind"], second["kind"] = "acquisition", "alternate"
    corrected = run(inputs)["portfolio"]
    assert corrected["annual_net_cents"] == -10000
    assert corrected["initial_cents"] == 110000
    assert corrected["npv_cents"] == -150000 and corrected["payback_status"] == "none"


@pytest.mark.parametrize("field", ["annual_extras", "initial_extras"])
def test_unknown_route_fee_requires_a_route_type_even_on_an_unselected_candidate(field):
    inputs = investment()
    alternative = inputs["portfolio"]["cash"]["candidates"][1]
    alternative[field] = {}
    assert run(inputs)["portfolio"]["payback_years"] == 3
    alternative[field] = {"unpriced": None}
    with pytest.raises(ValueError, match="route type"):
        run(inputs)


@pytest.mark.parametrize("omitted", [True, False])
def test_missing_cash_currency_withholds_only_investments_and_marks_old_results(omitted):
    inputs = investment()
    old = run(inputs)
    preserved = deepcopy(old)
    case = inputs["portfolio"]
    if omitted:
        del case["finance_currency"]
    else:
        case["finance_currency"] = None
    report = run(inputs)
    p = report["portfolio"]
    assert p["finance"]["addressable_cents"] == 10000
    assert p["finance"]["opportunity_cents"] is None
    assert p["finance"]["cash_currency"] is None
    assert p["allocations"] == old["portfolio"]["allocations"]
    assert "currency" in p["cash_hold"]
    for row in [p, *p["capital_options"]]:
        assert row["annual_gross_cents"] is row["annual_outlay_cents"] is row["annual_net_cents"] is None
        assert row["initial_cents"] is row["npv_cents"] is row["payback_years"] is None
        assert row["payback_status"] == "unknown" and row["discounted_schedule"] == []
    assert any(b["message"] == p["cash_hold"] for b in report["blockers"])
    assert needs_recalculation(inputs, old) and old == preserved
    assert not needs_recalculation(inputs, report)
    case["finance_currency"] = "USD"
    assert run(inputs) == preserved


@pytest.mark.parametrize("omitted", [True, False])
def test_unknown_spend_currency_withholds_shares_not_demand_or_capacity(omitted):
    inputs = investment()
    case = inputs["portfolio"]
    left, right = case["suppliers"]
    right["parent"] = "Other"
    prior = run(inputs)
    assert prior["portfolio"]["parent_hhi"] == 0.52
    for row, key in ((case, "finance_currency"), (left, "currency"), (right, "currency")):
        if omitted:
            del row[key]
        else:
            row[key] = None
    result = run(inputs)
    p = result["portfolio"]
    assert p["parent_hhi"] is None and p["finance"]["addressable_cents"] is None
    metric = next(row for row in result["metrics"] if row["label"] == "Parent concentration")
    assert metric["value"] is None and metric["reason"] == "No shared currency."
    assert len(p["finance"]["suppliers"]) == 2 and all(r["reason"] for r in p["finance"]["suppliers"])
    for dimension, group in p["exposure"].items():
        assert group["spend"] == {"denominator": None, "unknown_rows": 2, "shares": {}, "top": None, "hhi": None}
        for basis in ("demand", "capacity"):
            assert group[basis] == prior["portfolio"]["exposure"][dimension][basis]
    assert needs_recalculation(inputs, prior)
    assert not needs_recalculation(inputs, result)
    # Supplier rows carry their own currency. An unrelated cash case need not be present.
    case.pop("cash")
    assert needs_recalculation(inputs, prior)
    assert not needs_recalculation(inputs, run(inputs))
    left["currency"] = right["currency"] = "SAR"
    report = run(inputs)["portfolio"]
    assert report["parent_hhi"] == 0.52 and report["finance"]["currency"] == "SAR"
    assert report["finance"]["addressable_cents"] == 10000
    assert not report.get("cash_hold")


def test_legacy_carrying_cost_requires_the_ownership_basis_even_when_zero():
    inputs = inputs_for("spares")
    report = evaluate("spares", inputs)
    result = report["sector"]
    result.pop("carrying_basis", None)
    result["carrying_cents"] = None
    assert not needs_recalculation(inputs, report)
    result["carrying_cents"] = 0
    assert needs_recalculation(inputs, report)
    result["carrying_basis"] = "owned-stock-v1"
    assert not needs_recalculation(inputs, report)
