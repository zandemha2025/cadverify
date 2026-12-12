"""The queue, detail, and effective grants must agree across page boundaries."""

import os
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from src.db.engine import get_session_factory
from src.db.usages import UsageGrant
from src.services import usage_reviews

from tests.test_usages_pg import API, body, cmd, grant, post

pytest_plugins = ("tests.test_usages_pg",)
pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL"
    ),
]


async def page(client, **params):
    response = await client.get(API, params=params)
    assert response.status_code == 200, response.text[:200]
    return response.json()


async def test_open_queue_and_detail_report_the_next_actor_and_approval_deadlines(plant):
    _, users, clients, mesh, _ = plant
    owner, engineer = clients["owner"], clients["engineering"]
    use = await post(owner, API, body(mesh, "Short-term inspection"))
    path = API + "/" + use["id"]
    read_until = (datetime.now(UTC) + timedelta(minutes=12)).replace(microsecond=0)
    for action, until in (("engineering", read_until + timedelta(hours=1)), ("read", read_until)):
        await post(
            owner,
            path + "/grants",
            cmd(
                user_id=users["engineering"], action=action, reason="Fixture duty", expires_at=until.isoformat()
            ),
        )
    for row in ((await page(engineer))["items"][0], (await engineer.get(path)).json()):
        assert datetime.fromisoformat(row["permissions_change_at"]) == read_until
    assert not (await page(owner))["items"][0].get("permissions_change_at")

    decision = await post(owner, path + "/decisions", cmd(rerun=True))
    await post(
        engineer,
        path + "/decisions/" + decision["id"] + "/reviews",
        cmd(
            seat="engineering",
            action="approve",
            snapshot_hash=decision["snapshot_hash"],
            reason="Reviewed the correct part",
        ),
        200,
    )
    for row in ((await page(owner, status="blocked"))["items"][0], (await owner.get(path)).json()):
        assert datetime.fromisoformat(row["decision"]["review_change_at"]) == read_until
    assert "reviews" not in (await page(owner))["items"][0]["decision"]


async def test_receipt_reads_exact_uses_across_filters_and_applies_current_grants(plant):
    _, users, clients, mesh, _ = plant
    owner, editor = clients["owner"], clients["engineering"]
    first, second, _ = [await post(owner, API, body(mesh, site)) for site in ("North", "South", "West")]
    path = API + "/" + second["id"]
    delegation = await grant(owner, path, users["engineering"], "read")
    selection = first["id"] + "," + second["id"]
    for principal, ids in (
        (owner, {first["id"], second["id"]}),
        (editor, {second["id"]}),
        (clients["other"], set()),
    ):
        rows = await page(principal, selection=selection)
        assert rows["count"] == len(ids)
        assert {row["id"] for row in rows["items"]} == ids
    assert (await page(owner, selection=selection, site="West"))["count"] == 0
    for value in ("", "?", first["id"] + ",", ",".join([first["id"]] * 21)):
        assert (await owner.get(API, params={"selection": value})).status_code == 422
    await post(owner, path + "/grants/" + delegation["id"] + "/revoke", cmd(reason="Reviewed"), 200)
    assert await page(editor, selection=selection) == {"items": [], "count": 0}


async def test_filter_drafts_before_materializing_the_page(plant, monkeypatch):
    _, _, clients, mesh, _ = plant
    owner = clients["owner"]
    for name, timing in (
        ("Past", {"valid_to": "2020-01-01T00:00:00Z"}),
        ("Future", {"valid_from": "2118-12-31T23:59:59-05:00"}),
        ("Now", {"valid_from": "2020-01-01T00:00:00Z", "valid_to": "2100-01-01T00:00:00Z"}),
        ("A", {}),
        ("B", {}),
        ("C", {}),
    ):
        request = body(mesh, name)
        request["requirements"].update(timing)
        await post(owner, API, request)
    first = await post(owner, API, body(mesh, "Calculated"))
    await post(owner, API + "/" + first["id"] + "/decisions", cmd(rerun=True))
    counts = []
    hydrate = usage_reviews.usage_data

    def observe(row, actions):
        counts.append(1)
        return hydrate(row, actions)

    monkeypatch.setattr(usage_reviews, "usage_data", observe)
    for query in ({"status": "draft"}, {"reason": "draft"}, {"status": "draft", "reason": "draft"}):
        counts.clear()
        result = await page(owner, **query, limit=2, offset=2, role="write")
        assert result["count"] == 4
        assert [row["site"] for row in result["items"]] == ["A", "Now"]
        assert len(counts) == 2
        assert await page(owner, **query, offset=4) == {"items": [], "count": 4}
    assert await page(owner, status="expired", reason="draft") == {"items": [], "count": 0}
    assert [r["site"] for r in (await page(owner, status="expired"))["items"]] == ["Future", "Past"]
    actual = (await page(owner, reason="approval", status="blocked", limit=1))["items"]
    assert [r["site"] for r in actual] == ["Calculated"]
    assert "snapshot" not in actual[0]["decision"] and "reviews" not in actual[0]["decision"]


async def test_queue_and_detail_reject_ambiguous_grants_and_agree_on_actor_and_tenant(plant):
    _, users, clients, mesh, _ = plant
    owner, editor = clients["owner"], clients["engineering"]
    a = await post(owner, API, body(mesh, "Original"))
    await post(owner, API, body(mesh, "Other site"))
    endpoint = API + "/" + a["id"]
    for action in ("read", "write"):
        await grant(owner, endpoint, users["engineering"], action)
    assert (await page(editor, role="write"))["count"] == 1
    assert (await page(clients["other"]))["count"] == 0
    assert (await page(editor, role="admin"))["count"] == 0

    async def duplicate(action):
        async with get_session_factory()() as db, db.begin():
            previous = (
                await db.scalars(
                    select(UsageGrant).filter_by(
                        org_id=a["org_id"],
                        usage_id=a["id"],
                        user_id=users["engineering"],
                        action=action,
                    )
                )
            ).one()
            db.add(
                UsageGrant(
                    **{
                        c.name: getattr(previous, c.name)
                        for c in UsageGrant.__table__.columns
                        if c.name != "id"
                    }
                )
            )

    await duplicate("write")
    assert (await page(editor, role="write"))["count"] == 0
    detail = (await editor.get(endpoint)).json()
    assert (await page(editor))["items"][0]["permissions"] == detail["permissions"] == ["read"]
    await duplicate("read")
    assert await page(editor) == {"items": [], "count": 0}
    assert (await editor.get(endpoint)).status_code == 404
    assert (await page(owner))["count"] == 2
