"""The supplied examples can be explored without a bidder. Unknown charges remain unknown."""

from src.planning.evaluate import evaluate
from src.planning.samples import inputs_for


def test_totals_fit_but_contiguous_staff_windows_do_not():
    data = inputs_for("spares")
    spare = data["spares"]
    spare["free_minutes"] = {"mill": 360, "operator": 320, "inspection": 40}
    result = evaluate("spares", data)["sector"]
    assert not any(result["overload_min"].values())
    capacity = result["capacity"]
    assert capacity["window_conflict"] == {"job": 2, "resource": "inspection", "end": 40}
    assert capacity["required_minutes"] == spare["free_minutes"]
    assert capacity["combined_window_min"] == 360
    spare["jobs"][1]["mill"] = 210
    assert evaluate("spares", data)["sector"]["capacity"]["combined_window_min"] == 390
    spare["free_minutes"] = dict.fromkeys(spare["free_minutes"], 390)
    wider = evaluate("spares", data)["sector"]
    assert not wider["capacity"]["unbooked"] and not wider["capacity"]["window_conflict"]
    assert wider["plan"] == "hold" and wider["simulated_delta_cents"] is None


def test_assumed_price_is_optional_and_never_an_order():
    data = inputs_for("spares")
    spare = data["spares"]
    initial = evaluate("spares", data)
    assert initial["sector"]["break_even_each_cents"] == 850
    assert not any("Request a scoped offer" in item["action"] for item in initial["blockers"])
    for price, difference in ((725, 1250), (850, 0), (975, -1250), (None, None)):
        spare["cost"]["price_cents"] = price
        result = evaluate("spares", data)["sector"]
        assert result["simulated_delta_cents"] == difference
        assert not result["stock_change_authorized"]
        assert result["realized_savings"] is None


def test_fee_limit_distinguishes_freight_coverage_unknown_and_included():
    data = inputs_for("tooling")
    tooling = data["tooling"]
    refurb = tooling["options"][0]
    for freight, included, limit in (
        (1000, [], 6920),
        (None, [], None),
        (1000, ["freight"], 7920),
        (8000, [], None),
    ):
        refurb.update(charges={"freight": freight}, included=included)
        result = evaluate("tooling", data)["sector"]
        assert result["options"][0]["fee_ceiling_cents"] == limit
        assert result["options"][1]["fee_ceiling_cents"] == 7920
        assert result["affordable_fee_cents"] == (7920 if limit == 7920 else None)
    refurb.update(fee_included=True)
    assert evaluate("tooling", data)["sector"]["options"][0]["fee_ceiling_cents"] is None


def test_no_bid_one_more_shift_and_yield_shock():
    data = inputs_for("tooling")
    tooling = data["tooling"]
    refurb = tooling["options"][0]

    def run():
        r = evaluate("tooling", data)
        assert "release" in r["denied_actions"]
        return r["sector"]["options"][0]

    assert run()["shift_needed_min"] == 642
    tooling["shift_min"] = 642
    assert run()["short_min"] == 0 and run()["over_target_cents"] == 1080
    refurb["fee_cents"] = run()["fee_ceiling_cents"]
    assert run()["plan"] == "review" and run()["total_cents"] == 27000
    tooling["paired_yield_percent"] = 80
    assert run()["short_min"] == 48 and run()["fee_ceiling_cents"] == 6000
    refurb["fee_cents"] = None
    assert run()["total_cents"] is None and run()["plan"] == "hold"
