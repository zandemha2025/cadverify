"""Two corrected inspections can share a use without sharing their reviewers."""

import asyncio
import json
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from src.imports import quality
from src.imports.contracts import Preview
from src.imports.reconcile import reconcile, row_digest
from src.imports.samples import sample
from src.services import quality as cases
from src.services.quality import _inspection
from src.services.usage_access import now

from tests.test_import_staging import unpack

USE = {"id": "usage-1", "version": 1}
SCOPE = {"site": "SITE-A", "part": "000017", "revision": "B", "quantity": 10}
ACTIONS = ("read", "write", "quality")


def grants(*people):
    return {
        (USE["id"], person, action): (SimpleNamespace(id=f"{person}-{action}"), "admin")
        for person in people for action in ACTIONS
    }


def approval(person):
    return {"reviewer": person, "grants": [f"{person}-{action}" for action in ACTIONS]}


def incoming():
    return [
        dict(row, usage_id=USE["id"], usage_version="1", disposition="fail", first_article="fail")
        for row in unpack("quality")
    ]


def correct(row, revision="0002"):
    return dict(row, revision=revision, disposition="pass", first_article="pass")


def record(row, binding):
    return SimpleNamespace(
        normalized=row, digest=row_digest(row), approval=binding, cursor="check", event_cursor="check",
        training=False, event_training=False, hours=24, as_of=now(),
    )


def test_lot_reader_cannot_apply_the_first_review_to_a_second_characteristic():
    a, b = [correct(row) for row in incoming()]
    b.update(lot=a["lot"], characteristic="width")
    first = record(a, {"sha256": row_digest(a), **approval(1)})
    second = record(b, {"sha256": row_digest(b), **approval(2)})
    assert not _inspection([first, second], grants(1, 2), USE, SCOPE)["held"]
    assert _inspection([first, second], grants(1), USE, SCOPE)["held"]
    assert _inspection([second, first], grants(2), USE, SCOPE)["held"]


def test_planning_uses_all_required_reviewers_in_one_lookup(monkeypatch):
    rows = [
        quality.InspectionRow(row, row_digest(row), {"sha256": row_digest(row), **approval(actor)})
        for actor, row in enumerate(map(correct, incoming()), 1)
    ]
    calls = []
    live = grants(1, 2)

    async def observed(session, org, reviewers):
        calls.append(reviewers)
        return live

    monkeypatch.setattr(cases, "_grants", observed)
    assert not asyncio.run(cases.planning_inspections_held(None, "org", USE["id"], rows, now()))
    assert calls == [{(USE["id"], 1), (USE["id"], 2)}]
    for person in [1, 2]:
        live = grants(person)
        assert asyncio.run(cases.planning_inspections_held(None, "org", USE["id"], rows, now()))


@pytest.mark.parametrize("change", ["other_lot", "revision", "legacy", "absent", "reissued"])
def test_only_the_same_inspection_and_current_grant_ids_supply_a_review(change):
    a, b = [correct(row) for row in incoming()]
    bound = {"sha256": row_digest(a), **approval(1)}
    current = grants(1)
    assert not _inspection([record(a, bound)], current, USE, SCOPE)["held"]
    if change == "other_lot":
        a = b
    elif change == "revision":
        a = correct(a, "0003")
    elif change == "legacy":
        bound = approval(1)
    elif change == "absent":
        bound = None
    else:
        current[USE["id"], 1, "quality"][0].id = "replacement"
    assert _inspection([record(a, bound)], current, USE, SCOPE)["held"]


def stage(rows, previous=None, saved=None):
    body = Preview.model_validate({
        **sample("quality"), "format": "json", "content": json.dumps(rows), "expected_rows": len(rows)
    })
    records, result = reconcile(body, previous or {}, {})
    assert result["publishable"], result["rejects"]
    scopes, bindings = quality.required_reviews(
        records, previous or {}, datetime.fromisoformat(body.as_of), result["issues"], saved or {}
    )
    assert not result["issues"]
    return {r["source_key"]: r for r in records}, scopes, bindings


def sign(monkeypatch, scopes, bindings, person):
    async def authorize(session, ctx, usage):
        assert usage == USE["id"]
        return approval(ctx.user_id)

    monkeypatch.setattr(quality, "authorization", authorize)
    return asyncio.run(quality.approve_rows(None, SimpleNamespace(user_id=person), scopes, bindings))


def test_independent_lots_keep_their_grants_and_immutable_review_history(monkeypatch):
    a, b = incoming()
    a_key, b_key = a["source_key"], b["source_key"]
    initial, scopes, first = stage([a, b])
    assert not scopes
    a = dict(correct(a), event_time=sample("quality")["as_of"])
    one, scopes, pending = stage([a, b], initial, first)
    assert scopes == {USE["id"]: [a_key]}
    saved = sign(monkeypatch, scopes, pending, 1)
    earlier = json.dumps(saved, sort_keys=True)
    b = dict(correct(b), event_time=sample("quality")["as_of"])
    both, scopes, pending = stage([b, a], one, saved)
    assert scopes == {USE["id"]: [b_key]}
    current = sign(monkeypatch, scopes, pending, 2)
    assert json.dumps(saved, sort_keys=True) == earlier
    assert current[a_key] == saved[a_key] and current[b_key]["reviewer"] == 2
    for only_live, held in [(1, [False, True]), (2, [True, False])]:
        verdicts = [
            _inspection([record(both[k]["normalized"], current[k])], grants(only_live), USE, SCOPE)
            for k in [a_key, b_key]
        ]
        assert [v["held"] for v in verdicts] == held
    _, scopes, replay = stage([a, b], both, current)
    assert not scopes and replay == current
    _, scopes, _ = stage([a, b], both, {})
    assert scopes == {USE["id"]: [a_key, b_key]}, "Legacy approvals cannot sign either lot"


def test_revised_correction_needs_an_independent_review_before_its_effective_date(monkeypatch):
    a = incoming()[0]
    original, _, initial = stage([a])
    today = datetime.fromisoformat(sample("quality")["as_of"])
    a = dict(correct(a), event_time=(today - timedelta(hours=3)).isoformat())
    corrected, scopes, pending = stage([a], original, initial)
    saved = sign(monkeypatch, scopes, pending, 1)
    later = dict(a, revision="0003", certificate="replacement", event_time=today.isoformat())
    for row in [later, dict(later, valid_from=(today + timedelta(hours=1)).isoformat())]:
        _, scopes, bindings = stage([row], corrected, saved)
        assert scopes == {USE["id"]: [a["source_key"]]}
        assert "reviewer" not in bindings[a["source_key"]]


def test_deviation_covers_only_the_reviewed_parent_revision(monkeypatch):
    a, b = incoming()
    key = a["source_key"]
    today = datetime.fromisoformat(sample("quality")["as_of"])
    deviation = {
        "source_key": "waiver", "revision": "1", "kind": "deviation", "disposition": "deviation",
        "parent_key": key, "authority": "ticket-1", "valid_until": (today + timedelta(days=2)).isoformat(),
        "event_time": today.isoformat(),
        **{k: a[k] for k in ("usage_id", "usage_version", "site_id", "lot", "part_id", "drawing")},
    }
    prior, scopes, bindings = stage([a, deviation])
    assert scopes == {USE["id"]: ["waiver"]}
    signed = sign(monkeypatch, scopes, bindings, 1)
    waiver = record(prior["waiver"]["normalized"], signed["waiver"])
    parent = record(prior[key]["normalized"], signed[key])
    assert not _inspection([waiver, parent], grants(1), USE, SCOPE)["held"]
    assert _inspection([parent, waiver], grants(2), USE, SCOPE)["held"]
    replacement = grants(1)
    replacement[USE["id"], 1, "quality"][0].id = "new-assignment"
    assert _inspection([parent, waiver], replacement, USE, SCOPE)["held"]
    deadline = datetime.fromisoformat(deviation["valid_until"])
    assert not cases._imports_held([waiver, parent], grants(1), USE["id"], deadline - timedelta(microseconds=1))
    assert cases._imports_held([waiver, parent], grants(1), USE["id"], deadline)
    assert _inspection([waiver], grants(1), USE, SCOPE)["held"]
    assert _inspection([record(b, {"sha256": row_digest(b)}), waiver], grants(1), USE, SCOPE)["held"]

    changed = dict(a, revision="0002", result="26.50", event_time=today.isoformat())
    revised, scopes, pending = stage([changed, deviation], prior, signed)
    assert scopes == {USE["id"]: ["waiver"]}
    changed_parent = record(revised[key]["normalized"], pending[key])
    assert _inspection([changed_parent, waiver], grants(1), USE, SCOPE)["held"]
    renewed = sign(monkeypatch, scopes, pending, 2)
    fresh = record(revised["waiver"]["normalized"], renewed["waiver"])
    assert not _inspection([changed_parent, fresh], grants(2), USE, SCOPE)["held"]
