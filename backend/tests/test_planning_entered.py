"""Entered assumptions stay incomplete until the planner supplies the missing terms."""

from hashlib import sha256
from pathlib import Path
from runpy import run_path

import pytest
from pydantic import ValidationError
from src.planning.assumptions import confirmation_gaps, require_confirmations, validation_message
from src.planning.common import digest
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.examples import EXAMPLES, preview_body
from src.planning.pilot import score
from src.planning.samples import inputs_for
from src.planning.worksheets import worksheet

from tests.test_planning_pilot import document, forecast, invoice

PRICES = ("cost_cents_per_start", "setup_cents_per_size", "target_cents_per_pair")
BASELINE = (
    "tolerance_um", "inspection", "lot", "prepared_by", "grade", "form",
    "instructions", "specification", "bom",
)


def entered(sector):
    portfolio = {"jobs": [], "calendars": {}}
    if sector == "spares":
        case = {
            "scope": {"duty": "Rack", "criticality": None, "allowed": []},
            "usages": [{"org": "demo", "part": "P-1", "site": "Y", "duty": "Rack", "revision": "A",
                        "geometry": "part-2", "criticality": None, "match": "missing"}],
            "baseline": {"drawing": "A", **dict.fromkeys(BASELINE)},
            "source": None, "stock": {"on_hand": 8, "reserved": 1, "events": []},
            "movements": [
                {"id": "order", "day": 1, "quantity": -10, "confirmed": True},
                {"id": "pending", "day": 2, "quantity": 500, "confirmed": False},
            ],
            "review_day": 1, "commodity": "Metal", "plants": [], "jobs": [{"station": 60}],
            "free_minutes": {"station": 80},
            "cost": {"quantity": 5, "currency": "USD", "price_cents": None, "freight_cents": None,
                     "baseline_cents": None, "qualification_cents": None, "comparable": False},
            "content": {"total_cents": None, "rows": []},
        }
    else:
        case = {
            "process": "inspection_fixture",
            "uses": [{"id": side, "side": side, "size": "42", "market": "CA", "mesh": "asset-" + side,
                      "revision": "01", "fixture": "Fixture", "unit": "pair", "style": "試験", "season": "S",
                      "intent": "trial", "match": "missing", "fixture_revision": None, "approved_fixtures": []}
                     for side in ("L", "R")],
            "facility": {"site": "Y", "qualified_site": None, "status": "unknown", "scope": "fixture",
                         "run_day": 2, "expires": None},
            "tool": {"serial": "A-1", "enabled_sides": ["L", "R"], "rated": 300, "counter": 12,
                     "reserved": 0, "site": "Y", "revision": "01"},
            "evidence": [], "applicability": {"required": [], "lot": None, "edition": None}, "transfer": None,
            "accepted_pairs": {"42": 101}, "paired_yield_percent": 80, "shift_min": 400,
            "committed_min": 5, "minutes_per_start": 3, "setup_min_per_size": 20, **dict.fromkeys(PRICES),
            "options": [{"action": "reuse", "stop_min": 0, "fee_cents": None, "available_cycles": 288}],
        }
    return {sector: case, "portfolio": portfolio}


def run(inputs):
    sector = "tooling" if "tooling" in inputs else "spares"
    body = Preview.model_validate({"sector": sector, "inputs": inputs})
    parsed = body.inputs.model_dump(exclude_unset=True)
    assert parsed == inputs
    return evaluate(sector, parsed)


def test_spare_without_source_or_inspection_records_only_reports_arithmetic():
    report = run(entered("spares"))
    result = report["sector"]
    assert report["status"] == "hold" and not result["scope_eligible"]
    assert not result["reconciled"] and not result["source_accepted"] and not result["lot_reviewed"]
    assert result["end_balance"] == -3 and result["first_shortage"] == {"day": 1, "units": 3}
    assert not result["capacity"]["assignments"] and not result["eligible_plants"]
    assert any(m["label"] == "Closing stock" and m["value"] == "-3" for m in report["metrics"])
    assert result["break_even_each_cents"] is result["simulated_delta_cents"] is None
    assert result["local_cents"] is result["unallocated_cents"] is result["realized_savings"] is None
    assert report["portfolio"]["simulated_benefit_cents"] is None


def test_no_fabricated_transfer_site_or_money_is_needed_to_check_fixture_time():
    report = run(entered("tooling"))
    result = report["sector"]
    assert result["cycles"] == 127 and result["free_min"] == 395
    option, = result["options"]
    assert option["required_min"] == 401 and option["short_min"] == 6
    assert report["status"] == result["plan"] == option["plan"] == "hold"
    assert result["facility_status"] == "unknown" and result["transfer_status"] == "hold"
    assert result["evidence_status"] == "hold" and not result["bid_comparable"]
    assert option["total_cents"] is option["fee_ceiling_cents"] is result["base_cents"] is None
    assert result["realized_cents"] is result["target_cents"] is None
    assert result["validation_samples"] == 0 and not option["fee_by_size_cents"]
    assert all(row["value"] is not None or row["reason"] for row in report["metrics"])


@pytest.mark.parametrize("field", PRICES)
def test_missing_tool_prices_suppress_dependent_comparisons_but_not_known_totals(field):
    inputs = preview_body("tooling-actuals")["inputs"]
    case = inputs["tooling"]
    costed = run(inputs)["sector"]
    assert costed["options"][0]["total_cents"] == 27000
    case[field] = None
    report = run(inputs)
    result = report["sector"]
    option = result["options"][0]
    assert result["cycles"] == costed["cycles"]
    assert result["affordable_fee_cents"] is option["fee_ceiling_cents"] is None
    assert option["variance_cents"] is option["over_target_cents"] is None
    assert all(row["plan"] == "hold" for row in result["options"]) and report["status"] == "hold"
    assert any(issue["code"] == "cost" for issue in report["blockers"])
    if field == "target_cents_per_pair":
        assert option["total_cents"] == 27000 and result["target_gap_cents"] is None
    else:
        assert option["total_cents"] is option["each_pair_cents"] is result["error_each_cents"] is None
    case[field] = 0
    assert run(inputs)["sector"]["options"][0]["total_cents"] is not None
    for invalid in (False, -1, "0", 0.1):
        case[field] = invalid
        with pytest.raises(ValidationError):
            run(inputs)


@pytest.mark.parametrize("target,expected_gap", [(None, None), (0, 27180)])
def test_paid_return_forecast_error_is_independent_of_the_target(target, expected_gap):
    inputs = forecast()
    inputs["tooling"]["target_cents_per_pair"] = target
    frozen = run(inputs)["sector"]
    inputs["returns"] = {**document(invoice()), "version": 1, "scenario_id": "CASE", "result_sha256": "a" * 64}
    result = score(inputs, frozen, None)
    assert (result["estimate_cents"], result["invoice_cents"]) == (27000, 27180)
    assert result["target_gap_cents"] == expected_gap
    assert result["error_cents"] == 180 and result["error_cents_per_pair"] == "1.0000"
    assert result["reconciled"] and result["realized_cents"] is None


def test_unknown_spend_is_distinct_from_no_local_spend_or_an_explicit_zero():
    inputs = inputs_for("spares")
    case = inputs["spares"]
    case["content"] = {"total_cents": None, "rows": []}
    report = run(inputs)
    result = report["sector"]
    assert result["local_cents"] is result["imported_cents"] is result["unallocated_cents"] is None
    assert result["finance"]["documented_local_cents"] is None
    assert all(row["value"] is not None or row["reason"] for row in report["metrics"])
    case["content"] = {"total_cents": 0, "rows": []}
    assert run(inputs)["sector"]["unallocated_cents"] == 0
    case["source"]["total_cents"] = None
    case["cost"]["baseline_cents"] = None
    result = run(inputs)["sector"]
    assert not result["reconciled"]
    assert result["break_even_each_cents"] is result["simulated_delta_cents"] is None


@pytest.mark.parametrize("sector", ["tooling", "spares"])
def test_no_cash_model_does_not_claim_a_measured_zero_in_a_new_plan(sector):
    data = entered(sector)
    board = run(data)["portfolio"]
    assert board["annual_gross_cents"] is board["annual_net_cents"] is board["realized_cents"] is None
    data["portfolio"] = inputs_for(sector)["portfolio"]
    data["portfolio"]["cash"]["annual_benefit_cents"] = {"order-1": 0, "order-2": 0}
    assert run(data)["portfolio"]["annual_gross_cents"] == 0
    old = historical(sector)
    old["portfolio"] = {"jobs": [], "calendars": {}}
    assert evaluate(sector, old)["portfolio"]["annual_gross_cents"] == 0


def test_partial_drawing_and_unknown_insert_are_never_reviewed():
    data = preview_body("spares-replay")["inputs"]
    assert run(data)["sector"]["lot_reviewed"]
    for key in BASELINE:
        case = data["spares"]
        old, case["baseline"][key] = case["baseline"][key], None
        case["evidence"]["baseline_sha256"] = run(data)["sector"]["baseline_sha256"]
        assert not run(data)["sector"]["lot_reviewed"]
        case["baseline"][key] = old
    data = inputs_for("tooling")
    data["tooling"]["transfer"]["reviewed_insert"] = None
    assert run(data)["sector"]["transfer_status"] == "hold"


def test_entered_spare_comparison_is_a_threshold_not_a_supplier_or_savings_result():
    data = entered("spares")
    base = data["spares"]["cost"]
    base.update(baseline_cents=10004, qualification_cents=1000, freight_cents=250)
    assert run(data)["sector"]["assumption_cost"]["break_even_each_cents"] is None
    base.update(comparable=True)
    threshold = run(data)["sector"]["assumption_cost"]
    assert threshold == {
        "break_even_each_cents": 1750, "scenario_difference_cents": None,
        "currency": "USD", "quantity": 5,
    }
    base["price_cents"] = 1800
    report = run(data)
    sector = report["sector"]
    assert report["summary"] == "Short by 3 pieces on day 1. Supply and approvals remain on hold."
    assert report["status"] == sector["plan"] == "hold"
    assert sector["assumption_cost"]["scenario_difference_cents"] == -246
    assert sector["break_even_each_cents"] is sector["simulated_delta_cents"] is None
    assert not sector["source_accepted"] and not sector["eligible_plants"] and not sector["alternatives"]
    assert sector["realized_savings"] is None and sector["official_score"] is None
    assert [(row["value"], row["unit"], row["denominator"]) for row in report["metrics"]
            if row["label"] in {"Hypothetical unit threshold", "Scenario difference"}] == [
        ("17.50", "USD per piece", "5 pieces"), ("-2.46", "USD", "5 pieces"),
    ]
    for field in ("baseline_cents", "qualification_cents", "freight_cents"):
        old, base[field] = base[field], None
        suppressed = run(data)["sector"]["assumption_cost"]
        assert suppressed["break_even_each_cents"] is suppressed["scenario_difference_cents"] is None
        base[field] = old
    base["other_cents"] = {"extra": None}
    assert run(data)["sector"]["assumption_cost"]["break_even_each_cents"] is None


def csv_file(text):
    return {"csv": text, "file_sha256": sha256(text.encode()).hexdigest()}


@pytest.mark.parametrize("column,cell", [("", ""), (",confirmed", ",")])
def test_new_worksheet_cannot_turn_a_blank_confirmation_into_stock(column, cell):
    body = inputs_for("spares")
    raw = f"id,day,quantity{column}\nreceipt,1,999{cell}\n"
    with pytest.raises(ValueError, match="confirmed"):
        worksheet("spares", body, "movements", csv_file(raw))


def test_explicit_csv_no_stays_out_of_stock_and_explicit_yes_changes_the_same_balance():
    body = entered("spares")
    for value, expected in (("no", 7), ("yes", 1006)):
        raw = f"id,day,quantity,confirmed\nreceipt,1,999,{value}\n"
        inputs = worksheet("spares", body, "movements", csv_file(raw))
        result = run(inputs)
        assert result["sector"]["end_balance"] == expected
        assert result["worksheets"]["movements"]["file_sha256"] == csv_file(raw)["file_sha256"]


@pytest.mark.parametrize("kind,quantity", [
    ("issue", 10), ("reservation", 0), ("backorder", 1), ("obsolete", 1), ("receipt", -1), ("return", 0),
])
def test_new_balance_rejects_wrong_direction_in_form_and_sheet_without_rewriting_history(kind, quantity):
    body = entered("spares")
    movement = {"id": "private-ref", "day": 1, "kind": kind, "quantity": quantity, "confirmed": True}
    body["spares"]["movements"] = [movement]
    historical_report = run(body)
    assert historical_report["sector"]["conflict_ids"] == ["private-ref"]
    assert historical_report["sector"]["end_balance"] == 7
    raw = f"id,day,kind,quantity,confirmed\nprivate-ref,1,{kind},{quantity},yes\n"
    with pytest.raises(ValueError, match="movement 1.*negative.*positive") as error:
        require_confirmations(body)
    assert "private-ref" not in str(error.value)
    with pytest.raises(ValueError, match="movement 1"):
        worksheet("spares", entered("spares"), "movements", csv_file(raw))
    assert run(body) == historical_report


def test_new_balance_blocks_conflicting_rows_but_accepts_repairs_and_identical_repeats():
    body = entered("spares")
    held = {"id": "hold", "day": 0, "kind": "reservation", "quantity": -3, "confirmed": True}
    used = {"id": "used", "day": 1, "kind": "issue", "quantity": -3, "consumes": "hold", "confirmed": True}
    for changed, hint in [
        ({**used, "location": "different"}, "movement 2.*location"),
        ({**used, "quantity": -4}, "movement 2.*reservation"),
        ({**used, "id": "hold"}, "movement 1.*ID"),
        (dict(id="undo", day=1, kind="reversal", reverses="absent", quantity=3, confirmed=True),
         "movement 2.*reversal"),
    ]:
        body["spares"]["movements"] = [held, changed]
        with pytest.raises(ValueError, match=hint):
            require_confirmations(body)
    body["spares"]["movements"] = [held, used, dict(used)]
    require_confirmations(body)
    assert run(body)["sector"]["end_balance"] == 4
    raw = "id,day,kind,quantity,confirmed\nuse,1,issue,-10,yes\n"
    fixed = worksheet("spares", body, "movements", csv_file(raw))
    assert run(fixed)["sector"]["end_balance"] == -3


@pytest.mark.parametrize("days,lead_days", [("", None), ("0", 2)])
def test_receipt_sheet_only_counts_known_order_and_promised_days(days, lead_days):
    source = csv_file(
        "id,day,kind,quantity,confirmed,ordered_day,promised_day\n"
        f"incoming,2,receipt,10,yes,{days},{days}\n"
    )
    plan = worksheet("spares", entered("spares"), "movements", source)
    exported = csv_file(worksheet("spares", plan, "movements")["csv"])
    reloaded = worksheet("spares", plan, "movements", exported)
    assert reloaded["spares"]["movements"] == plan["spares"]["movements"]
    result = run(reloaded)["sector"]
    assert result["median_lead_days"] == lead_days
    assert result["lead_samples"] == (0 if lead_days is None else 1)
    assert result["late_deliveries"] == ([] if lead_days is None else [{"id": "incoming", "late_days": 2}])


def test_facility_days_can_change_without_replacing_the_directory_or_implying_a_transfer():
    body = entered("tooling")
    body["tooling"]["tool"]["fixture"] = "Fixture"
    source = csv_file(
        "site,qualified_site,scope,expires,status,external_id,role,permissions,entity,reviewer,evidence_digest\n"
        "Y,Y,fixture,10,active,E,fixture,trial,Entity,Reviewer,abc\n"
    )
    current = worksheet("tooling", body, "sites", source)
    for days, expected in [
        ({}, "unknown"), ({"order_day": 0}, "unknown"), ({"order_day": 0, "transfer_day": 2}, "review"),
    ]:
        current["tooling"]["facility"].update(days)
        report = run(current)
        assert report["worksheets"]["sites"]["file_sha256"] == source["file_sha256"]
        assert report["worksheets"]["sites"]["scope_counts"] == {expected: 1}
        assert report["sector"]["facility_status"] == expected
        assert report["sector"]["transfer_status"] == "hold"
        assert report["status"] == "hold"


def test_missing_fixture_revision_csv_stays_unknown_instead_of_using_the_part_revision():
    inputs = entered("tooling")
    source = csv_file(worksheet("tooling", inputs, "uses")["csv"])
    changed = worksheet("tooling", inputs, "uses", source)
    assert changed["tooling"]["uses"] == inputs["tooling"]["uses"]
    assert run(changed)["sector"]["transfer_status"] == "hold"
    priced = inputs_for("tooling")
    for row in priced["tooling"]["uses"]:
        row["fixture_revision"] = None
    source = csv_file(worksheet("tooling", priced, "uses")["csv"])
    changed = worksheet("tooling", priced, "uses", source)
    assert changed["tooling"]["uses"] == priced["tooling"]["uses"]
    assert run(changed)["sector"]["transfer_status"] == "hold"


def test_original_fixture_csv_without_revision_replays_its_stored_shape():
    data = inputs_for("tooling")
    for row in data["tooling"]["uses"]:
        row.pop("fixture_revision")
    source = csv_file(worksheet("tooling", data, "uses")["csv"])
    data["sheets"] = {"uses": source}
    assert run(data)["sector"]["transfer_status"] == "review"
    with pytest.raises(ValueError, match="fixture revision"):
        require_confirmations(data)


def test_unknown_origin_amount_cannot_be_counted_as_zero():
    data = inputs_for("spares")
    data["spares"]["content"]["rows"][0]["amount"] = None
    sector = run(data)["sector"]
    assert sector["local_cents"] is sector["unallocated_cents"] is None
    assert sector["finance"]["documented_local_cents"] is sector["finance"]["excluded_origin_cents"] is None
    assert sector["finance"]["origins"][0]["reason"] == "Missing origin amount."


def test_missing_scope_cannot_become_a_complete_material_record_by_exemption():
    data = inputs_for("tooling")
    scope = data["tooling"]["applicability"]
    scope.update(edition=None, lot=None, required=[], exemptions={
        name: {"reason": "reason", "reviewer": "reviewer"} for name in ("RSL", "MRSL")
    })
    assert run(data)["sector"]["evidence_status"] == "hold"


def historical(sector):
    """Reconstruct the two stored starters from bd9822b4, with their original omissions."""
    data = inputs_for(sector)
    for job in data["portfolio"]["jobs"]:
        job.pop("qualified")
    for key in ("comparable", "disputed", "cancelled"):
        data["portfolio"]["ledger"].pop(key)
    case = data[sector]
    if sector == "spares":
        case["source"].pop("total_cents")
        case["cost"].pop("comparable")
        for row in case["movements"]:
            row.pop("confirmed")
        for site in case["plants"]:
            for key in ("qualification", "qualified_site", "valid_from"):
                site.pop(key)
    else:
        for row in case["uses"]:
            for key in ("match", "fixture_revision", "approved_fixtures"):
                row.pop(key)
        case["facility"].pop("permissions")
        case["transfer"].pop("state")
    return data


@pytest.mark.parametrize(
    "sector,original,computed",
    [
        ("spares", "face904e4d54e7ad5e8c7dcd316fc792a42fbb0637ef13bc9a728973332837f2",
         "a4a225bc634ccfc197a832fd0341d907638bcd7a0b5152f84d1e21e2ea2e51f4"),
        ("tooling", "23c7670b512c9881bca13305f33cbf747969784044a59f6f922cb87d631e7117",
         "a3e227aa2828813f93322edffce4e2afcc2162bbe2d306705708cdd259a15b3a"),
    ],
)
def test_original_snapshot_bytes_replay_but_need_new_confirmations_for_edits(sector, original, computed):
    data = historical(sector)
    assert digest(data) == original
    assert set(confirmation_gaps(data)) == {"portfolio", sector}
    with pytest.raises(ValueError):
        require_confirmations(data)
    assert digest(evaluate(sector, data)) == computed
    assert digest(data) == original
    require_confirmations(entered(sector))
    require_confirmations(inputs_for(sector))


def test_legacy_worksheet_replays_its_actual_stored_rows_without_approving_a_new_upload():
    data = inputs_for("spares")
    source = csv_file("id,day,quantity\nreceipt,1,999\n")
    data["sheets"] = {"movements": source}
    data["spares"]["movements"] = [{"id": "receipt", "day": 1, "quantity": 999}]
    with pytest.raises(ValueError, match="confirmed"):
        require_confirmations(data)
    replay = evaluate("spares", data)
    assert replay["sector"]["end_balance"] == 1003
    assert replay["worksheets"]["movements"]["file_sha256"] == source["file_sha256"]


def test_legacy_csv_replacement_also_requires_confirmation(tmp_path, monkeypatch):
    script = Path(__file__).resolve().parents[2] / "scripts/enterprise/planning_examples.py"
    monkeypatch.syspath_prepend(str(script.parents[2] / "backend"))
    load = run_path(str(script))["load"]
    csv = tmp_path / "import.csv"
    csv.write_text("id,day,quantity\nreceipt,1,999\n")
    with pytest.raises(ValueError, match="confirmed"):
        load("spares-replay", [("movements", csv)])
    csv.write_text("id,day,quantity,confirmed\nreceipt,1,999,false\n")
    body = load("spares-replay", [("movements", csv)])
    assert run(body["inputs"])["sector"]["end_balance"] == 4


@pytest.mark.parametrize("name", EXAMPLES)
def test_generated_exercises_supply_their_confirmations(name):
    data = preview_body(name)
    require_confirmations(Preview.model_validate(data).inputs.model_dump(exclude_unset=True))


@pytest.mark.parametrize(
    "path,expected",
    [
        (("portfolio", "jobs", 0, "material_ready"), "ready minute"),
        (("portfolio", "jobs", 0, "qualified"), "qualified"),
        (("portfolio", "ledger", "comparable"), "comparable"),
        (("portfolio", "ledger", "disputed"), "disputes"),
        (("spares", "movements", 0, "confirmed"), "confirmed"),
        (("spares", "plants", 1, "qualification"), "qualification"),
        (("spares", "plants", 1, "qualified_site"), "site"),
        (("spares", "plants", 1, "valid_from"), "start day"),
        (("spares", "source", "total_cents"), "source total"),
        (("spares", "cost", "comparable"), "same quantity"),
        (("tooling", "uses", 0, "match"), "match"),
        (("tooling", "uses", 0, "approved_fixtures"), "approved fixture"),
        (("tooling", "uses", 0, "fixture_revision"), "fixture revision"),
        (("tooling", "facility", "permissions"), "permitted work"),
        (("tooling", "transfer", "state"), "shipment status"),
        (("tooling", "invoices", 0, "cancelled"), "cancellations"),
    ],
)
def test_new_missing_assumptions_cannot_default_to_reviewable_or_bookable(path, expected):
    sector = "tooling" if path[0] == "tooling" else "spares"
    data = preview_body("tooling-actuals" if sector == "tooling" else "spares-replay")
    target = data["inputs"]
    for key in path[:-1]:
        target = target[key]
    target.pop(path[-1])
    typed = Preview.model_validate(data)
    with pytest.raises(ValueError, match=expected):
        require_confirmations(typed.inputs.model_dump(exclude_unset=True))


@pytest.mark.parametrize("qualified,minute,reason", [
    (False, 0, "qualification"), (True, None, "material readiness unknown"), (True, 0, None),
])
def test_workshop_only_books_explicitly_qualified_jobs_with_known_readiness(qualified, minute, reason):
    inputs = entered("tooling")
    inputs["portfolio"] = {
        "calendars": {"press": [[0, 60]]},
        "jobs": [{"id": "A", "minutes": 60, "ready": 0, "due": 60, "resources": ["press"],
                  "qualified": qualified, "material_ready": minute}],
    }
    require_confirmations(inputs)
    board = run(inputs)["portfolio"]
    if reason:
        assert not board["assignments"] and board["unbooked"][0]["reason"] == reason
    else:
        assert board["assignments"][0]["available"] == 60 and not board["unbooked"]


def test_unknown_invoice_amount_never_counts_as_paid_zero_or_a_priced_comparison():
    data = preview_body("tooling-actuals")["inputs"]
    for row in data["tooling"]["invoices"]:
        row["cents"] = None
    result = run(data)["sector"]
    assert result["invoice_cents"] is result["target_gap_cents"] is result["error_each_cents"] is None
    assert result["accepted_actual"] == 180 and result["realized_cents"] is None
    for row in data["tooling"]["invoices"]:
        row["cents"] = 0
    assert run(data)["sector"]["invoice_cents"] == 0


@pytest.mark.parametrize(
    "sector,field,hint",
    [("spares", "cost", "spare costs"), ("tooling", "target_cents_per_pair", "tooling costs")],
)
def test_sector_errors_never_repeat_private_values_or_keys(sector, field, hint):
    inputs = entered(sector)
    inputs[sector].update({field: "private-value", "private-key": "private-extra"})
    with pytest.raises(ValidationError) as invalid:
        Preview.model_validate({"sector": sector, "inputs": inputs})
    for envelope in ({"sector": sector, "inputs": inputs}, {"expected_version": 1, "inputs": inputs}):
        msg = validation_message(envelope, invalid.value.errors())
        assert hint in msg.lower() and "private" not in msg
    for malformed in (None, "private-body", {"inputs": 5}, {"inputs": {}, "kind": ["private"]}):
        assert "private" not in validation_message(malformed, invalid.value.errors())
