"""Pilot reconciliation consumes current scoped facts without publishing commercial fields."""

import json

import pytest
from src.imports.contracts import Preview
from src.imports.lineage import lineage
from src.imports.reconcile import reconcile
from src.imports.samples import sample
from src.planning.examples import preview_body
from src.planning.pilot import source_check

from tests.test_import_staging import unpack


def source(
    prices,
    *,
    stock="4",
    pack="1",
    currency="USD",
    status="usable",
    quantity="2",
    reverse=False,
    inventory_only=False,
):
    rows = unpack("sap")
    rows[1].update(quantity=stock, stock_status=status)
    rows[2].update(currency=currency)
    for i, price in enumerate(prices):
        rows.append(
            {
                **rows[3],
                "kind": "invoice",
                "quantity": quantity,
                "source_key": f"I-{i}",
                "currency": currency,
                "unit_price": price,
            }
        )
    if inventory_only:
        rows = rows[:2]
    for r in rows:
        r.update(usage_id="use", usage_version="2", drawing="B")
        if r.get("kind") in ("order", "invoice", "receipt", "reversal", "stock"):
            r.update(pack_size=pack)
    if reverse:
        rows.reverse()
    body = Preview.model_validate(
        {**sample("sap"), "format": "json", "expected_rows": len(rows), "content": json.dumps(rows)}
    )
    records, report = reconcile(body, {}, {})
    assert report["publishable"], report
    snapshot = lineage(body, records, report["summary"])["use"]
    return {**snapshot, "source": "sap", "current": True, "held": False}


def check(sap):
    case = preview_body("spares-replay")["inputs"]["spares"]
    return source_check(
        case,
        {"scope_eligible": True, "reference_matches": True, "opening": 4},
        {"usage": {"revision": "B", "requirements": {"quantity": 10}}, "sources": [sap]},
    )


def test_exact_rate_after_reversal_and_offsetting_invoice_errors():
    good = source(["9.25", "9.25"])
    assert good == source(["9.25", "9.25"], reverse=True)
    assert good["controls"]["orders"][0]["received"] == "4"
    output = json.dumps(good)
    assert "9.25" not in output and "000070" not in output and "I-0" not in output
    assert check(good)["invoice_checks"] == {"Matches ordered rate": 1}
    assert not check(good)["issues"]
    changed = source(["9.24", "9.26"])
    assert changed["snapshot_hash"] != good["snapshot_hash"]
    assert check(changed)["invoice_checks"] == {"Invoice price differs": 1}
    assert check(source(["9.25"], quantity="5"))["invoice_checks"] == {"Awaiting receipt": 1}
    assert check(source([]))["invoice_checks"] == {"No invoice": 1}
    free = check(source([], inventory_only=True))
    assert "Purchasing" in free["missing"] and free["active_order_units"] is None


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"stock": "0"}, "opening balance"),
        ({"pack": "12"}, "individual pieces"),
        ({"status": "unknown"}, "inventory status"),
        ({"currency": "EUR"}, "currencies"),
    ],
)
def test_unsupported_scope_and_usable_stock_do_not_mix(change, message):
    issues = check(source([], **change))["issues"]
    assert any(message in reason for reason in issues)
