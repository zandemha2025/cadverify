"""Read the exact version, including at release time, through a disposable PostgreSQL database."""

import json
import time

import pytest
from sqlalchemy import event, select, text, update
from sqlalchemy.exc import DBAPIError
from src.db.engine import get_engine, get_session_factory
from src.db.quality import QualityEvent
from src.db.usages import PartUsage
from src.services import quality

from tests import test_quality_cases_pg as q

plant, lots, pytestmark = q.plant, q.lots, q.pytestmark


async def _accepted(api, usage, lot="LOT-3"):
    opened = await q.u.post(api["owner"], q.BASE, {**q.start(usage), "lot": lot})
    path = q.BASE + "/" + opened["id"]
    data = q.certificate(1)
    data["certificate"]["lot"] = lot
    await q.u.post(api["owner"], path + "/events", data)
    current = await q.u.post(api["quality"], path + "/events", q.command(2, "accept"))
    assert current["eligible"]
    return path, current


async def test_read_exact_evidence_after_replacement(lots):
    api, usage, owner, route, grant = lots
    path, accepted = await _accepted(api, usage)
    writer = api["owner"]
    later = await q.u.post(writer, path + "/events", q.command(3, "replacement"))
    old = (await writer.get(path + "/export?version=3")).json()
    assert old["version"] == 3 and old["certificate"] == accepted["certificate"]
    assert max(entry["version"] for entry in old["history"]) == 3
    assert old["historical"] and not old["eligible"] and old["latest_version"] == 4
    assert old["snapshot_sha256"] == accepted["snapshot_sha256"]
    assert old["provenance"] == "member_reference" and not old["issuer_authenticated"]
    assert old["inspection_at_record"] == accepted["inspection"]
    assert later["certificate"] is None and not later["eligible"]
    assert (await writer.get(path + "?version=12")).status_code == 404
    assert (await writer.get(path + "/export?version=0")).status_code == 422
    assert (await api["other"].get(path + "/export?version=3")).status_code == 404
    await q.u.post(owner, route + "/grants/" + grant["id"] + "/revoke", q.u.cmd(reason="Reassigned"), 200)
    assert (await api["quality"].get(path + "/export?version=3")).status_code == 404


async def test_replacement_preserves_failed_evidence_and_blocks_waiver(lots):
    api, usage, *_ = lots
    writer = api["owner"]
    item = await q.u.post(writer, q.BASE, q.start(usage))
    endpoint = q.BASE + "/" + item["id"] + "/events"
    data = q.certificate(1)
    data["certificate"]["measured"] = "12.3"
    await q.u.post(writer, endpoint, data)
    result = await q.u.post(writer, endpoint, q.command(2, "replacement"))
    assert not result["certificate"] and result["status"] == "missing"
    assert not result["can_request_exception"]
    assert (
        await writer.post(endpoint, json=q.command(3, "exception", quantity=5, expires=q.day(2)))
    ).status_code == 409


async def test_quality_filter_and_batched_read_cost(lots):
    api, usage, *_ = lots
    writer = api["owner"]
    for i in range(25):
        await _accepted(api, usage, "approved-" + str(i))
    for i in range(25):
        await q.u.post(writer, q.BASE, {**q.start(usage), "lot": "pending-" + str(i)})
    calls = 0

    def count(*args):
        nonlocal calls
        calls += 1

    engine = get_engine().sync_engine
    event.listen(engine, "before_cursor_execute", count)
    start = time.perf_counter()
    try:
        result = (await writer.get(q.BASE + "?limit=25&eligible=true")).json()
    finally:
        event.remove(engine, "before_cursor_execute", count)
    print(
        "quality reads",
        calls,
        "returned",
        len(result["cases"]),
        "seconds",
        round(time.perf_counter() - start, 4),
    )
    assert len(result["cases"]) == 25 and result["next_offset"] is None
    assert all(item["eligible"] for item in result["cases"])
    assert calls <= 15


async def test_corrupt_journal_entry_cannot_stay_eligible(lots):
    api, usage, *_ = lots
    path, item = await _accepted(api, usage)
    async with get_session_factory()() as db:
        row = await db.get(QualityEvent, (usage["org_id"], item["id"], 3))
        changed = {**row.snapshot, "certificate": {**row.snapshot["certificate"], "measured": "12.0"}}
        await db.execute(
            update(QualityEvent)
            .filter_by(org_id=usage["org_id"], case_id=item["id"], version=3)
            .values(snapshot=changed)
        )
        await db.commit()
    current = (await api["owner"].get(path)).json()
    assert not current["eligible"] and current["status"] == "held"
    assert (await api["owner"].get(path + "/export?version=3")).status_code == 409
    assert (await api["owner"].post(path + "/events", json=q.command(3, "replacement"))).status_code == 409


async def _assess(usage):
    async with get_session_factory()() as db:
        return await quality.release_assessment(db, usage, lock=True)


async def _bind(owner, path, quantity=40, spec="Spec 27 v2"):
    response = await owner.patch(
        path,
        json=q.u.cmd(requirements={"quality": {"lot": "LOT-3", "specification": spec}, "quantity": quantity}),
    )
    assert response.status_code == 200, response.text[:400]
    return response.json()


async def test_old_acceptance_stays_signed_but_cannot_release_a_later_inspection(lots, monkeypatch):
    api, _, owner, path, _ = lots
    usage = await _bind(owner, path)
    writer = api["owner"]
    case = await q.u.post(writer, q.BASE, q.start(usage))
    detail = q.BASE + "/" + case["id"]
    evidence = q.certificate(1)
    evidence["certificate"]["inspected"] = q.day(-1)
    reason = "Inspection date is after the certificate issue date."
    checks = quality._failures
    with monkeypatch.context() as legacy:
        # Recreate an independently accepted record under the earlier date rule.
        legacy.setattr(quality, "_failures", lambda *args: [r for r in checks(*args) if r != reason])
        await q.u.post(writer, detail + "/events", evidence)
        accepted = await q.u.post(api["quality"], detail + "/events", q.command(2, "accept"))
        assert accepted["eligible"] and not (await _assess(usage))["blocked"]

    receipt = (await writer.get(detail + "/export")).json()
    assert receipt["decision"] == "accept" and receipt["integrity"] and not receipt["eligible"]
    assert receipt["snapshot_sha256"] == accepted["snapshot_sha256"] and reason in receipt["reasons"]
    assert not (await writer.get(q.BASE + "?eligible=true")).json()["cases"]
    assessed = await _assess(usage)
    assert assessed["blocked"] and assessed["reason"] == reason


async def test_release_requires_exact_declared_lot_and_live_reviewer(lots):
    api, usage, owner, path, grant = lots
    clear = await _assess(usage)
    assert clear["status"] == "not_required" and not clear["blocked"]
    await _accepted(api, usage)
    unknown = await _assess(usage)
    assert unknown["status"] == "unresolved" and unknown["blocked"]
    changed = await _bind(owner, path)
    assert (await _assess(changed))["blocked"]
    await _accepted(api, changed, "SIBLING")
    assert (await _assess(changed))["blocked"]
    endpoint, _ = await _accepted(api, changed)
    good = await _assess(changed)
    assert good["required"] and good["status"] == "current" and not good["blocked"]
    assert good["evidence_sha256"] and "certificate" not in good
    await q.u.post(api["owner"], q.BASE, {**q.start(changed), "lot": "other"})
    assert await _assess(changed) == good
    await q.u.post(api["owner"], endpoint + "/events", q.certificate(3))
    pending = await _assess(changed)
    assert pending["blocked"] and pending["evidence_sha256"] != good["evidence_sha256"]
    await q.u.post(api["quality"], endpoint + "/events", q.command(4, "accept"))
    refreshed = await _assess(changed)
    assert not refreshed["blocked"] and refreshed["evidence_sha256"] != good["evidence_sha256"]
    await q.u.post(owner, path + "/grants/" + grant["id"] + "/revoke", q.u.cmd(2, reason="Reassigned"), 200)
    assert (await _assess(changed))["blocked"]


async def test_exception_cannot_supply_release_evidence(lots):
    api, _, owner, path, _ = lots
    changed = await _bind(owner, path)
    item = await q.u.post(api["owner"], q.BASE, q.start(changed))
    endpoint = q.BASE + "/" + item["id"] + "/events"
    await q.u.post(api["owner"], endpoint, q.command(1, "exception", quantity=3, expires=q.day(2)))
    result = await q.u.post(api["quality"], endpoint, q.command(2, "accept"))
    assert result["status"] == "exception" and result["exception"]["quantity"] == 3
    assert (await _assess(changed))["blocked"]


async def test_inspection_at_decision_survives_later_import(lots):
    api, _, owner, route, _ = lots
    usage = await _bind(owner, route)
    writer = api["owner"]
    path, item = await _accepted(api, usage)
    assert not (await _assess(usage))["blocked"]
    data, rows = q.staging.editable("quality")
    data["allowed_sites"] = [usage["site"]]
    for row in rows:
        row.update(
            site_id=usage["site"],
            part_id=usage["design"]["part_number"],
            usage_id=usage["id"],
            usage_version=str(usage["version"]),
        )
    rows[0].update(lot="private-other-lot", certificate="private-other-certificate")
    rows[1]["lot"] = "LOT-3"
    data["content"] = json.dumps(rows)
    batch = await q.staging.stage(writer, data)
    assert batch["publishable"]
    await q.staging.publish(writer, batch)
    held = await _assess(usage)
    assert held["blocked"] and "private-other" not in json.dumps(held)
    latest = (await writer.get(path + "/export?version=3")).json()
    assert latest["inspection"]["held"] and latest["inspection_at_record"] == item["inspection"]
    frozen = await q.u.post(writer, path + "/events", q.certificate(3))
    await q.u.post(writer, path + "/events", q.command(4, "replacement"))
    version = (await writer.get(path + "/export?version=4")).json()
    assert "private-other" not in json.dumps(version)
    assert version["inspection_at_record"] == frozen["inspection"]
    assert version["inspection_at_record"]["inspections"][0]["result"] == rows[1]["result"]


async def test_declaration_scopes_case_writes_and_filter(lots):
    api, _, owner, route, _ = lots
    usage = await _bind(owner, route)
    writer = api["owner"]
    for patch in ({"quantity": 39}, {"specification": "wrong version"}, {"issuer_authenticated": True}):
        response = await writer.post(q.BASE, json={**q.start(usage), **patch})
        assert response.status_code == 422
    await _accepted(api, usage)
    url = q.BASE + "?usage_id=" + usage["id"]
    assert len((await writer.get(url)).json()["cases"]) == 1
    assert (await writer.get(url)).json()["can_create"]
    assert not (await api["quality"].get(url)).json()["can_create"]
    assert (await writer.get(q.BASE + "?usage_id=another")).status_code == 404
    for name in ("viewer", "other"):
        assert (await api[name].get(url)).status_code == 404


async def test_unbound_import_cannot_be_silently_ignored(lots):
    api, usage, *_ = lots
    owner = api["owner"]
    data, rows = q.staging.editable("quality")
    data["allowed_sites"] = [usage["site"]]
    for row in rows:
        row.update(
            site_id=usage["site"],
            part_id=usage["design"]["part_number"],
            usage_id=usage["id"],
            usage_version=str(usage["version"]),
        )
    data["content"] = json.dumps(rows)
    batch = await q.staging.stage(owner, data)
    await q.staging.publish(owner, batch)
    check = await _assess(usage)
    assert check["status"] == "unresolved" and check["blocked"]


async def test_quality_changes_wait_for_the_release_transaction(lots):
    api, _, owner, route, _ = lots
    usage = await _bind(owner, route)
    endpoint, _ = await _accepted(api, usage)
    async with get_session_factory()() as db:
        previous = await quality.release_assessment(db, usage, lock=True)
        assert not previous["blocked"]
        async with get_session_factory()() as writer:
            await writer.execute(text("SET LOCAL lock_timeout = '250ms'"))
            with pytest.raises(DBAPIError) as blocked:
                await writer.execute(
                    select(PartUsage.id).filter_by(org_id=usage["org_id"], id=usage["id"]).with_for_update()
                )
            assert blocked.value.orig.sqlstate == "55P03"
    await q.u.post(api["owner"], endpoint + "/events", q.command(3, "replacement"))
    assert (await _assess(usage))["blocked"]
