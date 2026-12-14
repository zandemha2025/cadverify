"""Invented inputs for two independent, editable planning exercises."""

from itertools import product

from .industrial import pin_sample

TITLES = {"spares": "Store-room label holder", "tooling": "Paired inspection fixture"}


def _portfolio() -> dict:
    alternatives = [
        {
            "id": key,
            "original": "workstation",
            "replacement": "alternate station",
            "site": "Y",
            "status": "active",
            "qualification": "DEMO-MILL-2",
            "valid_from": 0,
            "valid_until": end,
        }
        for key, end in (("alternate", 1920), ("expired", 60))
    ]
    return {
        "finance_currency": "USD",
        "zone": "UTC",
        "calendars": {
            name: [[0, 480], [1440, 1920]]
            for name in ("workstation", "operator", "tool", "alternate station")
        },
        "commitments": [{"resource": "workstation", "start": 0, "end": 90}],
        "jobs": [
            {
                "id": key,
                "minutes": 180,
                "alternates": alternatives,
                "qualified": True,
                "material_ready": 0,
                "priority": priority,
                "ready": 0,
                "due": 480,
                "resources": ["workstation", "operator", "tool"],
            }
            for priority, key in enumerate(("order-1", "order-2"))
        ],
        "cash": {
            "candidates": [
                {"id": name, "orders": ["order-1", "order-2"], "qualified": True}
                for name in ("overtime", "second station")
            ],
            "annual_benefit_cents": {"order-1": 18000, "order-2": 12000},
            "annual_costs_cents": 10000,
            "capital_cents": 60000,
        },
        "suppliers": [
            {
                "id": vendor,
                "parent": "Group 1",
                "site": site,
                "region": "North",
                "operation": "mill",
                "spend": spend,
                "currency": "USD",
                "reference": "DEMO-" + vendor,
                "capacity": capacity,
                "demand": 5,
                "status": "active",
                "expires": 25,
                "recovery_days": 3,
            }
            for vendor, site, spend, capacity in [("One", "X", 6000, 6), ("Two", "Y", 4000, 5)]
        ],
        "parts": [
            {"id": name, "geometry": "same-envelope", "material": "steel", "hand": hand, "revision": "B"}
            for name, hand in (("left", "L"), ("right", "R"))
        ],
        "ledger": {
            "comparable": True,
            "disputed": False,
            "cancelled": False,
            "units": 10,
            "returned": 2,
            "baseline_each": 2000,
            "invoice_cents": 14000,
            "setup_cents": 2000,
            "credit_cents": 1000,
            "currency": "USD",
            "period": "2026-Q4",
            "baseline_ref": "DEMO-BASE-1",
            "baseline_day": 1,
            "action_day": 6,
        },
    }


def _spares() -> dict:
    return {
        "scope": {"duty": "label holder", "criticality": "noncritical", "allowed": ["label holder"]},
        "usages": [
            {
                "org": "demo",
                "part": f"Tag-{site}",
                "match": "id",
                "site": site,
                "duty": duty,
                "criticality": risk,
                "revision": "B",
                "geometry": "holder01",
            }
            for site, duty, risk in [("A", "label holder", "noncritical"), ("B", "outdoor", None)]
        ],
        "baseline": {
            "drawing": "B",
            "tolerance_um": 50,
            "inspection": "I1",
            "lot": "H1",
            "prepared_by": "Planner",
            "grade": "mild steel",
            "form": "sheet",
            "instructions": "FI-2",
            "specification": "DEMO-2026",
            "bom": "B1",
        },
        "source": {
            "id": "DEMO-01",
            "kind": "synthetic",
            "revision": "B",
            "unit": "each",
            "quantity": 10,
            "total_cents": 10000,
        },
        "stock": {"on_hand": 6, "reserved": 2, "events": []},
        "movements": [
            {"id": "issue", "day": 10, "quantity": -5, "confirmed": True},
            {"id": "receipt", "day": 12, "quantity": 1, "confirmed": True},
        ],
        "review_day": 10,
        "commodity": "DEMO-COM-01",
        "plants": [
            {
                "name": site,
                "site": site,
                "approved_for": commodity,
                "valid_through": expiry,
                "status": "active",
                "qualified_site": site,
                "qualification": "DEMO-SCOPE-" + site,
                "valid_from": 0,
            }
            for site, commodity, expiry in (("X", "DEMO-COM-01", 9), ("Y", "DEMO-COM-02", 30))
        ],
        "free_minutes": {"mill": 240, "operator": 300, "inspection": 60},
        "jobs": [
            {"mill": 180, "operator": 160, "inspection": 20},
            {"mill": 180, "operator": 160, "inspection": 20},
        ],
        "cost": {
            "comparable": True,
            "quantity": 10,
            "baseline_cents": 10000,
            "qualification_cents": 1200,
            "freight_cents": 300,
            "price_cents": None,
            "currency": "USD",
        },
        "content": {
            "total_cents": 10000,
            "rows": [
                {"amount": 3000, "origin": "local", "reference": "DEMO-ORIGIN-A"},
                {"amount": 3500, "origin": "imported"},
                {"amount": 3500, "reseller": "local"},
            ],
        },
    }


def _tooling() -> dict:
    return {
        "process": "inspection_fixture",
        "uses": [
            {
                "id": size + side + market,
                "match": "id",
                "fixture_revision": "B",
                "approved_fixtures": ["B"],
                "size": size,
                "side": side,
                "market": market,
                "mesh": "shared",
                "revision": "B",
                "unit": "pair",
                "fixture": "F-02",
                "style": "Practice",
                "season": "S1",
                "intent": "trial",
            }
            for size, side, market in product(("S", "M"), ("L", "R"), ("NA", "EU"))
        ],
        "facility": {
            "site": "Y",
            "permissions": ["trial"],
            "qualified_site": "Y",
            "scope": "fixture",
            "expires": 15,
            "run_day": 10,
            "status": "active",
            "order_day": 1,
            "transfer_day": 5,
        },
        "tool": {
            "serial": "TOOL-8",
            "enabled_sides": ["L", "R"],
            "rated": 300,
            "counter": 140,
            "reserved": 0,
            "site": "Y",
            "revision": "B",
        },
        "evidence": [
            {
                "list": kind,
                "edition": "1",
                "site": "Y",
                "lot": "H1",
                "expires": 15,
                "reviewed": True,
                "result": "pass",
                "reference": "DEMO-" + kind,
            }
            for kind in ("RSL", "MRSL")
        ],
        "applicability": {"required": ["RSL", "MRSL"], "lot": "H1", "edition": "1"},
        "transfer": {
            "insert": "B",
            "reviewed_insert": "B",
            "first_article": "pass",
            "to": "Y",
            "received": True,
            "state": "received",
        },
        "accepted_pairs": {"S": 60, "M": 120},
        "paired_yield_percent": 90,
        "shift_min": 480,
        "committed_min": 90,
        "minutes_per_start": 2,
        "setup_min_per_size": 15,
        "cost_cents_per_start": 80,
        "setup_cents_per_size": 1500,
        "target_cents_per_pair": 150,
        "options": [
            {
                "action": "refurbish",
                "fee_cents": 9000,
                "charges": {"freight": 0},
                "stop_min": 120,
                "available_cycles": 360,
                "restored_cycles": 200,
            },
            {
                "action": "replace",
                "fee_cents": 30000,
                "charges": {"freight": 0},
                "stop_min": 0,
                "available_cycles": 500,
            },
        ],
    }


def inputs_for(sector: str) -> dict:
    case = {"spares": _spares, "tooling": _tooling}[sector]()
    if sector == "spares":
        pin_sample(case)
    return {sector: case, "portfolio": _portfolio()}
