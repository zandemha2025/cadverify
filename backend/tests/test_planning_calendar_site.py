"""An eligible facility cannot borrow another site's shifts or delivery price."""

import pytest
from src.planning.contracts import SparePlan
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.spares import needs_calendar_review


def sample():
    inputs = preview_body("spares-replay")["inputs"]
    case = inputs["spares"]
    case["plants"].append(
        {
            **case["plants"][1],
            "name": "alternate",
            "site": "Z",
            "qualified_site": "Z",
            "qualification": "DEMO-SCOPE-Z",
        }
    )
    case["alternatives"][-1]["plant"] = "alternate"
    return inputs


def run(inputs):
    checked = SparePlan.model_validate(inputs).model_dump(exclude_unset=True)
    return evaluate("spares", checked)["sector"]


def assert_withheld(result):
    assert result["arrival_min"] is None and result["supplier_lead_days"] is None
    assert not result["capacity"]["assignments"] and not result["on_demand_review"]
    assert result["calendar_hold"] and result["plan"] == "hold"
    route = result["alternatives"][-1]
    assert route["reason"] and route["total_cents"] is None
    assert route["ceiling_cents"] is None and route["estimated_delta_cents"] is None
    assert result["alternatives"][0]["total_cents"] == 10025


@pytest.mark.parametrize("outage", [None, "Y"])
def test_the_second_plant_needs_its_own_calendar_even_when_both_are_qualified(outage):
    inputs = sample()
    case = inputs["spares"]
    case["outage_site"] = outage
    held = run(inputs)
    assert "alternate" in held["eligible_plants"]
    assert_withheld(held)
    # A display name is not the physical facility ID.
    case["calendar"]["site"] = "alternate"
    assert_withheld(run(inputs))
    case["calendar"].update(site="Z", transport_min=25)
    restored = run(inputs)
    assert restored["arrival_min"] == 410 and restored["supplier_lead_days"] == 1
    assert restored["alternatives"][-1]["total_cents"] == 9625
    assert not restored["lot_reviewed"] and not restored["on_demand_review"]


def test_old_missing_site_has_no_default_even_with_exactly_one_approved_facility():
    inputs = preview_body("spares-replay")["inputs"]
    inputs["spares"]["calendar"].pop("site", None)
    held = run(inputs)
    assert held["eligible_plants"] == ["Y"]
    assert_withheld(held)
    assert not needs_calendar_review(inputs["spares"], held)
    held.pop("calendar_hold")
    assert needs_calendar_review(inputs["spares"], held)
    inputs["spares"]["calendar"]["site"] = "Y"
    restored = run(inputs)
    assert restored["arrival_min"] == 395
    assert not needs_calendar_review(inputs["spares"], restored)


def test_only_quotes_for_the_physical_site_use_the_dated_schedule():
    inputs = sample()
    case = inputs["spares"]
    case["alternatives"].append({**case["alternatives"][-1], "plant": "Y"})
    result = run(inputs)
    assert result["arrival_min"] == 395
    assert result["alternatives"][-2]["total_cents"] is None, "An unmatched facility borrowed a dated price"
    assert [row["total_cents"] for row in result["alternatives"]] == [10025, 10325, 9625, None, 9625]
    assert result["alternatives"][-2]["reason"] == "calendar belongs to another site"
    case["plants"][1]["name"] = "renamed"
    case["alternatives"][-1]["plant"] = "renamed"
    assert run(inputs)["alternatives"][-1]["total_cents"] == 9625
