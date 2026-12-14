"""A complete chain of approvals cannot turn an excluded route into a finished estimate."""
from datetime import timedelta
from types import SimpleNamespace

import pytest

from src.services import usage_reviews as reviews


def route(**fields):
    return {"process": "cnc_3axis", "material": "SS316L", "quantity": 40, "unit_cost_usd": 23.14,
            "dfm_ready": True, **fields}


def signed(*rows, decision=None):
    requirements = {"process": "cnc_3axis", "quantity": 40, "material": "stainless",
                    "tolerance_class": "standard", "service_environment": {"sour_service": True}}
    use = dict(id="use", org_id="org", mesh_hash="a" * 64, design_id="part", program="trial", site="A",
               duty="repair", variant="base", occurrence="01", design={"lifecycle": "released", "units": "mm"},
               requirements=requirements, requirements_hash=reviews.digest(requirements), version=1,
               owner=1, author=1, active=True)
    quality = {"blocked": False, "status": "current"}
    result = {"estimates": list(rows), "decision": decision}
    snapshot = {**reviews._identity(use), "usage_id": use["id"], "policy_version": reviews.POLICY_VERSION,
                "required_seats": list(reviews.SEATS), "reference_only": False, "review_policy": {},
                "quality": quality, "inputs": requirements, "engine_version": "test",
                "result": result, "result_hash": reviews.digest(result)}
    stamp = reviews.now()
    saved = SimpleNamespace(id="decision", version=1, superseded_at=None, created_at=stamp, author=1,
                            snapshot=snapshot, snapshot_hash=reviews.digest(snapshot))
    events, live = [], {}
    for i, seat in enumerate(reviews.SEATS, 1):
        actor, grant = i + 1, f"grant-{i}"
        events.append(SimpleNamespace(id=f"review-{i}", seat=seat, action="approve", actor=actor,
                                      grant_id=grant, snapshot_hash=saved.snapshot_hash, reason="Reviewed",
                                      exception_scope=None, valid_until=None, sequence=i, created_at=stamp))
        live[grant] = reviews._Reviewer(use["id"], actor, seat, stamp + timedelta(days=1))
    evaluated = reviews._evaluate(use, saved, events, live, {}, False, quality)
    assert not evaluated["missing_seats"] and len(evaluated["reviews"]) == 3
    assert reviews.digest(snapshot) == saved.snapshot_hash
    return evaluated


@pytest.mark.parametrize("copy", ["estimate", "recommendation", "option"])
def test_three_approvals_cannot_override_a_declared_environment_exclusion(copy):
    row = route()
    excluded = route(environment_excluded=True, environment_exclusion_reason="Private test detail")
    decision = {}
    if copy == "estimate":
        row = excluded
    elif copy == "recommendation":
        decision = {"recommendation": {"40": excluded}}
    else:
        decision = {"options": {"40": {"in_house": excluded}}}
    held = signed(row, route(quantity=400), route(process="cnc_5axis"), decision=decision)
    assert held["reason_code"] == "route" and not held["release_ready"]
    assert held["estimate"] is None
    assert "service environment" in held["blockers"][0] and "Private test detail" not in str(held["blockers"])


def test_only_the_exact_route_lot_and_price_side_are_checked():
    options = {"40": {"outside": route(same_process=True, environment_excluded=True)}}
    approved = signed(route(), route(quantity=400, environment_excluded=True),
                      route(process="cnc_5axis", spec_excluded=True), decision={"options": options})
    assert approved["release_ready"] and approved["estimate"]["unit_cost_usd"] == 23.14
    assert not signed(route(), route())["release_ready"]
    assert not signed(route(quantity=400))["release_ready"]


@pytest.mark.parametrize("flags,reason", [
    ({"spec_excluded": True}, "specifications"),
    ({"finish_machining_excluded": True}, "finish machining"),
    ({"operation_scope": {"required": ["setup"]}, "line_items": {}}, "operations"),
    ({"dfm_ready": False}, "design"),
    ({"unit_cost_usd": 0}, "unit price"),
    ({"unit_cost_usd": True}, "unit price"),
])
def test_other_finished_route_constraints_remain_in_force(flags, reason):
    held = signed(route(**flags))
    assert not held["release_ready"] and held["estimate"] is None
    assert held["reason_code"] == "route" and reason in held["blockers"][0].lower()
