"""One controlled change at a time in a fictional returned-order ledger."""

import csv
import hashlib
import io

import pytest
from src.planning.assumptions import require_confirmations
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.pilot import FIELDS, score
from src.planning.tooling import needs_tooling_review


def forecast(route="refurbish"):
    inputs = preview_body("tooling-actuals")["inputs"]
    inputs["tooling"].update(invoices=[], estimate_route=route)
    inputs["tooling"]["options"].reverse()
    return inputs


def invoice(**changes):
    row = dict(
        zip(
            FIELDS,
            [
                "00019",
                "00042",
                "CASE",
                "1",
                "Y",
                "TOOL-8",
                "B",
                "USD",
                "MES-1",
                "Q-1",
                "2026-05-12T00:00:00Z",
                "2026-05-09T12:00:00Z",
                "2026-05-09T11:30:00-01:00",
                "2026-05-10T23:59:00Z",
                "2026-05-11T00:00:00Z",
                "2026-05-11T11:00:00Z",
                "180",
                "2",
                "3",
                "11",
                "13",
                "5",
                "271.80",
                "paid",
            ],
            strict=True,
        )
    )
    return {**row, **changes}


def document(*rows):
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, fieldnames=FIELDS)
    writer.writeheader()
    writer.writerows(rows)
    content = stream.getvalue()
    return {"file_sha256": hashlib.sha256(content.encode()).hexdigest(), "csv": content}


def compare(*rows, route="refurbish"):
    inputs = forecast(route)
    frozen = evaluate("tooling", inputs)["sector"]
    inputs["returns"] = {**document(*rows), "version": 1, "scenario_id": "CASE", "result_sha256": "a" * 64}
    return score(inputs, frozen, None)


def test_reordered_route_is_not_the_forecast_and_replay_never_counts_twice():
    paid = invoice()
    mismatch = invoice(invoice="00020", revision="A")
    result = compare(paid, paid, mismatch)
    other = compare(mismatch, paid, paid)
    assert result.pop("file_sha256") != other.pop("file_sha256")
    assert result == other
    assert result["matched"] == ["00019"] and result["duplicates"] == 1
    assert len(result["matched"]) + result["duplicates"] + result["excluded_rows"] == result["rows"]
    assert result["excluded"] == [{"invoice": "00020", "reason": "Different revision"}]
    assert (result["estimate_cents"], result["invoice_cents"], result["target_gap_cents"]) == (
        27000,
        27180,
        180,
    )
    assert result["error_cents_per_pair"] == "1.0000"
    assert result["late_starts"] == result["late_shipments"] == 1
    assert (result["discarded_cycles"], result["rejected_left"], result["rejected_right"]) == (5, 2, 3)
    assert result["realized_cents"] is None and result["validation_samples"] == result["external_writes"] == 0
    assert compare(paid)["reconciled"] and not result["reconciled"]


@pytest.mark.parametrize(
    "change",
    [
        {"order_line": "42"},
        {"invoice": "00019", "status": "disputed"},
        {"status": "cancelled"},
        {"accepted_pairs": "181"},
        {"accepted_pairs": "0"},
        {"rework_minutes": ""},
        {"site": "X"},
        {"use_version": "2"},
        {"use_id": "other"},
        {"currency": "EUR"},
        {"fixture": "TOOL-7"},
        {"inspection_ref": ""},
        {"production_ref": ""},
        {"received_at": "2026-05-09T00:00:00Z"},
    ],
)
def test_quarantine_does_not_change_the_denominator(change):
    result = compare(invoice(**change))
    assert len(result["excluded"]) == 1 and result["matched"] == []
    assert result["accepted_pairs"] == 0 and result["invoice_cents"] is result["error_cents"] is None


def test_complete_return_measures_forecast_error_while_missing_target_holds_plan():
    inputs = forecast()
    inputs["tooling"]["target_cents_per_pair"] = None
    frozen = evaluate("tooling", inputs)["sector"]
    inputs["returns"] = {
        **document(invoice()),
        "version": 1,
        "scenario_id": "CASE",
        "result_sha256": "a" * 64,
    }

    result = evaluate("tooling", inputs, frozen=frozen)
    returned = result["sector"]["returned"]
    assert (returned["estimate_cents"], returned["invoice_cents"]) == (27000, 27180)
    assert returned["target_gap_cents"] is None
    assert returned["error_cents"] == 180 and returned["error_cents_per_pair"] == "1.0000"
    assert returned["reconciled"]
    assert result["status"] == "hold"
    assert {row["code"] for row in result["blockers"]} == {"cost"}


def test_no_price_partial_and_conflicts_are_distinct():
    unpaid = compare(invoice(final_cost=""))
    assert (
        unpaid["accepted_pairs"] == 180
        and unpaid["invoice_cents"] is None
        and unpaid["unpriced"] == ["00019"]
    )
    blank = compare(invoice(), route="outsource")
    assert blank["estimate_cents"] is blank["error_cents"] is None and blank["invoice_cents"] == 27180
    assert blank["target_gap_cents"] == 180
    half = invoice(accepted_pairs="90", final_cost="135.00")
    assert compare(half)["error_cents"] is None
    split = invoice(
        invoice="00020",
        production_ref="MES-2",
        inspection_ref="Q-2",
        accepted_pairs="90",
        final_cost="135.01",
    )
    result = compare(half, split)
    assert result["invoice_cents"] == 27001 and result["error_cents_per_pair"] == "0.0056"
    for replacement in ({"invoice": "00019"}, {"inspection_ref": "Q-1"}, {"production_ref": "MES-1"}):
        conflict = compare(half, {**split, **replacement})
        assert not conflict["matched"] and conflict["excluded"]


@pytest.mark.parametrize(
    "data",
    [
        {"invoice": "=1+1"},
        {"order_line": "\t2"},
        {"final_cost": "4.321"},
        {"accepted_pairs": "10.5"},
        {"event_at": "tomorrow"},
        {"status": "assumed"},
    ],
)
def test_reject_malformed_rows(data):
    with pytest.raises(ValueError):
        compare(invoice(**data))


def test_illustrative_overrun_is_bound_to_route_not_array_position():
    case = preview_body("tooling-actuals")
    case["inputs"]["tooling"]["options"].reverse()
    assert evaluate(**case)["sector"]["error_each_cents"] == 1


def _invoice_result(body):
    inputs = Preview.model_validate(body).inputs.model_dump(exclude_unset=True)
    require_confirmations(inputs)
    return evaluate("tooling", inputs)["sector"]


@pytest.mark.parametrize("blank", [False, True])
def test_multi_option_invoices_need_a_route_before_comparing_cost_per_pair(blank):
    body = preview_body("tooling-actuals")
    case = body["inputs"]["tooling"]

    priced = _invoice_result(body)
    assert not needs_tooling_review(case, priced)
    if blank:
        case["invoice_route"] = None
    else:
        del case["invoice_route"]
    assert needs_tooling_review(case, priced)
    assert needs_tooling_review(case, {**priced, "error_each_cents": 0})
    for _ in range(len(case["options"])):
        held = _invoice_result(body)
        assert held["error_each_cents"] is None
        assert "invoice comparison route" in held["invoice_comparison_hold"]
        assert held["invoice_cents"] == 27180 and held["accepted_actual"] == 180
        assert held["target_gap_cents"] == 180 and held["validation_samples"] == 0
        assert held["realized_cents"] is None and not needs_tooling_review(case, held)
        case["options"].append(case["options"].pop(0))
    case["options"].reverse()
    case["invoice_route"] = "refurbish"
    restored = _invoice_result(body)
    assert restored["error_each_cents"] == 1 and "invoice_comparison_hold" not in restored
    case["invoice_route"] = "replace"
    assert _invoice_result(body)["error_each_cents"] == pytest.approx((27180 - 49080) / 180)
    case["invoice_route"] = "outsource"
    assert _invoice_result(body)["error_each_cents"] is None
    case["options"] = [row for row in case["options"] if row["action"] == "refurbish"]
    del case["invoice_route"]
    assert _invoice_result(body)["error_each_cents"] == 1


@pytest.mark.parametrize("blank", [False, True])
def test_invoice_observations_distinguish_missing_measurements_from_measured_zero(blank):
    body = preview_body("tooling-actuals")
    case = body["inputs"]["tooling"]
    row, _, excluded = case["invoices"]
    fields = ("rejected_left", "rework_min", "downtime_min", "scrap", "shipped", "actual_start")
    counts = ("rework_minutes", "downtime_minutes", "discarded_cycles", "late_shipments", "late_starts")
    for key in fields:
        row[key] = 0
        del excluded[key]
    case["invoices"] = [row, row, excluded]
    measured = _invoice_result(body)
    assert measured["rejected_pieces"] == {"L": 0, "R": 3}
    assert all(measured[key] == 0 for key in counts) and not needs_tooling_review(case, measured)
    for key in fields:
        if blank:
            row[key] = None
        else:
            del row[key]
    unknown = _invoice_result(body)
    assert unknown["rejected_pieces"] == {"L": None, "R": 3}
    assert all(unknown[key] is None for key in counts)
    assert unknown["invoice_cents"] == 27180 and unknown["error_each_cents"] == 1
    assert not needs_tooling_review(case, unknown) and needs_tooling_review(case, measured)
    assert needs_tooling_review(case, {**unknown, "late_starts": 0})
    assert needs_tooling_review(case, {**unknown, "rejected_pieces": {"L": 0, "R": 3}})


def test_missing_observations_withhold_partial_totals_only_across_matched_rows():
    body = preview_body("tooling-actuals")
    case = body["inputs"]["tooling"]
    first, _, excluded = case["invoices"]
    first.update(accepted=90, cents=13590)
    second = {**first, "id": "00021"}
    for key in ("rejected_right", "due", "scheduled_start", "rework_min"):
        del second[key]
    case["invoices"] = [second, first, first, excluded]
    result = _invoice_result(body)
    assert result["matched_count"] == 2 and result["rejected_pieces"] == {"L": 4, "R": None}
    assert result["late_shipments"] is result["late_starts"] is result["rework_minutes"] is None
    assert result["downtime_minutes"] == 26 and result["error_each_cents"] == 1
    assert not needs_tooling_review(case, result)
    case["invoices"].reverse()
    assert _invoice_result(body) == result
    case["invoices"] = [excluded]
    no_match = _invoice_result(body)
    assert no_match["matched_count"] == 0 and no_match["rejected_pieces"] == {"L": None, "R": None}
    assert no_match["late_shipments"] is no_match["rework_minutes"] is None
    assert not needs_tooling_review(case, no_match)


def test_missing_and_conflicting_records_cannot_count_against_an_order():
    for key in ("inspection_ref", "production_ref"):
        duplicate = invoice(invoice="00020", **{key: "other"})
        assert not compare(invoice(), duplicate)["matched"]
    for count in (0, 1001):
        with pytest.raises(ValueError, match="1,000|at least one"):
            compare(*([invoice()] * count))
