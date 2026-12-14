"""Inventory value follows custody while the shortage simulation uses free stock."""

from copy import deepcopy

import pytest
from src.planning.assumptions import require_confirmations
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.portfolio import needs_recalculation
from src.planning.samples import inputs_for


def simulate(moves=(), **stock):
    data = inputs_for("spares")
    case = data["spares"]
    case["stock"].update(
        {
            "on_hand": 10,
            "reserved": 0,
            "horizon_day": 365,
            "minimum": 1,
            "carrying_bps": 1000,
            "unit_value_cents": 1000,
            **stock,
        }
    )
    case["movements"] = [{"confirmed": True, **move} for move in moves]
    plan = Preview.model_validate({"sector": "spares", "inputs": data})
    inputs = plan.inputs.model_dump(exclude_unset=True)
    require_confirmations(inputs)
    return inputs, evaluate("spares", inputs)


@pytest.mark.parametrize("stock", [{"reserved": 10}, {"quarantined": 10}, {"reserved": 7, "quarantined": 3}])
def test_owned_pieces_still_cost_money_when_none_are_available(stock):
    baseline = simulate()[1]["sector"]
    result = simulate(**stock)[1]["sector"]
    assert baseline["reconciled"] and result["reconciled"]
    assert result["end_balance"] == 0 and result["shortage_days"] == 365
    assert result["carrying_cents"] == baseline["carrying_cents"] == 1000
    assert result["carrying_piece_days"] == 3650
    assert result["end_owned"] == 10


@pytest.mark.parametrize("kind", ["reservation", "backorder"])
def test_a_reserved_issue_and_reversal_change_only_the_value_balance(kind):
    hold = {"id": "hold", "kind": kind, "day": 0, "quantity": -6}
    issue = {"id": "ship", "kind": "issue", "consumes": "hold", "day": 10, "quantity": -4}
    cancel = {"id": "undo", "kind": "reversal", "reverses": "ship", "day": 110, "quantity": 4}
    release = {"id": "free", "kind": "reversal", "reverses": "hold", "day": 210, "quantity": 6}
    result = simulate([release, issue, hold, cancel, deepcopy(hold)])[1]["sector"]
    assert [row["balance"] for row in result["timeline"]] == [4, 4, 4, 10, 10]
    assert result["carrying_cents"] == 890  # Four pieces leave for exactly 100 days.
    assert [row["owned"] for row in result["timeline"]] == [10, 6, 10, 10, 10]
    assert result["carrying_piece_days"] == 3250
    assert result["end_owned"] == 10


def test_ordinary_receipts_issues_returns_and_reversals_apply_once():
    result = simulate(
        [
            {"id": "ship", "kind": "issue", "day": 5, "quantity": -5},
            {"id": "return", "kind": "return", "day": 10, "quantity": 5},
            {"id": "buy", "kind": "receipt", "day": 10, "quantity": 6},
            {"id": "undo", "kind": "reversal", "reverses": "buy", "day": 15, "quantity": -6},
        ],
        reserved=2,
    )[1]["sector"]
    assert result["end_balance"] == 8 and result["carrying_cents"] == 1001
    assert result["carrying_piece_days"] == 3655
    assert simulate(reserved=10, carrying_bps=0)[1]["sector"]["carrying_cents"] == 0


@pytest.mark.parametrize(
    "moves,stock",
    [
        (
            [
                {"id": "excess", "kind": "issue", "day": 3, "quantity": -11},
                {"id": "restore", "kind": "receipt", "day": 4, "quantity": 11},
            ],
            {},
        ),
        ([{"id": "obsolete", "kind": "obsolete", "day": 100, "quantity": -1}], {}),
        ([], {"expiry_day": 100, "expired_units": 2}),
    ],
)
def test_unconfirmed_value_never_turns_into_a_saving(moves, stock):
    result = simulate(moves, **stock)[1]["sector"]
    assert result["carrying_cents"] is None
    assert result["carrying_piece_days"] is None
    assert result["carrying_hold"]
    assert result["stock_change_authorized"] is False


def test_unreconciled_and_older_reports_never_offer_an_unverified_carrying_cost():
    result = simulate(missing_periods=["first week"])[1]["sector"]
    assert not result["reconciled"] and result["carrying_cents"] is None
    inputs, report = simulate(reserved=10)
    assert not needs_recalculation(inputs, report)
    earlier = deepcopy(report)
    earlier["sector"].pop("carrying_basis", None)
    earlier["sector"]["carrying_cents"] = 0
    assert needs_recalculation(inputs, earlier)
    assert report["sector"]["carrying_cents"] == 1000


@pytest.mark.parametrize(
    "stock",
    [
        {"on_hand": 100_000_000, "horizon_day": 100_000_000},
        {"on_hand": 100_000_000, "horizon_day": 365, "unit_value_cents": 1_000_000_000_000},
    ],
)
def test_large_values_cannot_silently_lose_pieces_or_cents_in_the_browser(stock):
    result = simulate(**stock)[1]["sector"]
    assert result["carrying_cents"] is None and result["carrying_piece_days"] is None
    assert "precision" in result["carrying_hold"]
