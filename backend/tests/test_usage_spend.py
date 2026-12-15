"""Annual spend is the sum of the independently priced uses a buyer can inspect."""
from copy import deepcopy
from types import SimpleNamespace

import pytest

from src.services.part_context_service import normalize_buy_price
from src.services.usage_backfill import reconcile
from src.services.usage_portfolio import summarize
from src.services.usage_service import digest
from src.services.usage_transition import _candidate, _row


def use(site, price, volume, **changes):
    return {
        "id": site, "version": 1, "requirements_hash": "terms-" + site,
        "design_id": "plate", "design": {"part_number": "31", "revision": "A"}, "mesh_hash": "plate-file",
        "active": True, "site": site, "program": "Service kits", "occurrence": "Left", "variant": "Large",
        "duty": "Cover", "requirements": {
            "demand_year": 2031, "demand_basis": "flat", "annual_volume": volume, "buy_price": price, **changes,
        },
    }


def records(price, quantity):
    return {"context": [{"id": 1, "annual_volume": quantity, "buy_price": price}]}


@pytest.mark.parametrize("amount,per,qty,line,total", [
    (0.025, 1, 1, "0.03", "0.06"),
    (0.019, 1, 3, "0.06", "0.12"),
    (1.005, 7, 7, "1.01", "2.02"),
    (0.0001, 100, 1, "0.00", "0.00"),
    (0.0001, 100, 5_000, "0.01", "0.02"),
    (12.5, 1, 10, "125.00", "250.00"),
])
def test_two_uses_have_the_same_cents_in_the_portfolio_source_and_review(amount, per, qty, line, total):
    price = normalize_buy_price({"price_usd": amount, "per": per}, source="you")
    uses = [use(site, price, qty) for site in ("north", "south")]
    sources = {site: records(price, qty) for site in ("first", "second")}
    untouched = deepcopy((uses, sources))
    report = summarize(uses, 2031)
    legacy = reconcile("plant", sources)
    assert legacy["declared_flat_usd"] == total
    assert legacy["priced_contexts"] == 2
    assert legacy["digest"] == digest({"org_id": "plant", "sources": sources})
    assert [row["usd"] for row in report["rows"]] == [line, line]
    assert report["totals"]["build"] == {"units": qty * 2, "priced_units": qty * 2, "usd": total}
    demand = {item["usage_id"]: item for item in report["rows"]}
    review = _row("plate-file", sources["first"], uses, None, demand)
    assert review["usd"] == line == review["choices"][0]["demand"]["usd"]
    assert (uses, sources) == untouched


def test_a_historical_rounded_unit_wins_over_a_mismatched_lot():
    legacy = {"usd_each": 0.143571, "price_usd": 1.005, "per": 7}
    assert summarize([use("east", legacy, 7)], 2031)["totals"]["build"]["usd"] == "1.00"
    assert reconcile("plant", {"file": records(legacy, 7)})["declared_flat_usd"] == "1.00"


def test_the_largest_assembly_keeps_the_exact_lot_and_both_uses():
    limit = 2_147_483_647
    price = normalize_buy_price({"price_usd": 1.005, "per": 7}, source="you")
    uses = [use(site, price, None, demand_basis="bom", units_per_parent=limit, bom_roots_per_year=limit)
            for site in ("north", "south")]
    report = summarize(uses, 2031)
    assert [row["usd"] for row in report["rows"]] == ["662106349171868958.86"] * 2
    assert report["totals"]["build"] == {
        "units": str(limit**2 * 2), "priced_units": str(limit**2 * 2), "usd": "1324212698343737917.72",
    }


def test_held_and_unpriced_occurrences_do_not_borrow_a_priced_line():
    priced = {"usd_each": 0.025}
    items = [use("a", priced, 1), use("b", None, 1), use("c", priced, 1), use("c", priced, 1),
             use("d", priced, 1, demand_basis="repair"), use("e", priced, 1, demand_year=2030)]
    report = summarize(items, 2031)
    assert report["held"] == 2
    assert [row["usd"] for row in report["rows"]] == ["0.03", None, None, None, "0.03"]
    assert report["totals"]["build"] == {"units": 2, "priced_units": 1, "usd": "0.03"}
    assert report["totals"]["repair"]["usd"] == "0.03"


@pytest.mark.parametrize("old,new,kept", [
    (0.025, 0.015, False), (1, 0.025, False), (0.025, 1, False), (12.5, 12.5, True), (0.015, 0.015, True),
])
def test_source_review_must_cover_the_cents_that_were_shown(old, new, kept):
    old_rows = records({"usd_each": old}, 1)
    item = use("east", {"usd_each": new}, 1)
    candidates = [_candidate(item)]
    before = digest({"mesh": "plate-file", "legacy": old_rows, "candidates": candidates})
    event = SimpleNamespace(usage_id="east", reason="Prior comparison", proof={"identity": before})
    original = deepcopy(event)
    demand = {"east": summarize([item], 2031)["rows"][0]}
    row = _row("plate-file", old_rows, [item], event, demand)
    assert row["reviewed"] is kept
    assert event == original
    approved = SimpleNamespace(usage_id="east", reason="Checked cents", proof={"identity": row["identity"]})
    linked = _row("plate-file", old_rows, [item], approved, {})
    assert linked["reviewed"] and linked["usage_id"] == "east"

def test_a_download_keeps_the_original_lot_only_when_it_matches_the_unit():
    lot = {"price_usd": 1.005, "per": 7}
    current = normalize_buy_price(lot, source="you")
    older = {**current, "usd_each": 0.143571}
    rows = summarize([use("a", current, 7), use("b", older, 7), use("c", None, 7)], 2031)["rows"]
    assert rows[0]["price_lot"] == lot and rows[0]["usd"] == "1.01"
    assert rows[1].get("price_lot") is None and rows[1]["usd"] == "1.00"
    assert rows[2].get("price_lot") is None and rows[2]["usd"] is None
