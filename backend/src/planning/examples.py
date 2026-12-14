"""Independent synthetic request bodies shared by the signed preview and benchmark."""

import os
import random

from .industrial import pin_sample
from .samples import inputs_for


def exercises_enabled() -> bool:
    return (
        os.getenv("ENABLE_LOCAL_PLANNING_EXERCISES") == "1"
        and os.getenv("APP_ENV") in {"local", "test"}
        and os.getenv("RELEASE", "").strip().lower() in {"", "local", "test", "ci"}
        and not os.getenv("RENDER_GIT_COMMIT")
        and not os.getenv("RENDER_SERVICE_ID")
    )


def trial(uses):
    case = inputs_for("tooling")
    tools = case["tooling"]
    tools["uses"] = [{**tools["uses"][i % 8], "id": f"link-{i}", "style": f"style-{i // 8}"} for i in range(uses)]
    tools["tool"]["revision"] = "C"
    return case


def portfolio():
    case = inputs_for("tooling")
    rng = random.Random(71401)
    plan = case["portfolio"]
    shifts = [[day * 1440, day * 1440 + 480] for day in range(14)]
    assets = [f"{kind}-{i}" for i in range(10) for kind in ("mill", "tool", "operator")]
    plan["calendars"] = {name: [window.copy() for window in shifts] for name in assets}
    plan["commitments"] = [{"resource": name, "start": 0, "end": 30} for name in assets]
    plan["jobs"] = [
        {
            "id": f"order-{i:03}",
            "qualified": True,
            "material_ready": 0,
            "resources": [f"mill-{i % 10}", f"operator-{i % 10}", f"tool-{i % 10}"],
            "ready": i // 10 * 1440,
            "due": (i // 10 + 1) * 1440,
            "minutes": rng.randint(45, 330),
            "units": rng.randint(1, 500),
            "setup_min": rng.randint(1, 30),
            "priority": rng.randint(0, 4),
        }
        for i in range(100)
    ]
    orders = [job["id"] for job in plan["jobs"]]
    plan["ledger"]["allocation"] = {key: i + 1 for i, key in enumerate(orders)}
    plan["cash"] = {
        "candidates": [{"id": name, "orders": orders, "qualified": True} for name in ("buy", "lease")],
        "annual_benefit_cents": {key: 300 for key in orders},
        "annual_costs_cents": 10000,
        "capital_cents": 60000,
    }
    plan["exception"] = {
        "id": "check",
        "owner": "quality",
        "version": 1,
        "apply_to": 1,
        "due_day": 8,
        "state": "open",
        "reason": "Check drawing",
        "action": "Review",
        "escalation": "lead",
    }
    return case


def posted_orders():
    inputs = portfolio()
    plan = inputs["portfolio"]
    terms = {"currency": "USD", "period": "2026-Q4", "terms": "DEMO delivered"}
    lines = []
    for index, job in enumerate(plan["jobs"]):
        returned = int(index % 10 == 0)
        invoice = 1400 * job["units"]
        credit = 500 * returned
        lines.append(
            {
                **terms,
                "order": job["id"],
                "reference": "DEMO-" + job["id"],
                "units": job["units"],
                "returned": returned,
                "invoice_cents": invoice,
                "credit_cents": credit,
                "posted_cents": invoice - credit + (34 if index < 83 else 33),
            }
        )
    total = sum(job["units"] for job in plan["jobs"])
    plan["ledger"].update(
        **terms,
        units=total,
        returned=10,
        invoice_cents=1400 * total,
        credit_cents=5000,
        setup_cents=2003,
        expected_actual_cents=1400 * total - 5000 + 3383,
        allocation={job["id"]: 1 for job in plan["jobs"]},
        charges=[
            {"id": "freight", "amount": 100},
            {"id": "inspection", "amount": 230},
            {"id": "rework", "amount": 200},
            {"id": "qualification", "amount": 500},
            {"id": "implementation", "amount": 150},
            {"id": "tooling", "amount": 200},
            {"id": "tax", "amount": 120, "included": True},
        ],
        lines=lines,
    )
    return inputs


def _spares(outage):
    inputs = inputs_for("spares")
    case = inputs["spares"]
    case.update(release_day=12, operation="cut", material="sheet", item="demo-holder", size_mm=30)
    if outage:
        case["outage_site"] = "Y"
    for item in case["usages"]:
        item.update(program="Storage", variant="base", equipment="Rack-" + item["site"], occurrence="01")
    check = {"id": "length", "method": "DEMO gauge", "unit": "um", "specification": "DEMO-2026"}
    case["baseline"].update(
        heat_treatment="as received",
        tests=["visual", "dimensions"],
        checks=[{**check, "low": 29950, "high": 30050}],
    )
    case["evidence"] = {
        k: case["baseline"][k]
        for k in ("lot", "inspection", "grade", "form", "specification", "tests", "heat_treatment")
    }
    case["evidence"].update(
        accepted=True,
        expires=25,
        certificate="DEMO-LOT",
        reviewer="Synthetic inspector",
        issuer="DEMO lab",
        site="Y",
        checks=[
            {
                **check,
                "value": 30000,
                "disposition": "accepted",
                "reference": "DEMO-LENGTH",
                "reviewer": "Synthetic inspector",
                "review_day": 9,
            }
        ],
    )
    case["plants"][1].update(
        approved_for=case["commodity"],
        qualified_site="Y",
        qualification="DEMO-SCOPE-Y",
        valid_from=1,
        min_mm=5,
        max_mm=60,
        operation="cut",
        material="sheet",
        item="demo-holder",
    )
    case["source"].update(movement_count=2, opening_units=4, closing_units=0, total_cents=10000, currency="USD")
    case["stock"].update(
        location="A",
        carrying_bps=1200,
        unit_value_cents=1000,
        horizon_day=30,
        minimum=0,
        reorder_point=1,
        minimum_lot=4,
        lead_days=[3, 5, 9],
        quarantined=0,
        expired_units=0,
        expiry_day=30,
        owner_review=None,
        service_test=None,
        lost_hours=None,
        loss_per_hour_cents=None,
        stops_work=False,
        redundant=True,
        expedite_cents=100,
    )
    case["movements"][0].update(kind="issue", location="A")
    case["movements"][1].update(kind="receipt", location="A", ordered_day=1, promised_day=10)
    case["movements"] += case["movements"][:1]
    case["free_minutes"] = dict.fromkeys(case["free_minutes"], 480)
    case["calendar"] = {
        "site": "Y",
        "zone": "Asia/Riyadh",
        "calendars": {r: [[0, 480]] for r in case["free_minutes"]},
        "skills": {"operator": ["cut"]},
        "required_skills": {"operator": "cut"},
        "material_ready": 15,
        "ready": 5,
        "due": 480,
        "setup_min": 5,
        "transport_min": 10,
    }
    case["cost"]["price_cents"] = 800
    case["alternatives"] = [
        {
            "route": route,
            "horizon_day": 30,
            "plant": None if route == "stock" else "Y",
            "quantity": 10,
            "currency": "USD",
            "valid_through": 20,
            "unit_cents": price,
            "qualification_cents": 1200 if route == "on_demand" else 0,
            "carrying_cents": 200 if route == "stock" else 0,
            "freight_cents": 300,
            "disposal_cents": 50,
            "interruption_cents": 75,
        }
        for route, price in (("stock", 940), ("original", 990), ("local", 920), ("on_demand", 800))
    ]
    pin_sample(case)
    return inputs


def _tooling(name):
    inputs = inputs_for("tooling")
    case = inputs["tooling"]
    case["shift_min"] = 642
    case["options"][0]["fee_cents"] = 7920
    case["options"] += [
        {"action": "reuse", "fee_cents": 0, "stop_min": 0, "available_cycles": 160},
        {"action": "second tool", "fee_cents": 11000, "stop_min": 30, "available_cycles": 300},
        {"action": "outsource", "fee_cents": None, "stop_min": 0, "available_cycles": 300},
    ]
    case["facility"].update(
        entity="Practice tools",
        role="fixture",
        external_id="DEMO-Y",
        permissions=["trial"],
        line="1",
        qualified_line="1",
        process="inspection_fixture",
        qualified_process="inspection_fixture",
        reviewer="Synthetic quality",
        evidence_digest="DEMO-scope",
    )
    case["tool"].update(
        fixture="F-02",
        owner="Demo",
        custodian="Y",
        machines=["1"],
        remaining_book_cents=1200,
        sunk_cents=25000,
    )
    for row in case["uses"]:
        row.update(
            size_system="Demo",
            width="regular",
            component="fixture",
            colorway="blue",
            drawing="B",
            cavity=row["side"],
            tolerance_um=50,
            fixture_revision="B",
            approved_fixtures=["B"],
        )
    case["demand"] = [
        {"id": size, "use_id": size + "LNA", "site": "Y", "week": i, "quantity": quantity, "unit": "pair"}
        for i, (size, quantity) in enumerate(case["accepted_pairs"].items(), 1)
    ]
    case["ramp"] = [
        {
            "week": i,
            "starts_per_hour": 30,
            "available_minutes": starts * 2,
            "starts": starts,
            "first_pass_bps": 9000,
            "rework": 1,
            "recovered": 0,
            "scrap": starts - good - 1,
            "left": good,
            "right": good,
        }
        for i, starts, good in ((1, 67, 60), (2, 134, 120))
    ]
    case["applicability"].update(formulation="v2", colorant="blue", operation="inspect")
    for row in case["evidence"]:
        row.update(
            formulation="v2",
            colorant="blue",
            operation="inspect",
            method="demo method",
            issuer="DEMO",
            reviewer="Synthetic lab",
            review_day=4,
            applies_to=[r["id"] for r in case["uses"]],
        )
    case["transfer"].update(
        from_site="X",
        fixture="F-02",
        authorized_by="Synthetic owner",
        packing_day=3,
        departed_day=5,
        received_day=6,
        installed_day=8,
        inspection_plan="P1",
        inspection="pass",
        state="received",
        receipts=[{"id": "receipt1", "site": "Y", "day": 6}],
        sample={
            "drawing": "A",
            "unit": "mm",
            "material": "DEMO-A",
            "tolerance": "50 um",
            "process": "inspection_fixture",
            "cost": "245 USD",
            "lead": "4 days",
        },
        production={
            "drawing": "B",
            "unit": "mm",
            "material": "DEMO-B",
            "tolerance": "50 um",
            "process": "inspection_fixture",
            "cost": "270 USD",
            "lead": "5 days",
        },
        change_reason="Practice insert change",
        change_reviewed=True,
    )
    resources = ["machine", "operator", "inspector", "tool"]
    case["calendar"] = {
        "zone": "UTC",
        "resources": resources,
        "tool": "tool",
        "ready": 0,
        "due": 582,
        "material_ready": 0,
        "packing_min": 5,
        "freight_min": 20,
        "receiving_min": 5,
        "calendars": {r: [[0, 600]] for r in resources},
        "skills": {"inspector": ["measure"]},
        "required_skills": {"inspector": "measure"},
    }
    case["bid"] = {
        "uses": [row["id"] for row in case["uses"]],
        "route": "inspection_fixture",
        "min_quantity": 100,
        "max_quantity": 200,
        "currency": "EUR",
        "reporting_currency": "USD",
        "amount_cents": 21000,
        "quantity": 180,
        "unit": "pair",
        "site": "Y",
        "revision": "B",
        "valid_until": 12,
        "fx": {"day": 8, "valid_until": 12, "numerator": 5, "denominator": 4},
        "costs": {"tooling": 2000, "freight": 600},
        "included": ["tooling"],
    }
    if name == "tooling-actuals":
        case["order"] = "00042"
        case["invoice_route"] = "refurbish"
        invoice = {
            "id": "00019",
            "cancelled": False,
            "disputed": False,
            "order": "00042",
            "site": "Y",
            "fixture": "TOOL-8",
            "revision": "B",
            "event_day": 11,
            "scheduled_start": 9,
            "actual_start": 10,
            "accepted": 180,
            "rejected_left": 2,
            "rejected_right": 3,
            "scrap": 5,
            "rework_min": 11,
            "downtime_min": 13,
            "due": 10,
            "shipped": 11,
            "received": 12,
            "cents": 27180,
            "currency": "USD",
        }
        case["invoices"] = [invoice, invoice, {**invoice, "id": "00020", "revision": "A"}]
    if name == "tooling-review":
        case["process"] = "foam_midsole"
        case["process_trial"] = {
            "site": "Y",
            "compound": "Synthetic foam",
            "density_kg_m3": 160,
            "density_range": [180, 250],
            "hardness": "DEMO",
            "change_bps": 800,
            "mold": "M",
            "cavities": 2,
            "stages_min": {"conditioning": 50, "forming": 10},
            "finishing": "trim",
            "scrap": 2,
            "rework": 2,
            "conditioning": None,
            "bonding": None,
            "inspection": None,
            "before_um": [1000, 1500, 3000],
            "after_um": [1080, 1620, 3240],
            "supporting_runs": 0,
        }
    return inputs


def _exception():
    inputs = inputs_for("tooling")
    plan = inputs["portfolio"]
    plan["review_day"] = 12
    plan["exception"] = {
        "id": "review",
        "category": "supplier_withdrawal",
        "state": "open",
        "version": 1,
        "apply_to": 1,
        "due_day": 10,
        "owner": "Planner",
        "escalation": "Quality",
        "reason": "Shared subcontractor unavailable",
        "action": "Review the alternate facility",
    }
    for supplier in plan["suppliers"]:
        supplier.update(resource="mill", subcontractor="shared", status="active", expires=25)
    plan["outage_site"] = "X"
    plan["family_anchor"] = "left"
    for part in plan["parts"]:
        part.update(
            dimensions="20 x 30 x 1 mm",
            interface="tab",
            fit="clearance",
            function="label",
            finish="plain",
            tolerance="0.1 mm",
            duty="storage",
            certification="DEMO spec",
            maintenance="replace",
            interchangeability="DEMO fit study",
        )
    plan["occurrences"] = [{"id": "o-1", "child": "left", "parent": "assembly"}]
    plan["family_cost"] = {
        "gross": 1000,
        "qualification": 100,
        "inventory": 150,
        "scrap": 20,
        "commitments": 50,
        "retooling": 200,
    }
    plan["ledger"].update(
        allocation={"order-1": 1, "order-2": 2},
        charges=[{"id": "freight", "amount": 10}],
        baseline_day=1,
        action_day=6,
        expected_actual_cents=15010,
        identified_cents=2000,
        committed_cents=14000,
        comparable=True,
        disputed=False,
        cancelled=False,
        terms="DEMO delivered",
        lines=[
            {
                "order": "order-" + key,
                "reference": "DEMO-invoice-" + key,
                "currency": "USD",
                "period": "2026-Q4",
                "terms": "DEMO delivered",
                "units": units,
                "returned": 1,
                "invoice_cents": invoice,
                "credit_cents": 500,
                "posted_cents": posted,
            }
            for key, units, invoice, posted in [("1", 4, 5600, 5770), ("2", 6, 8400, 9240)]
        ],
    )
    routes = [
        ("overtime", "extra shift", 2600, 100, 0),
        ("outsource", "contract", 6800, 400, 0),
        ("alternate", "site Y", 2600, 800, 0),
        ("acquisition", "new station", 1400, 1000, 60000),
    ]
    plan["cash"].update(
        selected="new station",
        start_day=12,
        annual_costs_cents=1000,
        capital_cents=0,
        candidates=[
            {
                "kind": kind,
                "id": name,
                "orders": ["order-1", "order-2"],
                "qualified": True,
                "ready_day": 10,
                "annual_extras": {
                    "maintenance": 150,
                    "staffing": staff,
                    "energy": 500,
                    "ramp": 200,
                    "floor": 100,
                    "lost_use": 200,
                },
                "initial_extras": {
                    "installation": 0,
                    "training": training,
                    "working_capital": 200,
                    "purchase": purchase,
                },
            }
            for kind, name, staff, training, purchase in routes
        ],
        discount_bps=800,
        horizon_years=4,
    )
    return inputs


EXAMPLES = {
    "spares-replay": "Reconcile inventory and four routes",
    "spares-outage": "Remove the sole eligible site",
    "tooling-family-100": "Change a fixture used 100 times",
    "tooling-ramp": "Check paired demand and weekly capacity",
    "tooling-actuals": "Reconcile duplicate invoices and rejects",
    "tooling-review": "Hold an unsupported process",
    "portfolio-100": "Schedule 100 orders across 14 shifts",
    "portfolio-exception": "Review a shared supplier outage",
}


def catalog():
    return [
        {"id": key, "title": title, "sector": "spares" if key.startswith("spares-") else "tooling"}
        for key, title in EXAMPLES.items()
    ]


def preview_body(name: str) -> dict:
    if name not in EXAMPLES:
        raise KeyError(name)
    if name.startswith("spares-"):
        return {"sector": "spares", "inputs": _spares(name == "spares-outage")}
    if name == "portfolio-100":
        inputs = posted_orders()
    elif name == "portfolio-exception":
        inputs = _exception()
    elif name == "tooling-family-100":
        inputs = trial(100)
    else:
        inputs = _tooling(name)
    return {"sector": "tooling", "inputs": inputs}
