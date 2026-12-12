"""File exchange proofs via signed local sessions and a migrated, disposable PostgreSQL cluster."""

import asyncio
import csv
import io
import json
import os
from datetime import timedelta
from typing import get_args

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from src.api.imports import router
from src.api.planning import router as planning_router
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.auth.rate_limit import limiter
from src.db.engine import get_session_factory
from src.db.imports import ImportBatch, ImportRow, Publication, SourceEvent, SourceHead
from src.imports.contracts import Source
from src.imports.samples import sample
from src.planning.samples import inputs_for

from tests import test_usages_pg
from tests.test_usages_pg import API, body, cmd, post

plant = test_usages_pg.plant
pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="Requires migrated PostgreSQL"
    ),
]
BASE = "/api/v1/imports"


def enable_import_lab(monkeypatch):
    # Only the disposable exchange may publish example source rows.
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("RELEASE", "test")
    monkeypatch.setenv("ENABLE_LOCAL_IMPORT_SANDBOX", "1")
    monkeypatch.setenv("LOCAL_IMPORT_SIGNING_KEY", os.urandom(32).hex())


@pytest_asyncio.fixture
async def exchange(plant, monkeypatch):
    enable_import_lab(monkeypatch)
    _, users, _, _, _ = plant
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(router, prefix=BASE)
    app.include_router(planning_router, prefix="/api/v1/planning")
    clients = {
        name: AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
            cookies={COOKIE_NAME: sign(uid)} if uid else {},
        )
        for name, uid in {**users, "guest": None}.items()
    }
    try:
        yield clients
    finally:
        for client in clients.values():
            await client.aclose()


def path(batch):
    return BASE + "/" + batch["id"]


async def stage(client, data):
    return await post(client, BASE + "/preview", data)


async def publish(client, batch):
    return await post(client, path(batch) + "/publish", {"digest": batch["digest"]}, 200)


def editable(source="sap"):
    data = sample(source)
    rows = (
        list(csv.DictReader(io.StringIO(data["content"])))
        if data["format"] == "csv"
        else json.loads(data["content"])
    )
    data["format"] = "json"
    return data, rows


async def inspect(org):
    async with get_session_factory()() as session:
        current = await session.get(SourceHead, (org, "sap"))
        counts = [
            await session.scalar(select(func.count()).select_from(model).filter_by(org_id=org))
            for model in (ImportBatch, ImportRow, SourceEvent, Publication)
        ]
        return counts, None if not current else (current.batch_id, current.cursor, current.snapshot_hash)


async def test_six_local_sources_produce_distinct_reconciliations(exchange):
    owner = exchange["owner"]
    for source in get_args(Source):
        payload = (await owner.get(BASE + "/samples/" + source)).json()
        preview = await stage(owner, payload)
        assert preview["publishable"] and not preview["active"], preview
        signed = await publish(owner, preview)
        assert (
            signed["active"]
            and signed["external_writes"] == 0
            and signed["applied"] == payload["expected_rows"]
        )
        assert signed["status"] == "published" and signed["fresh"]
        assert (await publish(owner, preview))["applied"] == 0
        assert (await stage(owner, payload))["id"] == preview["id"]
        assert len((await owner.get(path(preview) + "/rows?limit=1")).json()["rows"]) == 1
        report = signed["summary"]
        if source == "sap":
            assert report["orders"][0]["received"] == "4" and report["orders"][0]["outstanding"] == "6"
        elif source == "mes":
            assert report["resources"][0]["free_min"] == 330
        elif source == "quality":
            assert report["held_lots"] == ["H-02"] and not report["release_authorized"]
        elif source == "sourcing":
            assert report["comparable_terms"] and len({o["site"] for o in report["offers"]}) == 2
        else:
            assert report["parent_first"] == ["parent", "insert"]
    assert len((await owner.get(BASE)).json()["imports"]) == 6
    page1 = (await owner.get(BASE, params={"limit": 3})).json()
    page2 = (await owner.get(BASE, params={"offset": 3, "limit": 3})).json()
    assert page1["more"] and not page2["more"]
    assert len({row["id"] for row in page1["imports"] + page2["imports"]}) == 6


async def test_retry_race_missing_rows_and_rollback_preserve_old_cursors(exchange, plant):
    org = plant[0]["org"]
    owner = exchange["owner"]
    data, rows = editable()
    data["content"] = json.dumps(rows)
    a, b = await asyncio.gather(stage(owner, data), stage(owner, data))
    assert a["id"] == b["id"] and await inspect(org) == ([1, 5, 0, 0], None)
    first, again = await asyncio.gather(publish(owner, a), publish(owner, a))
    assert sorted([first["applied"], again["applied"]]) == [0, 5]
    assert not (await owner.get(path(first))).json()["can_restore"]
    _, current = await inspect(org)
    for edited in [rows[:-1], [{**rows[0], "description": "new bytes"}, *rows[1:]], rows[1:]]:
        bad = await stage(owner, {**data, "content": json.dumps(edited)})
        assert not bad["publishable"] and bad["status"] == "blocked"
        assert (await owner.post(path(bad) + "/publish", json={"digest": bad["digest"]})).status_code == 409
        assert (await inspect(org))[1] == current
    rows[0].update(description="new description", revision="0002", event_time=data["as_of"])
    next_batch = await stage(owner, {**data, "cursor": "page-2", "content": json.dumps(rows)})
    assert next_batch["counts"]["accepted"] == 1
    shadow = await stage(owner, {**data, "cursor": "parallel", "content": json.dumps(rows)})
    published = await publish(owner, next_batch)
    assert (await owner.get(path(published))).json()["can_restore"]
    assert published["applied"] == 1 and published["snapshot_hash"] != first["snapshot_hash"]
    assert (await owner.post(path(shadow) + "/publish", json={"digest": shadow["digest"]})).status_code == 409
    assert (await inspect(org))[0][2:] == [6, 10]
    old = await owner.get(path(first) + "/rows")
    assert old.json()["rows"][0]["normalized"]["description"] == "Training label holder"
    restored = await post(
        owner, path(next_batch) + "/restore", {"digest": next_batch["digest"], "reason": "rollback"}, 200
    )
    assert restored["status"] == "restored" and (await inspect(org))[1] == current
    assert (await inspect(org))[0][2:] == [6, 10]


async def test_preview_expires_before_publication(exchange, monkeypatch):
    from src.imports import service

    owner = exchange["owner"]
    data = sample("sap")
    ready = await stage(owner, data)
    assert ready["publishable"] and ready["fresh"]
    later = service.now() + timedelta(days=8)
    monkeypatch.setattr(service, "now", lambda: later)
    held = (await owner.get(path(ready))).json()
    assert not held["fresh"] and not held["publishable"]
    assert held["settings"]["freshness_hours"] == 168 and "content" not in held["settings"]
    assert (await owner.post(path(ready) + "/publish", json={"digest": ready["digest"]})).status_code == 409


async def test_expiry_during_publication_rolls_back_every_row(exchange, plant, monkeypatch):
    from src.imports import service

    owner = exchange["owner"]
    ready = await stage(owner, sample("sap"))
    before = await inspect(plant[0]["org"])
    point = service._point
    later = service.now() + timedelta(days=8)

    def slow_change(latest, batch):
        point(latest, batch)
        monkeypatch.setattr(service, "now", lambda: later)

    monkeypatch.setattr(service, "_point", slow_change)
    result = await owner.post(path(ready) + "/publish", json={"digest": ready["digest"]})
    assert result.status_code == 409
    assert before == await inspect(plant[0]["org"])


async def test_cannot_restore_stale_parent(exchange, plant, monkeypatch):
    from src.imports import service

    owner = exchange["owner"]
    body = sample("sap")
    first = await stage(owner, body)
    await publish(owner, first)
    second = await stage(owner, {**body, "cursor": "refresh", "freshness_hours": 500})
    await publish(owner, second)
    before = await inspect(plant[0]["org"])
    later = service.now() + timedelta(days=8)
    monkeypatch.setattr(service, "now", lambda: later)
    updated = (await owner.get(path(second))).json()
    assert updated["active"] and updated["fresh"] and not updated["can_restore"]
    result = await owner.post(
        path(second) + "/restore", json={"digest": second["digest"], "reason": "rollback"}
    )
    assert result.status_code == 409 and before == await inspect(plant[0]["org"])


async def test_access_invalid_scope_and_usage_revoke(exchange, plant):
    tenant, users, clients, mesh, _ = plant
    owner = exchange["owner"]
    assert (await exchange["guest"].get(BASE)).status_code == 401
    for role in ("quality", "viewer", "staff"):
        assert (await exchange[role].post(BASE + "/preview", json=sample("sap"))).status_code == 403
    usage = await post(clients["owner"], API, body(mesh, "SITE-A"))
    data, rows = editable()
    for row in rows:
        row.update(usage_id=usage["id"], usage_version="1")
    data["content"] = json.dumps(rows)
    assert (await owner.post(BASE + "/preview", json=data)).status_code == 409
    for row in rows:
        row["part_id"] = usage["design"]["part_number"]
    data["content"] = json.dumps(rows)
    preview = await stage(owner, data)
    assert (await exchange["other"].get(path(preview))).status_code == 404
    assert (await exchange["other"].get(BASE)).json() == {"imports": [], "more": False}
    assert (await exchange["other"].post(BASE + "/preview", json=data)).status_code == 404
    assert (
        await clients["owner"].patch(API + "/" + usage["id"], json=cmd(requirements={"annual_volume": 450}))
    ).status_code == 200
    assert not (await owner.get(path(preview))).json()["publishable"]
    assert (await owner.post(path(preview) + "/publish", json={"digest": preview["digest"]})).status_code == 409
    async with get_session_factory()() as db:
        await db.execute(
            text(
                "UPDATE usage_grants SET revoked_at=now() WHERE org_id=:org AND user_id=:uid AND action='read'"
            ),
            {"org": tenant["org"], "uid": users["owner"]},
        )
        await db.commit()
    assert (await owner.get(path(preview) + "/rows")).status_code == 404
    assert (await owner.get(BASE)).json() == {"imports": [], "more": False}


async def test_mid_publish_exception_rolls_back_entire_batch(exchange, plant, monkeypatch):
    from src.imports import service

    owner = exchange["owner"]
    draft = await stage(owner, sample("sap"))
    writer = service._batch_insert

    async def fail_after_events(session, model, items):
        if model is Publication:
            raise RuntimeError("intentional interruption")
        await writer(session, model, items)

    with monkeypatch.context() as patch:
        patch.setattr(service, "_batch_insert", fail_after_events)
        with pytest.raises(RuntimeError, match="intentional interruption"):
            await publish(owner, draft)
    assert await inspect(plant[0]["org"]) == ([1, 5, 0, 0], None)
    assert (await publish(owner, draft))["applied"] == 5


async def test_signed_proposal_timeout_reconciliation_and_permission_loss(exchange, plant, monkeypatch):
    owner = exchange["owner"]
    reviewer = exchange["quality"]
    org = plant[0]["org"]
    uid = plant[1]["quality"]
    batch = await publish(owner, await stage(owner, sample("sap")))
    url = path(batch) + "/proposals"
    payload = {
        "digest": batch["digest"],
        "key": "000017",
        "new_description": "Revised description",
        "ticket": "DEMO-001",
        "command_id": "try-1",
    }
    monkeypatch.delenv("ENABLE_LOCAL_IMPORT_SANDBOX")
    assert (await owner.post(url, json=payload)).status_code == 403
    assert (await owner.get(path(batch))).json()["simulation"] is None
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("ENABLE_LOCAL_IMPORT_SANDBOX", "1")
    monkeypatch.setenv("LOCAL_IMPORT_SIGNING_KEY", os.urandom(32).hex())
    proposal = await post(owner, url, payload)
    assert proposal == await post(owner, url, payload)
    assert proposal["statement"]["old"] == "Training label holder"
    endpoint = url + "/" + proposal["id"]
    review = {"signature": proposal["signature"], "decision": "review", "reason": "Fixture only"}
    assert (await owner.post(endpoint + "/review", json=review)).status_code == 403
    assert (await reviewer.post(endpoint + "/review", json=review)).status_code == 403

    async def role(value):
        async with get_session_factory()() as db:
            await db.execute(
                text("UPDATE memberships SET org_role=:role WHERE user_id=:uid AND org_id=:org"),
                {"role": value, "org": org, "uid": uid},
            )
            await db.commit()

    await role("admin")
    panel = (await reviewer.get(path(batch))).json()["simulation"]
    assert panel["external_writes"] == 0
    assert panel["proposals"] == [{"id": proposal["id"], "status": "proposed", "ticket": "DEMO-001"}]
    assert (await reviewer.get(endpoint)).json()["statement"] == proposal["statement"]
    approved = await post(reviewer, endpoint + "/review", review, 200)
    execute = {"signature": approved["signature"], "authorize_local_simulation": True, "simulate_timeout": True}
    act = endpoint + "/simulate"
    assert (await owner.post(act, json={**execute, "signature": proposal["signature"]})).status_code == 409
    assert (await owner.post(act, json={**execute, "authorize_local_simulation": False})).status_code == 403
    uncertain = await post(owner, act, execute, 200)
    assert uncertain["status"] == "uncertain" and uncertain["readback"] is None
    competing = {
        **payload,
        "new_description": "A different description",
        "command_id": "try-2",
        "ticket": "DEMO-002",
    }
    assert (await owner.post(url, json=competing)).status_code == 409
    # Importing a later file must not silently strand the uncertain receipt.
    newer = await publish(owner, await stage(owner, {**sample("sap"), "cursor": "later"}))
    stale_panel = (await owner.get(path(batch))).json()["simulation"]
    assert not stale_panel["can_propose"] and stale_panel["proposals"][0]["status"] == "uncertain"
    assert (await owner.get(endpoint)).json()["status"] == "uncertain"
    assert (await owner.post(url, json=competing)).status_code == 409
    new_url = path(newer) + "/proposals"
    latest_change = {**competing, "digest": newer["digest"]}
    assert (await owner.post(new_url, json=latest_change)).status_code == 409
    assert (await reviewer.post(act, json=execute)).status_code == 403
    result = await post(owner, act, execute, 200)
    assert (
        result["status"] == "applied"
        and result["readback"] == "Revised description"
        and result["external_writes"] == 0
    )
    assert result == await post(owner, act, execute, 200)
    continuation = await post(owner, new_url, latest_change)
    assert continuation["statement"]["prior_change"] == proposal["id"]
    assert continuation["statement"]["old"] == result["readback"]
    assert (await owner.get(path(batch) + "/rows")).json()["rows"][0]["normalized"][
        "description"
    ] == "Training label holder"
    await role("member")
    assert (await owner.post(act, json=execute)).status_code == 403


def catalog(lines):
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(
        [
            "part_id",
            "description",
            "material_class",
            "program",
            "parent_assembly",
            "units_per_parent",
            "annual_volume",
            "quantity",
            "region",
            "source",
        ]
    )
    for i in range(lines):
        writer.writerow(
            [
                f"{i:012d}",
                f"Synthetic flange {i}",
                "steel",
                "Fixture",
                "000000000000" if i else "",
                str(1 + i % 5),
                str(100 + i % 53),
                str(3 + i % 13),
                "US",
                "offline replay",
            ]
        )
    return output.getvalue()


@pytest.mark.slow
@pytest.mark.parametrize(
    "lines,checksum",
    [
        (100, "ecfe9c60d2d997059b5c6eab317aedf3b52048ec857b4f5d2de496967aa532db"),
        (1000, "9280981fb1b02e17e54031635c200d722593eb08f98e05bba6c4898331be8cb0"),
        (10000, "24d91fafc2b3010ef5127bf5ff50c6a9b80f66cd81958a597e6445979fa0dda8"),
    ],
)
async def test_frozen_catalog(lines, checksum, exchange, plant):
    import hashlib
    import resource
    import sys
    from time import perf_counter

    from sqlalchemy import event
    from src.db.engine import get_engine

    owner = exchange["owner"]
    fixture = {**sample("sap"), "expected_rows": lines, "content": catalog(lines), "catalog_revision": "0001"}
    assert hashlib.sha256(fixture["content"].encode()).hexdigest() == checksum
    engine = get_engine().sync_engine
    count = 0
    measurements = []

    def statement(*args):
        nonlocal count
        count += 1

    event.listen(engine, "before_cursor_execute", statement)
    try:
        hashes = set()
        for _ in range(3):
            count = 0
            start = perf_counter()
            draft = await stage(owner, fixture)
            after_preview = perf_counter()
            result = await publish(owner, draft)
            finish = perf_counter()
            hashes.add(result["snapshot_hash"])
            rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            measurements.append(
                {
                    "lines": lines,
                    "preview_s": round(after_preview - start, 5),
                    "publish_s": round(finish - after_preview, 5),
                    "sql": count,
                    "peak_bytes": rss if sys.platform == "darwin" else rss * 1024,
                    "applied": result["applied"],
                    "rejected": result["counts"]["rejected"],
                }
            )
        print("IMPORT_PROOF " + json.dumps(measurements))
        assert len(hashes) == 1 and [r["applied"] for r in measurements] == [lines, 0, 0]
        assert (await inspect(plant[0]["org"]))[0] == [1, lines, lines, lines]
        last = (await owner.get(path(result) + f"/rows?offset={lines - 1}")).json()["rows"][0]
        assert last["key"] == f"{lines - 1:012d}"
    finally:
        event.remove(engine, "before_cursor_execute", statement)


async def test_dataset_revision_invalidates_only_linked_planning_reference(exchange, plant):
    _, _, clients, mesh, _ = plant
    owner = exchange["owner"]
    usage = await post(clients["owner"], API, body(mesh, "SITE-A"))
    data, rows = editable("teamcenter")
    rows[3].update(part_id=usage["design"]["part_number"], usage_id=usage["id"], usage_version="1", drawing="B")
    rows[1].update(part_id=usage["design"]["part_number"])
    data["content"] = json.dumps(rows)
    await publish(owner, await stage(owner, data))
    base = "/api/v1/planning/scenarios"
    item = {"sector": "spares", "title": "Reference", "inputs": inputs_for("spares")}
    linked = await post(owner, base, {**item, "usage_id": usage["id"], "usage_version": 1})
    other = await post(owner, base, item)
    assert not linked["stale"]
    rows[3].update(revision="0002", sha256="c" * 64, event_time=data["as_of"])
    data["content"] = json.dumps(rows)
    await publish(owner, await stage(owner, data))
    assert (await owner.get(base + "/" + linked["id"])).json()["stale"]
    assert not (await owner.get(base + "/" + other["id"])).json()["stale"]
    assert (await owner.post(base + "/" + linked["id"] + "/replay")).json()["matches"]


async def test_tombstone_cannot_be_undone_by_an_old_export(exchange):
    owner = exchange["owner"]
    data, rows = editable()
    data["content"] = json.dumps(rows)
    await publish(owner, await stage(owner, data))
    removed = [
        rows[0],
        {**rows[1], "tombstone": "true", "revision": "0002", "event_time": data["as_of"]},
        *rows[2:],
    ]
    dropped = await stage(owner, {**data, "content": json.dumps(removed)})
    assert (await publish(owner, dropped))["applied"] == 1
    stale = await stage(owner, {**data, "cursor": "late"})
    assert not stale["publishable"] and "removed" in stale["issues"][0]
