"""The pilot report a CEO can read (op-20, op-21): it leads with the run's own answer,
says how many parts it covers and lists the rest, compares wins with what you pay, puts
machine hours against each machine's hours a year, and never splits a decision row."""
from __future__ import annotations

from src.services import pilot_report_service as pr

ANSWER = {"parts": 296, "make": 20, "buy": 6, "decided_buy": 0, "new_machine": 0, "cant_make": 2,
          "not_checked": 268, "not_sorted": 0, "checking": 0, "undecided": 270, "with_price": 256,
          "saving_usd": 398444.7, "saving_parts": 17, "make_without_price": 3, "make_cost_usd": 273909.4}


def test_the_headline_is_the_run_pages_own_words():
    """frontend many/catalog-model.ts answerText: same counts, same money, same words."""
    w = pr.answer_words(ANSWER, True)
    single = pr.answer_words({**ANSWER, "make": 1, "saving_parts": 1, "make_without_price": 0}, True)
    assert single["head"].startswith("Make this part in-house: save ")
    for saving, shown in [(0.05, "$0.05"), (12.52, "$12.52"), (1234.50, "$1,235")]:
        assert f"save {shown} " in pr.answer_words({**ANSWER, "saving_usd": saving}, True)["head"]
    assert w["head"] == ("Make 20 parts in-house: save $398,445 a year against what you pay today "
                         "(on the 17 with a current price)")
    # op-28: a part that can't be made as drawn is answered, not "can't be decided yet".
    assert w["sub"] == ("Buy 6 · 2 can’t be made as drawn · 268 not checked · "
                        "parts on your list, at their listed quantities")
    mixed = pr.answer_words({**ANSWER, "not_checked": 9, "not_sorted": 3, "not_priced": 3, "checking": 4, "undecided": 18}, True)
    assert mixed["sub"] == ("Buy 6 · 2 can’t be made as drawn · 16 can’t be decided yet (9 not checked, 3 not priced yet, "
                            "4 to go) · parts on your list, at their listed quantities")
    assert w["missing"] == "3 in-house parts have no current price, so they aren’t in the saving."
    assert "1 tie with no saving (within 2% or one cent of your price)" in pr.answer_words({**ANSWER, "ties": 1}, True)["sub"]
    every = {**ANSWER, "make": 17, "make_without_price": 0, "undecided": 0, "cant_make": 0, "not_checked": 0}
    assert pr.answer_words(every, False)["head"] == "Make these 17 parts in-house: save $398,445 against what you pay today"
    assert pr.answer_words({**ANSWER, "saving_usd": None, "saving_parts": 0}, True)["head"] == "Make 20 parts in-house, buy 6"
    assert pr.answer_words(None, True) is None


def test_coverage_counts_and_lists_every_part_not_checked():
    rows = ([{"bucket": "in_house", "part_number": f"A{i}"} for i in range(20)]
            + [{"bucket": "outside"}] * 6 + [{"bucket": "cant_make"}] * 2
            + [{"bucket": "not_checked", "part_number": f"S{i}", "reason": "Skipped"} for i in range(268)])
    c = pr.coverage(rows)
    assert c["text"] == "28 of 296 checked; 268 not checked"
    # op-28: the run page's breakdown, with the files that aren't on the parts list said apart.
    assert pr.coverage(rows, unlisted=2)["text"] == "28 of 296 checked; 268 not checked; 2 files aren’t on your parts list"
    going = rows[:28] + [{"bucket": "checking", "reason": "Queued"}] * 268 + [{"bucket": "not_sorted", "reason": "x"}] * 3
    g = pr.coverage(going)
    assert g["text"] == "31 of 299 checked; 268 to go; 3 checked without a machine verdict"
    # Parts still to go aren't "not checked": counted apart, and no "not checked" reason is made of them.
    assert (g["not_checked"], g["to_go"], g["left"], g["reasons"]) == (0, 268, 268, [])
    assert len(g["unchecked"]) == 268 and g["unchecked"][0]["reason"] == "Queued"
    assert c["reasons"] == [{"reason": "Skipped", "parts": 268}]
    assert len(c["unchecked"]) == 268 and c["unchecked"][0] == {"part": "S0", "reason": "Skipped"}


def _row(part, *, make, price=None, saving=None, outcome=None, qty=500):
    return {"bucket": "in_house", "part_number": part, "filename": f"{part}.step", "part_key": part, "cost_decision_id": "saved-" + part,
            "quantity": qty,
            "route": {"machine": "Haas VF-2"}, "outcome": outcome, "hours_total": 10.0,
            "make": {"process": "cnc_3axis", "machine": "Haas VF-2", "unit_cost_usd": make},
            "current_price": {"usd_each": price, "source": "parts_list"} if price else None,
            "saving": {"each": price - make, "total": (price - make) * qty, "vs": "parts_list"} if price else saving}


def test_biggest_wins_are_against_what_you_pay_where_a_price_is_given():
    rows = [_row("RFS-21061", make=64.81, price=136.07, qty=1000), _row("RFS-21039", make=26.17, price=33.05),
            _row("RFS-21012", make=16.89),  # no price: compared with the model's outside route
            _row("RFS-21040", make=20.0, price=40.0, outcome="supplier")]  # recorded as kept with the supplier
    records = {("RFS-21012", "saved-RFS-21012"): {"decision": {"options": {"500": {
        "in_house": {"process": "cnc_3axis", "unit_cost_usd": 16.89},
        "outside": {"process": "cnc_3axis", "unit_cost_usd": 19.0}}}}}}
    w = pr.wins(rows, records)
    assert [item["cost_decision_id"] for item in w] == ["saved-RFS-21061", "saved-RFS-21039", "saved-RFS-21012"]
    assert [(x["part_number"], x["vs"], x["outside_each"], x["saving_total"]) for x in w] == [
        ("RFS-21061", "parts_list", 136.07, 71260.0), ("RFS-21039", "parts_list", 33.05, 3440.0),
        ("RFS-21012", "model", 19.0, 1055.0)]
    # A part recorded as bought adds no machine hours either.
    assert pr.machine_hours(rows)[0]["parts"] == 3


def test_fractional_prices_reconcile_for_current_and_modeled_savings():
    paid = _row("Paid", make=0.004, price=0.025, qty=100000)
    model = _row("Model", make=0.004, qty=100000)
    reports = {("Model", "saved-Model"): {"decision": {"options": {"100000": {
        "in_house": {"process": "cnc_3axis", "unit_cost_usd": 0.004},
        "outside": {"process": "cnc_5axis", "unit_cost_usd": 0.025},
    }}}}}
    wins = pr.wins([paid, model], reports)
    assert [(w["vs"], w["in_house_each"], w["outside_each"], w["saving_total"]) for w in wins] == [
        ("parts_list", 0.004, 0.025, 2100), ("model", 0.004, 0.025, 2100)]
    assert not pr.wins([{**paid, "saving": {"total": 2000}}], reports)


def test_model_savings_require_two_eligible_routes_at_the_same_quantity():
    rows = [_row("Housing", make=3, qty=qty) for qty in (100, 500, 1000)]
    make = {"process": "cnc_3axis", "unit_cost_usd": 3}
    buy = {"process": "cnc_5axis", "unit_cost_usd": 9}
    options = {
        "100": {"in_house": make, "outside": {**buy, "spec_excluded": True}},
        "500": {"in_house": make, "outside": buy},
        "1000": {"in_house": make, "outside": buy},
    }
    report = {"decision": {"options": options},
              "estimates": [{**make, "quantity": 500, "environment_excluded": True}]}
    wins = pr.wins(rows, {("Housing", "saved-Housing"): report})
    assert [(w["quantity"], w["saving_total"]) for w in wins] == [(1000, 6000)]


def test_the_template_leads_with_the_answer_and_never_splits_a_row():
    report = {
        "organization": "Ridgeline Fluid Systems", "generated_at": "2026-10-22T17:22:00+00:00",
        "scope": {"kind": "run", "created_at": "2026-10-22", "parts_list": {"name": "list.csv"}},
        "answer": ANSWER, "headline": pr.answer_words(ANSWER, True),
        "coverage": pr.coverage([{"bucket": "in_house"}] * 28 + [{"bucket": "not_checked", "reason": "Skipped",
                                                                 "part_number": "RFS-21047"}]),
        "basis": ["Rates: ScaleCAD's typical rates (v0), labor $35/h; publish your own in Rates."],
        "overloaded": ["Lathe: 4,200 h needed of 3,840 h a year (109%)"],
        "parts": 29, "files": 29, "buckets": [], "other": {},
        "in_house": {"parts": 0, "machines": [], "materials": []}, "missing": [], "outside": [],
        "wins": pr.wins([_row("Paid", make=0.004, price=0.025, qty=100000)], {}),
        "decisions": [{"file_name": "RFS-21040.step", "part_number": "RFS-21040", "decision": "Make in-house",
                       "process": "cnc_3axis", "quantity": 120, "note": "x" * 400, "by": "Dana Ruiz",
                       "at": "2026-10-22", "signoff": {"by": "Dana Ruiz", "at": "2026-10-22", "note": None,
                                                       "stale": False, "stale_reason": None}}],
        "signoffs": {"signed_off": 1, "out_of_date": 0, "recorded": 1},
        "accuracy": {"parts": 1, "enough": False, "min_parts": 8, "hours": {"n": 0}, "cost": {"n": 0},
                     "per_process": []},
        "accuracy_shown": False, "accuracy_rows": [], "calibration": None, "caveats": [],
    }
    html = pr.render_html(report)
    lead = html.index("Make 20 parts in-house: save $398,445 a year")
    assert lead < html.index("<h2>Sorted</h2>")
    assert "28 of 29 checked; 1 not checked" in html and "RFS-21047" in html
    assert "Overloaded if every make part comes in-house: Lathe" in html
    assert "tr { page-break-inside: avoid; break-inside: avoid; }" in html
    assert "<td>Dana Ruiz</td>" in html and "at 120" in html
    assert "$0.004" in html and "$0.025" in html and "$2,100.00" in html
    assert "Estimated cost differences" in html and "Parts list" in html
    assert "Only prices you provide count toward the savings total." in html
    assert "Saving at quantity" not in html and "Biggest wins" not in html
    modeled = {**report["wins"][0], "vs": "model", "outside_process": "cnc_3axis"}
    for source, name in [("model", "ScaleCAD estimate,"), ("you", "Entered manually"), (None, "Source unavailable")]:
        comparison = pr.render_html({**report, "wins": [{**modeled, "vs": source}]})
        assert name in comparison and "$2,100.00" in comparison
    tie = pr.render_html({**report, "wins": []})
    assert "No lower in-house cost to show." in tie and "No in-house part has both" not in tie
    # One actual is counted, not judged.
    assert "Descriptive comparisons require 8 parts." in html
    assert "a fair picture" not in html
    assert "median error" not in html
    assert "1 of 1 signed off." in html and "Showing 1 of" not in html
    decisions = report["decisions"]
    item = decisions[0]
    signoff = {**item["signoff"], "stale": True, "stale_reason": "supplier_basis_changed"}
    long_report = pr.decision_section([{**item, "signoff": signoff}] * 51)
    printed = pr.render_html({**report, **long_report})
    assert "51 of 51 signed off. 51 out of date." in printed
    assert "Showing 50 of 51 decisions" in printed and "out-of-date sign-offs first" in printed
    assert printed.count("Out of date: the supplier price") == 50


def test_each_pilot_row_uses_its_own_saved_price_for_the_same_geometry():
    def calculated(outside):
        return {"decision": {"options": {"100": {
            "in_house": {"process": "cnc_3axis", "unit_cost_usd": 3},
            "outside": {"process": "cnc_5axis", "unit_cost_usd": outside},
        }}}}

    rows = [{**_row("Housing", make=3, qty=100), "cost_decision_id": name, "filename": f"{name}.step"}
            for name in ["steel", "aluminum", "deleted", "invalid", "credit", "missing", "unlimited"]]
    data = [("Housing", name, calculated(amount)) for name, amount in [
        ("aluminum", 7), ("steel", 9), ("invalid", True), ("credit", -1),
        ("missing", None), ("unlimited", "Infinity")]]
    for order in (data, list(reversed(data))):
        records = {(key, name): result for key, name, result in order}
        results = pr.wins(rows, records)
        assert [w["cost_decision_id"] for w in results] == ["steel", "aluminum"]
        assert [(w["file_name"], w["saving_total"]) for w in results] == [
            ("steel.step", 600), ("aluminum.step", 400)]


def test_a_tie_or_an_incomplete_current_price_cannot_be_replaced_by_a_modeled_win():
    current = _row("Housing", make=3, price=8, qty=100)
    model = _row("Housing", make=3, qty=100)
    costs = {("Housing", "saved-Housing"): {"decision": {"options": {"100": {
        "in_house": {"unit_cost_usd": 3}, "outside": {"unit_cost_usd": 9},
    }}}}}
    assert pr.wins([current], costs)[0]["saving_total"] == 500
    assert pr.wins([model], costs)[0]["saving_total"] == 600
    for row in [{**current, "saving": None}, {**model, "tie": True}, {**current, "quantity": 0},
                {**current, "current_price": {"usd_each": True}}, {**current, "make": None},
                {**current, "saving": {"total": 900}}]:
        assert not pr.wins([row], costs)


def test_pilot_totals_stay_on_hold_when_one_file_has_two_different_records(monkeypatch):
    import asyncio
    from datetime import datetime, timezone
    from unittest.mock import AsyncMock, Mock

    from src.services import catalog_run_service

    rows = [{"part_key": "housing", "cost_decision_id": k} for k in ("steel", "aluminum")]
    monkeypatch.setattr(catalog_run_service, "build_board", AsyncMock(return_value={"rows": rows}))
    prices = [("housing", k, {}, datetime.now(timezone.utc), "housing.step", k) for k in ("aluminum", "steel")]
    session = Mock(scalar=AsyncMock(return_value=object()), execute=AsyncMock(return_value=prices))
    _, _, scope, held = asyncio.run(pr.selected_run(session, "shop", "trial"))
    assert held and not scope.records


def test_all_parts_never_inherits_an_outcome_from_an_earlier_check(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock, Mock

    from src.services import catalog_run_service as catalog

    from tests.test_catalog_run_service import MACHINES, _in_house_decision, _opt

    result = _in_house_decision(_opt(0.0149, 0.012, 5.13), qty=100)["result_json"]
    records = {
        "plate": {"id": "new", "filename": "rechecked.step", "result_json": result, "user_disposition": None},
        "housing": {"id": "saved", "filename": "housing.step", "result_json": result, "user_disposition": "supplier"},
    }
    monkeypatch.setattr(pr.acc, "latest_records", AsyncMock(return_value=records))
    monkeypatch.setattr(catalog, "_org_machines", AsyncMock(return_value=MACHINES))
    contexts = Mock()
    contexts.all.return_value = [(key, 100, {"usd_each": 0.05, "source": "you"}) for key in records]
    history = Mock()
    history.all.return_value = [("plate", "supplier"), ("housing", "supplier")]
    session = Mock(execute=AsyncMock(side_effect=[contexts, history]))

    rows, _ = asyncio.run(pr._rows_for_all_parts(session, "shop"))
    assert {r["cost_decision_id"]: r["outcome"] for r in rows} == {"new": None, "saved": "supplier"}
    answer = catalog.make_or_buy_answer(rows)
    assert (answer["make"], answer["decided_buy"], answer["saving_usd"]) == (1, 1, 3.51)


def test_signatures_are_bound_to_the_exact_mesh_and_record_and_every_line():
    import asyncio
    from datetime import datetime, timezone
    from unittest.mock import AsyncMock, Mock

    when = datetime(2026, 10, 5, tzinfo=timezone.utc)
    basis = {"supplier": True, "quantity": 100, "usd_each": 0.004, "price_source": "you"}
    line = {"part_key": "plate", "cost_decision_id": "new", "filename": "plate.step",
            "quantity": 100, "current_price": {"usd_each": 0.004, "source": "you"}}

    def read(*lines, key="plate", uid="new", stale=None):
        data = Mock()
        data.all.return_value = [(key, "stored.step", "supplier", None, when, None, basis, "approved", None,
                                  when, "fixture", when if stale else None, stale, uid)]
        session = Mock(execute=AsyncMock(return_value=data))
        return asyncio.run(pr._decisions(session, "shop", list(lines)))

    assert read(line, uid="old") == []
    assert read(line, key="different") == []
    choice, = read(line)
    assert choice["cost_decision_id"] == "new"
    assert choice["file_name"] == "plate.step" and not choice["signoff"]["stale"]
    for change in [{"quantity": 200}, {"current_price": None},
                   {"current_price": {"usd_each": 0.004, "source": "parts_list"}},
                   {"current_price": {"usd_each": 0.0049, "source": "you"}}]:
        changed = {**line, **change}
        for rows in [(changed,), (line, changed), (changed, line)]:
            choice, = read(*rows)
            assert choice["quantity"] == 100 and choice["code"] == "supplier"
            assert choice["signoff"]["stale_reason"] == "supplier_basis_changed"
        choice, = read(changed, stale="calibration_changed")
        assert choice["signoff"]["stale_reason"] == "calibration_changed"


def test_report_counts_every_signature_before_limiting_the_visible_rows():
    for total, stale, unsigned in [(0, 0, 0), (49, 1, 1), (50, 1, 0), (51, 1, 1), (500, 58, 8)]:
        choices = [
            {"file_name": str(i), "signoff": None if i >= total - unsigned else {"stale": i < stale}}
            for i in reversed(range(total))
        ]
        section = pr.decision_section(choices)
        assert section["signoffs"] == {"recorded": total, "signed_off": total - unsigned, "out_of_date": stale}
        displayed = section["decisions"]
        assert len(displayed) == min(total, 50)
        if total <= 50:
            assert displayed == choices
        else:
            assert displayed[:stale] == choices[-stale:][:50]
            assert displayed[stale:] == choices[:max(0, 50 - stale)]
        assert len({d["file_name"] for d in displayed}) == len(displayed)

def test_all_parts_requires_priced_annual_quantities_before_reporting_yearly_savings(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock, Mock

    from src.services import calibration_service, machine_load_service, rate_card_basis
    from src.services import catalog_run_service as catalog
    from tests.test_catalog_run_service import MACHINES, _in_house_decision, _opt

    records = {
        name: {"id": name, "filename": name + ".step", "user_disposition": None,
               "result_json": _in_house_decision(_opt(20, 16, 30), qty=qty)["result_json"]}
        for name, qty in (("plate", 10), ("housing", 100))
    }
    monkeypatch.setattr(pr.acc, "latest_records", AsyncMock(return_value=records))
    monkeypatch.setattr(catalog, "_org_machines", AsyncMock(return_value=MACHINES))
    monkeypatch.setattr(calibration_service, "active_calibration", AsyncMock(return_value=None))
    monkeypatch.setattr(rate_card_basis, "org_rate_rows", AsyncMock(return_value=[]))
    monkeypatch.setattr(machine_load_service, "org_capacity", AsyncMock(return_value={}))
    monkeypatch.setattr(pr, "_decisions", AsyncMock(return_value=[]))
    monkeypatch.setattr(pr.acc, "accuracy", AsyncMock(return_value={"rows": [], "summary": {"parts": 0}}))

    for plate, housing, annual in [(10, None, False), (None, None, False), (10, 250, False), (10, 100, True)]:
        organization, contexts = Mock(), Mock()
        organization.scalar_one_or_none.return_value = "Workshop"
        contexts.all.return_value = [("plate", plate, None), ("housing", housing, {"usd_each": 40, "source": "you"})]
        session = Mock(execute=AsyncMock(side_effect=[organization, contexts]))
        report = asyncio.run(pr.build_report(session, "shop"))
        headline = report["headline"]
        assert report["answer"]["saving_usd"] == 2_000
        assert report["answer"]["saving_parts"] == 1
        assert ("$2,000 a year" in headline["head"]) is annual
        assert "parts on your list" not in headline["sub"]
        assert ("annual quantities" if annual else "checked quantities") in headline["sub"]
        html = pr.render_html(report)
        assert ("$2,000 a year" in html) is annual
        assert "parts on your list" not in html
