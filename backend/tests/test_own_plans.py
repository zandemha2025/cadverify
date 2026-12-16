"""A saved quantity simulation has no implied site, commercial evidence or operational authority."""

import pytest
from pydantic import TypeAdapter, ValidationError
from src.planning.contracts import Create, Preview, QuantityCheck, Revision, Worksheet
from src.planning.evaluate import evaluate
from src.planning.quantities import calculate
from src.planning.samples import inputs_for

STOCK = {"kind": "stock", "on_hand": 12, "reserved": 3, "demand": 15}
PAIRS = {"kind": "pairs", "demand": 101, "yield_percent": 80}


def run(quantity):
    sector = "spares" if quantity["kind"] == "stock" else "tooling"
    preview = Preview.model_validate({"sector": sector, "inputs": {"quantity": quantity}})
    inputs = preview.inputs.model_dump(exclude_unset=True)
    assert inputs == {"quantity": quantity}
    return evaluate(sector, inputs)


@pytest.mark.parametrize(
    "quantity,expected",
    [
        (STOCK, {"available": 9, "gap": 6}),
        ({**STOCK, "reserved": 14}, {"available": -2, "gap": 17}),
        ({**STOCK, "demand": 0}, {"available": 9, "gap": 0}),
        (PAIRS, {"starts": 127, "short_starts": None}),
        ({**PAIRS, "capacity": None}, {"starts": 127, "short_starts": None}),
        ({**PAIRS, "capacity": 0}, {"starts": 127, "short_starts": 127}),
        ({**PAIRS, "capacity": 127}, {"starts": 127, "short_starts": 0}),
    ],
)
def test_only_the_entered_quantity_drives_the_saved_simulation(quantity, expected):
    report = run(quantity)
    quick = calculate(TypeAdapter(QuantityCheck).validate_python(quantity))
    assert report["sector"] == {**quick, "plan": "hold", "scope_eligible": False}
    assert report["sector"]["result"] == expected
    assert report["portfolio"] is None and report["status"] == "hold"
    assert report["blockers"] and report["assumptions"] and report["metrics"]
    assert all(m["value"] is not None or m["reason"] for m in report["metrics"])
    assert {"qualification", "release", "order", "inventory_change", "post_savings"} <= set(report["denied_actions"])
    assert "price" not in report["sector"] and "realized_savings" not in report["sector"]


def test_quantity_scenario_cannot_borrow_a_full_plan_or_attach_its_own_authority():
    for mixed in [
        {"quantity": PAIRS},
        {"quantity": {**STOCK, "usage_id": "another", "usage_version": 1}},
        {"quantity": {**STOCK, "demand": True}},
        {"quantity": {**STOCK, "reserved": "0"}},
        {"quantity": {**STOCK, "supplier_price": 9}},
        {"quantity": {**STOCK, "approved": True}},
        {"quantity": STOCK, "portfolio": inputs_for("spares")["portfolio"]},
        {"quantity": STOCK, **inputs_for("spares")},
    ]:
        with pytest.raises(ValidationError):
            Create.model_validate({"sector": "spares", "title": "Own figures", "inputs": mixed})
    with pytest.raises(ValidationError):
        Worksheet.model_validate({"sector": "spares", "inputs": {"quantity": STOCK}, "table": "plants"})
    with pytest.raises(ValidationError):
        Revision.model_validate({"expected_version": 1, "inputs": {"quantity": STOCK, "sheets": {}}})
    with pytest.raises(ValueError):
        evaluate("tooling", {"quantity": STOCK})


def test_stock_dates_preserve_the_first_shortage_and_only_count_confirmed_receipts():
    rows = [
        {"day": 1, "confirmed_receipts": 0, "additional_demand": 3, "unconfirmed_receipts": 10},
        {"day": 4, "confirmed_receipts": 7, "additional_demand": 2},
        {"day": 11, "confirmed_receipts": 8, "additional_demand": 12},
    ]
    result = run({**STOCK, "demand": 7, "schedule": rows})["sector"]["result"]
    assert result == {
        "available": 9, "gap": 0, "first_shortage_day": 1, "closing_balance": 0,
        "timeline": [
            {"day": 1, "balance": -1, "gap": 1},
            {"day": 4, "balance": 4, "gap": 0},
            {"day": 11, "balance": 0, "gap": 0},
        ],
    }
    current = run({**STOCK, "schedule": [{"day": 1, "confirmed_receipts": 8, "additional_demand": 0}]})
    assert current["sector"]["result"]["first_shortage_day"] == 0
    assert current["sector"]["result"]["closing_balance"] == 2
    enough = run({**STOCK, "on_hand": 100, "schedule": rows})
    assert enough["sector"]["result"]["first_shortage_day"] is None


def test_whole_starts_fit_only_after_setup_and_do_not_change_the_quick_check():
    shift = {"minutes": 400, "setup_minutes": 20, "minutes_per_start": 3}
    plan = {**PAIRS, "shift": shift, "capacity": None}
    assert run(plan)["sector"]["result"] == {"starts": 127, "short_starts": 1, "shift_capacity": 126}
    exact = run({**PAIRS, "shift": {**shift, "minutes": 401}})
    assert exact["sector"]["result"] == {"starts": 127, "short_starts": 0, "shift_capacity": 127}
    blocked = run({**PAIRS, "shift": {**shift, "minutes": 20}})
    assert blocked["sector"]["result"] == {"starts": 127, "short_starts": 127, "shift_capacity": 0}
    closed = run({
        **PAIRS, "shift": {"minutes": 0, "setup_minutes": 0, "minutes_per_start": 1440},
    })
    assert closed["sector"]["result"] == blocked["sector"]["result"]
    with pytest.raises(ValidationError):
        TypeAdapter(QuantityCheck).validate_python(plan)
    for change in (
        {"minutes": 19}, {"minutes": 1441}, {"setup_minutes": -1},
        {"minutes_per_start": 0}, {"minutes_per_start": 1441},
    ):
        with pytest.raises(ValidationError):
            run({**plan, "shift": {**shift, **change}})
    with pytest.raises(ValidationError):
        run({**plan, "capacity": 200})


def test_daily_totals_require_distinct_ordered_dates_and_explicit_whole_piece_counts():
    row = {"day": 5, "confirmed_receipts": 1, "additional_demand": 2}
    for rows in (
        [], [row, row], [row, {**row, "day": 2}], [{"day": 1, "additional_demand": 1}],
        [{**row, "day": 0}], [{**row, "day": 3651}], [{**row, "unconfirmed_receipts": -1}],
        [{**row, "additional_demand": False}], [{**row, "confirmed_receipts": 0.5}],
        [{**row, "day": day} for day in range(1, 367)],
    ):
        with pytest.raises(ValidationError):
            run({**STOCK, "schedule": rows})
