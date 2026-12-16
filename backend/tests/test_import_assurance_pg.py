"""Adverse signed HTTP journeys with only a local database and invented records."""

import json
import os
from datetime import timedelta

import pytest
from sqlalchemy import text
from src.db.engine import get_session_factory
from src.imports.samples import sample
from src.services.usage_access import now

from tests import test_import_staging_pg as f
from tests import test_quality_cases_pg as q
from tests.test_usages_pg import API, body, grant, post

plant = f.plant
exchange = f.exchange
lots = q.lots
pytestmark = f.pytestmark


async def admin(plant, role):
    async with get_session_factory()() as db:
        await db.execute(
            text("UPDATE memberships SET org_role='admin' WHERE org_id=:org AND user_id=:uid"),
            {"org": plant[0]["org"], "uid": plant[1][role]},
        )
        await db.commit()


async def linked(plant, site):
    usage = await post(plant[2]["owner"], API, body(plant[3], site))
    return {
        "usage_id": usage["id"],
        "usage_version": "1",
        "drawing": usage["design"]["revision"],
        "site_id": site,
        "part_id": usage["design"]["part_number"],
    }


async def issue(owner, scope, *, preview=False):
    body = {
        "sector": "spares",
        "inputs": f.inputs_for("spares"),
        "usage_id": scope["usage_id"],
        "usage_version": 1,
    }
    if preview:
        return await post(owner, "/api/v1/planning/preview", body, 200)
    return await post(owner, "/api/v1/planning/scenarios", {**body, "title": "Source probe"})


async def read(owner, saved):
    response = await owner.get("/api/v1/planning/scenarios/" + saved["id"])
    assert response.status_code == 200
    return response.json()


def packet(data, rows):
    return {**data, "content": json.dumps(rows), "expected_rows": len(rows), "format": "json"}


@pytest.mark.parametrize("source,old_version", [("mes", None), ("sourcing", None), ("sourcing", 2)])
async def test_older_reconciliation_cannot_publish_replay_or_restore(exchange, monkeypatch, source, old_version):
    from src.imports import service

    owner = exchange["owner"]
    payload = sample(source)
    # Recreate the original digest contract and the earlier sourcing comparison rules marker.
    with monkeypatch.context() as old:
        if old_version is None:
            old.delitem(service.RECONCILIATION_VERSIONS, source)
        else:
            old.setitem(service.RECONCILIATION_VERSIONS, source, old_version)
        original = await f.publish(owner, await f.stage(owner, payload))
        pending = await f.stage(owner, {**payload, "cursor": "second-preview"})
        assert pending["publishable"]

    for receipt in (original, pending):
        detail = (await owner.get(f.path(receipt))).json()
        assert detail["status"] == "blocked" and not detail["fresh"] and not detail["publishable"]
        assert detail["file_sha256"] == receipt["file_sha256"] and detail["summary"] == receipt["summary"]
        denied = await owner.post(f.path(receipt) + "/publish", json={"digest": receipt["digest"]})
        assert denied.status_code == 409
    assert (await owner.get(f.path(original))).json()["active"]

    checked = await f.stage(owner, payload)
    assert checked["publishable"] and checked["id"] != original["id"]
    assert checked["digest"] != original["digest"] and checked["file_sha256"] == original["file_sha256"]
    assert checked["counts"]["unchanged"] == payload["expected_rows"]
    current = await f.publish(owner, checked)
    assert current["active"] and current["fresh"] and current["applied"] == 0
    assert (await f.stage(owner, payload))["id"] == current["id"]
    assert (await f.publish(owner, current))["applied"] == 0
    assert not (await owner.get(f.path(current))).json()["can_restore"]
    rollback = await owner.post(
        f.path(current) + "/restore", json={"digest": current["digest"], "reason": "old checks"}
    )
    assert rollback.status_code == 409 and (await owner.get(f.path(current))).json()["active"]
    archived = (await owner.get(f.path(original) + "/rows")).json()["rows"]
    assert len(archived) == payload["expected_rows"]


@pytest.mark.parametrize(
    "column", ["tombstone=true", "status='duplicate'", "revision='revised'", "original_unit='KG'"]
)
async def test_modified_staging_metadata_must_not_reach_the_active_snapshot(exchange, plant, column):
    owner = exchange["owner"]
    batch = await f.stage(owner, sample("sap"))
    async with get_session_factory()() as db:
        await db.execute(
            text(f"UPDATE import_rows SET {column} WHERE batch_id=:bid AND row_no=1"), {"bid": batch["id"]}
        )
        await db.commit()
    response = await owner.post(f.path(batch) + "/publish", json={"digest": batch["digest"]})
    assert response.status_code == 409
    assert await f.inspect(plant[0]["org"]) == ([1, 5, 0, 0], None)


async def test_snapshot_change_only_invalidates_related_usage_and_keeps_row_lineage(exchange, plant):
    owner = exchange["owner"]
    a, b = [await linked(plant, x) for x in ("SITE-A", "SITE-B")]
    data, rows = f.editable("sourcing")
    data["allowed_sites"].append("SITE-B")
    rows[0].update(a)
    rows[1].update(b)
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    saved_a, saved_b = await issue(owner, a), await issue(owner, b)
    rows[0].update(revision="0002", event_time=data["as_of"], unit_price="7.75")
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    assert (await read(owner, saved_a))["stale"]
    surviving = await read(owner, saved_b)
    assert not surviving["stale"]
    (source,) = surviving["evidence"]["sources"]
    assert source["linked_rows"] == 1 and source["mapping_version"] == "v1"
    assert "7.75" not in json.dumps(source) and "Shop-001" not in json.dumps(source)


async def test_quality_hold_for_one_site_does_not_affect_same_lot_elsewhere(exchange, plant):
    owner = exchange["owner"]
    a, b = [await linked(plant, x) for x in ("SITE-A", "SITE-B")]
    data, rows = f.editable("quality")
    data["allowed_sites"].append("SITE-B")
    rows[0].update(a, lot="shared")
    rows[1].update(b, lot="shared")
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    first = (await issue(owner, a, preview=True))["evidence"]["sources"][0]
    second = (await issue(owner, b, preview=True))["evidence"]["sources"][0]
    assert not first["held"] and second["held"]
    rows[0].update(revision="0002", event_time=data["as_of"], disposition="fail")
    next_batch = await f.publish(owner, await f.stage(owner, packet(data, rows)))
    assert not (await owner.get(f.path(next_batch))).json()["can_restore"]
    response = await owner.post(
        f.path(next_batch) + "/restore",
        json={"digest": next_batch["digest"], "reason": "Attempt to clear Site A"},
    )
    assert response.status_code == 409


async def test_hold_cannot_move_to_another_lot_instead_of_receiving_a_review(exchange, plant):
    owner = exchange["owner"]
    ref = await linked(plant, "SITE-A")
    data, rows = f.editable("quality")
    for row in rows:
        row.update(ref)
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    rows[1].update(lot="other", revision="0002", event_time=data["as_of"])
    rows[0].update(lot="H-02", revision="0002", event_time=data["as_of"])
    draft = await f.stage(owner, packet(data, rows))
    assert not draft["publishable"]


async def test_independent_quality_authority_clears_only_the_exact_failed_inspection(exchange, plant):
    owner, reviewer = exchange["owner"], exchange["quality"]
    ref = await linked(plant, "SITE-A")
    data, rows = f.editable("quality")
    for row in rows:
        row.update(ref)
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    before = await issue(owner, ref)
    rows[1].update(revision="0002", event_time=data["as_of"], first_article="pass", disposition="pass")
    draft = await f.stage(owner, packet(data, rows))
    assert draft["publishable"]
    url = f.path(draft) + "/publish"
    assert (await owner.post(url, json={"digest": draft["digest"]})).status_code == 403
    await admin(plant, "quality")
    access = API + "/" + ref["usage_id"]
    for action in ("read", "write"):
        await grant(plant[2]["owner"], access, plant[1]["quality"], action)
    assert (await reviewer.post(url, json={"digest": draft["digest"]})).status_code == 403
    await grant(plant[2]["owner"], access, plant[1]["quality"], "quality")
    published = await f.publish(reviewer, draft)
    assert published["summary"]["held_lots"] == []
    assert (await read(owner, before))["stale"]
    assert not (await issue(owner, ref, preview=True))["evidence"]["sources"][0]["held"]


def linked_quality_records(usage):
    data, rows = f.editable("quality")
    data["allowed_sites"] = [usage["site"]]
    for row in rows:
        row.update(
            usage_id=usage["id"], usage_version=str(usage["version"]), site_id=usage["site"],
            part_id=usage["design"]["part_number"], drawing=usage["design"]["revision"],
        )
    return data, rows


@pytest.mark.parametrize("revoked", ["quality", "engineering"])
async def test_quality_reviewer_loss_follows_only_its_corrected_lot(lots, plant, revoked):
    api, usage, access_owner, path, first_grant = lots
    owner = api["owner"]
    for name in ("quality", "engineering"):
        await admin(plant, name)
        await grant(access_owner, path, plant[1][name], "write")
    await grant(access_owner, path, plant[1]["engineering"], "read")
    second_grant = await grant(access_owner, path, plant[1]["engineering"], "quality")
    data, rows = linked_quality_records(usage)
    rows[0].update(disposition="fail", first_article="fail")
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    cases = []
    for row, reviewer, authority in zip(rows, ("quality", "engineering"), (first_grant, second_grant), strict=True):
        row.update(revision="0002", event_time=data["as_of"], disposition="pass", first_article="pass")
        draft = await f.stage(owner, packet(data, rows))
        await f.publish(api[reviewer], draft)
        case = await post(owner, q.BASE, {**q.start(usage), "lot": row["lot"]})
        assert not case["inspection"]["held"]
        cases.append(case)
        if reviewer == revoked:
            await post(access_owner, path + "/grants/" + authority["id"] + "/revoke", f.cmd(reason="Changed"), 200)
            await grant(access_owner, path, plant[1][reviewer], "quality")
            current = (await owner.get(q.BASE + "/" + case["id"])).json()
            assert current["inspection"]["held"]

    for original, name in zip(cases, ("quality", "engineering"), strict=True):
        archived = (await owner.get(q.BASE + "/" + original["id"] + "/export?version=1")).json()
        assert archived["inspection"]["held"] == (name == revoked)
        assert archived["inspection_at_record"] == original["inspection"]
        assert archived["inspection_changed"] == (name == revoked)
        assert not archived["release_authorized"]
    preview = await issue(owner, {"usage_id": usage["id"]}, preview=True)
    assert next(s for s in preview["evidence"]["sources"] if s["source"] == "quality")["held"]


async def test_legacy_usage_review_is_historical_until_independently_rechecked(lots, plant, monkeypatch):
    from src.imports import service

    api, usage, access_owner, path, _ = lots
    owner, reviewer = api["owner"], api["quality"]
    await admin(plant, "quality")
    await grant(access_owner, path, plant[1]["quality"], "write")
    data, rows = linked_quality_records(usage)
    with monkeypatch.context() as old:
        old.delitem(service.RECONCILIATION_VERSIONS, "quality")
        await f.publish(owner, await f.stage(owner, packet(data, rows)))
        rows[1].update(revision="0002", event_time=data["as_of"], disposition="pass", first_article="pass")
        payload = packet(data, rows)
        prior = await f.publish(reviewer, await f.stage(owner, payload))
    # Restore the shape of a pre-migration approval using the same real, still-active grants.
    async with get_session_factory()() as db:
        batch = await db.get(f.ImportBatch, (usage["org_id"], prior["id"]))
        settings = dict(batch.settings)
        exact = settings.pop("quality_rows")[rows[1]["source_key"]]
        settings["quality_reviews"] = {usage["id"]: {k: exact[k] for k in ("reviewer", "grants")}}
        settings["quality_scopes"] = [usage["id"]]
        batch.settings = settings
        await db.commit()
    frozen = (await owner.get(f.path(prior))).json()
    assert not frozen["fresh"] and frozen["status"] == "blocked"
    case = await post(owner, q.BASE, {**q.start(usage), "lot": rows[1]["lot"]})
    assert case["inspection"]["held"]
    draft = await f.stage(owner, payload)
    assert draft["digest"] != prior["digest"] and draft["file_sha256"] == prior["file_sha256"]
    assert (await owner.get(f.path(draft))).json()["independent_quality_review"]
    assert (await owner.post(f.path(draft) + "/publish", json={"digest": draft["digest"]})).status_code == 403
    refreshed = await f.publish(reviewer, draft)
    assert refreshed["applied"] == 0 and refreshed["fresh"]
    assert not (await owner.get(f.path(refreshed))).json()["can_restore"]
    latest = (await owner.get(q.BASE + "/" + case["id"])).json()
    assert not latest["inspection"]["held"] and not latest["release_authorized"]
    assert latest["inspection_at_record"] == case["inspection"]
    assert (await owner.get(f.path(prior))).json()["summary"] == frozen["summary"]


async def test_not_yet_effective_inspection_cannot_count_as_evidence(lots):
    api, usage, *_ = lots
    owner = api["owner"]
    case = await post(owner, q.BASE, q.start(usage))
    path = q.BASE + "/" + case["id"]
    await post(owner, path + "/events", q.certificate(1))
    await post(api["quality"], path + "/events", q.command(2, "accept"))
    data, rows = f.editable("quality")
    data["allowed_sites"] = [usage["site"]]
    rows[0].update(
        site_id=usage["site"],
        part_id=usage["design"]["part_number"],
        usage_id=usage["id"],
        usage_version="1",
        lot="LOT-3",
        valid_from=(now() + timedelta(days=1)).isoformat(),
    )
    await f.publish(owner, await f.stage(owner, packet(data, rows[:1])))
    receipt = (await owner.get(path + "/export")).json()
    assert receipt["inspection"]["held"] and not receipt["eligible"]
    assert not receipt["inspection"]["inspections"][0]["current"]


async def test_sandbox_does_not_borrow_the_previous_revision_description(exchange, plant, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("ENABLE_LOCAL_IMPORT_SANDBOX", "1")
    monkeypatch.setenv("LOCAL_IMPORT_SIGNING_KEY", os.urandom(32).hex())
    owner, reviewer = exchange["owner"], exchange["quality"]
    await admin(plant, "quality")
    data, rows = f.editable()
    batch = await f.publish(owner, await f.stage(owner, packet(data, rows)))
    command = {
        "digest": batch["digest"],
        "key": "000017",
        "new_description": "Rehearsal A",
        "ticket": "TEST-1",
        "command_id": "first",
    }
    url = f.path(batch) + "/proposals"
    proposed = await post(owner, url, command)
    endpoint = url + "/" + proposed["id"]
    signed = await post(
        reviewer,
        endpoint + "/review",
        {"signature": proposed["signature"], "decision": "review", "reason": "local"},
        200,
    )
    applied = await post(
        owner,
        endpoint + "/simulate",
        {"signature": signed["signature"], "authorize_local_simulation": True},
        200,
    )
    assert applied["readback"] == "Rehearsal A"
    rows[0].update(revision="0002", event_time=data["as_of"], description="New ERP description")
    newer = await f.publish(owner, await f.stage(owner, packet(data, rows)))
    fresh = await post(
        owner,
        f.path(newer) + "/proposals",
        {**command, "digest": newer["digest"], "new_description": "Rehearsal B", "command_id": "next"},
    )
    assert fresh["statement"]["old"] == "New ERP description"
    assert fresh["statement"]["revision"] == "0002"
    assert fresh["statement"]["source_sha256"] != signed["statement"]["source_sha256"]


@pytest.mark.parametrize("cause", ["expired", "revoked"])
async def test_time_bounded_deviation_reopens_on_expiry_or_authority_loss(
    exchange, plant, monkeypatch, cause
):
    from src.imports import service

    owner, reviewer = exchange["owner"], exchange["quality"]
    ref = await linked(plant, "SITE-A")
    await admin(plant, "quality")
    access = API + "/" + ref["usage_id"]
    for action in ("read", "write", "quality"):
        authority = await grant(plant[2]["owner"], access, plant[1]["quality"], action)
    data, rows = f.editable("quality")
    for row in rows:
        row.update(ref)
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    end = now() + timedelta(hours=3)
    exception = {
        **ref,
        "source_key": "local-bound",
        "kind": "deviation",
        "disposition": "deviation",
        "authority": "REF-001",
        "revision": "0001",
        "event_time": data["as_of"],
        "valid_until": end.isoformat(),
        "parent_key": rows[1]["source_key"],
        "lot": "H-02",
    }
    draft = await f.stage(owner, packet(data, [*rows, exception]))
    assert draft["publishable"]
    assert (await owner.post(f.path(draft) + "/publish", json={"digest": draft["digest"]})).status_code == 403
    published = await f.publish(reviewer, draft)
    assert not published["summary"]["release_authorized"]
    baseline = await issue(owner, ref)
    assert not baseline["stale"]
    source = baseline["evidence"]["sources"][0]
    assert not source["held"] and source["deviations"] == 1
    if cause == "expired":
        monkeypatch.setattr(service, "now", lambda: end)
    else:
        await post(
            plant[2]["owner"],
            access + "/grants/" + authority["id"] + "/revoke",
            f.cmd(reason="A new reviewer is required"),
            200,
        )
        await grant(plant[2]["owner"], access, plant[1]["quality"], "quality")
    assert (await read(owner, baseline))["stale"]
    assert (await issue(owner, ref, preview=True))["evidence"]["sources"][0]["held"]


async def test_plm_child_change_invalidates_parent_but_unrelated_part_does_not(exchange, plant):
    owner = exchange["owner"]
    ref = await linked(plant, "SITE-A")
    data, rows = f.editable("teamcenter")
    rows[0].update(ref)
    rows.append({**rows[1], "part_id": "000019", "source_key": "unrelated"})
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    baseline = await issue(owner, ref)
    rows[4].update(revision="0002", description="unrelated change", event_time=data["as_of"])
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    assert not (await read(owner, baseline))["stale"]
    rows[3].update(revision="0002", sha256="c" * 64, event_time=data["as_of"])
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    assert (await read(owner, baseline))["stale"]


async def test_net_receipts_do_not_disclose_order_identifiers_or_prices_to_planning(exchange, plant):
    owner = exchange["owner"]
    ref = await linked(plant, "SITE-A")
    data, rows = f.editable()
    for row in rows:
        row.update(ref)
    first = await f.publish(owner, await f.stage(owner, packet(data, rows)))
    evidence = await issue(owner, ref)
    (source,) = evidence["evidence"]["sources"]
    assert source["purchasing"] == [
        {"order_lines": 1, "received": "4", "outstanding": "6", "cancelled": "0", "unit": "EA"}
    ]
    assert "9.25" not in json.dumps(source) and "000070" not in json.dumps(source)
    assert (await owner.get(f.path(first))).json()["lineage"][ref["usage_id"]]["snapshot_hash"] == source[
        "snapshot_hash"
    ]
    rows[4].update(revision="0002", event_time=data["as_of"], quantity="1")
    await f.publish(owner, await f.stage(owner, packet(data, rows)))
    assert (await read(owner, evidence))["stale"]
    newer = (await issue(owner, ref, preview=True))["evidence"]["sources"][0]
    assert newer["purchasing"][0]["received"] == "5" and newer["purchasing"][0]["outstanding"] == "5"


async def test_file_controls_are_bound_to_the_original_preview(exchange, plant):
    owner = exchange["owner"]
    batch = await f.stage(owner, sample("sap"))
    async with get_session_factory()() as db:
        await db.execute(text("UPDATE import_batches SET cursor='other' WHERE id=:bid"), {"bid": batch["id"]})
        await db.commit()
    response = await owner.post(f.path(batch) + "/publish", json={"digest": batch["digest"]})
    assert response.status_code == 409
    assert await f.inspect(plant[0]["org"]) == ([1, 5, 0, 0], None)


async def test_hundred_keys_three_pages_reconcile_after_interruption_and_one_late_revision(exchange, plant):
    owner = exchange["owner"]
    org = plant[0]["org"]
    data, rows = f.editable()
    for i in range(95):
        key = f"{i + 200:06}"
        rows.append({**rows[0], "source_key": key, "part_id": key})
    for i, row in enumerate(rows):
        row.update(page=str(i // 40 + 1), expected_pages="3")
    data.update(
        quantity_totals={"stock/EA": "0", "order/EA": "10", "receipt/EA": "6", "reversal/EA": "2"},
        currency_totals={"USD": "92.50"},
    )

    async def run(cursor, items):
        payload = {**packet(data, items), "cursor": cursor, "expected_rows": 100}
        return await f.stage(owner, payload)

    partial = await run("page-two", rows[:80])
    assert not partial["publishable"] and any("page" in i for i in partial["issues"])
    assert (await f.inspect(org))[1] is None
    broken = await run("bad-unit", [rows[0], {**rows[1], "unit": "UNKNOWN"}, *rows[2:]])
    assert not broken["publishable"] and broken["rejects"][0]["key"] == "000018"
    assert (await f.inspect(org))[1] is None
    previous = None
    for iteration in range(3):
        complete = await run("full", [*rows, rows[-1]])
        assert complete["counts"]["duplicates"] == 1
        result = await f.publish(owner, complete)
        assert result["applied"] == (0 if iteration else 100)
        current = (await f.inspect(org))[1]
        assert previous is None or previous == current
        previous = current
    assert previous
    rows[-1].update(revision="0002", event_time="2020-01-01T00:00:00Z", description="Correction")
    late = await run("stale", rows)
    assert not late["publishable"] and late["rejects"][0]["key"] == "000294"
    rows[-1]["event_time"] = data["as_of"]
    corrected = await f.publish(owner, await run("current", rows))
    assert corrected["applied"] == 1 and corrected["snapshot_hash"] != previous[-1]
    await post(
        owner,
        f.path(corrected) + "/restore",
        {"digest": corrected["digest"], "reason": "Retain original data until the change is explained"},
        200,
    )
    assert (await f.inspect(org))[1] == previous
