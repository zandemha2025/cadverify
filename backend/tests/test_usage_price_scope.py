"""A complete chain of approvals cannot turn an excluded route into a finished estimate."""
from datetime import timedelta
from types import SimpleNamespace

import pytest

from src.services import usage_reviews as reviews


def route(**fields):
    return {"process": "cnc_3axis", "material": "SS316L", "quantity": 40, "unit_cost_usd": 23.14,
            "dfm_ready": True, **fields}


def records(*rows, decision=None):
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
    return use, saved, events, live, {}, False, quality


def signed(*rows, decision=None):
    args = records(*rows, decision=decision)
    use, saved = args[:2]
    current = reviews._evaluate(*args)
    evaluated = reviews._evaluate(*args, history={1: use})
    assert evaluated == {**current, "historical_estimate": current["estimate"]}
    assert not evaluated["missing_seats"] and len(evaluated["reviews"]) == 3
    assert reviews.digest(saved.snapshot) == saved.snapshot_hash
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
    assert held["historical_estimate"] is None
    assert "service environment" in held["blockers"][0] and "Private test detail" not in str(held["blockers"])


def test_only_the_exact_route_lot_and_price_side_are_checked():
    options = {"40": {"outside": route(same_process=True, environment_excluded=True)}}
    approved = signed(route(), route(quantity=400, environment_excluded=True),
                      route(process="cnc_5axis", spec_excluded=True), decision={"options": options})
    assert approved["release_ready"] and approved["estimate"]["unit_cost_usd"] == 23.14
    assert approved["historical_estimate"] == approved["estimate"]
    for held in [signed(route(), route()), signed(route(quantity=400))]:
        assert not held["release_ready"] and held["historical_estimate"] is None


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
    assert held["historical_estimate"] is None
    assert held["reason_code"] == "route" and reason in held["blockers"][0].lower()


def test_history_checks_the_version_that_was_priced_and_preserves_the_snapshot():
    use, saved, *rest = records(route())
    changed = {**use["requirements"], "quantity": 90}
    current = {**use, "version": 2, "requirements": changed, "requirements_hash": reviews.digest(changed)}
    assert "historical_estimate" not in reviews._evaluate(current, saved, *rest)
    old = reviews._evaluate(current, saved, *rest, history={1: use, 2: current})
    assert old["status"] == "superseded" and old["estimate"] is None and not old["release_ready"]
    assert old["historical_estimate"]["quantity"] == 40
    assert old["historical_estimate"]["unit_cost_usd"] == 23.14
    assert reviews.digest(old["snapshot"]) == saved.snapshot_hash

    for missing_or_changed in [{}, {1: current}, {1: {**use, "requirements": changed}},
                               {1: {**use, "requirements_hash": "bad"}}]:
        held = reviews._evaluate(current, saved, *rest, history=missing_or_changed)
        assert held["estimate"] is None and held["historical_estimate"] is None


def test_history_refuses_an_unverified_snapshot_even_with_an_eligible_route():
    use, saved, *rest = records(route())
    saved.snapshot["result"]["estimates"][0]["unit_cost_usd"] = 99
    held = reviews._evaluate(use, saved, *rest, history={1: use})
    assert held["reason_code"] == "integrity"
    assert held["historical_estimate"] is None and held["estimate"] is None


@pytest.mark.parametrize("reference", [False, True])
def test_replaced_blank_or_reference_never_becomes_a_historical_price(reference):
    use, saved, *rest = records(route(unit_cost_usd=15.86, finish_machining_excluded=not reference))
    saved.superseded_at = reviews.now()
    saved.snapshot["reference_only"] = reference
    saved.snapshot_hash = reviews.digest(saved.snapshot)
    held = reviews._evaluate(use, saved, *rest, history={1: use})
    assert held["status"] == "superseded" and held["historical_estimate"] is None
    assert held["snapshot"]["result"]["estimates"][0]["unit_cost_usd"] == 15.86


def test_history_recomputes_the_digest_of_the_archived_requirements():
    use, saved, *rest = records(route())
    saved.snapshot["requirements_hash"] = "bad"
    saved.snapshot_hash = reviews.digest(saved.snapshot)
    old = {**use, "requirements_hash": "bad"}
    held = reviews._evaluate({**use, "version": 2}, saved, *rest, history={1: old})
    assert held["historical_estimate"] is None and held["estimate"] is None


@pytest.mark.parametrize("expired", ["usage", "review"])
def test_expired_price_is_historical_only(expired):
    use, saved, events, *rest = records(route())
    if expired == "usage":
        use["active"] = False
    else:
        events[0].valid_until = reviews.now() - timedelta(hours=1)
    current = reviews._evaluate(use, saved, events, *rest)
    assert current["status"] == "expired" and current["estimate"] is None
    old = reviews._evaluate(use, saved, events, *rest, history={1: use})
    assert old["estimate"] is None and old["historical_estimate"]["unit_cost_usd"] == 23.14
