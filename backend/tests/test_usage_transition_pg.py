"""A controlled transition never chooses a site, occurrence, price or revision by filename."""
import asyncio
import os

import pytest
from sqlalchemy import select

from src.db.engine import get_session_factory
from src.db.usages import DecisionUsage
from tests.test_usages_pg import API, body, cmd, grant, plant, post  # noqa: F401

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL")]


def scoped(mesh, site, **values):
    payload = body(mesh, site)
    payload["requirements"].update(demand_year=2031, demand_basis="flat")
    payload["requirements"].update(values)
    return payload


async def test_portfolio_resolves_occurrence_period_and_privacy(plant):
    _, users, clients, mesh, _ = plant
    owner = clients["owner"]
    endpoint = API + "/portfolio?year=2031"
    assert (await owner.get(endpoint)).status_code == 200
    a = await post(owner, API, scoped(mesh, "A", annual_volume=10, buy_price={"usd_each": 12.5}))
    b = await post(owner, API, scoped(mesh, "B", annual_volume=None, demand_basis="bom",
                   units_per_parent=5, parent_assembly="R", bom_roots_per_year=10))
    replacement = scoped(mesh, "A", annual_volume=8, demand_basis="replacement")
    replacement["duty"] = "replace"
    await post(owner, API, replacement)
    await post(owner, API, scoped(mesh, "D", demand_year=2032))
    await post(owner, API, scoped(mesh, "C", demand_year=None))
    report = (await owner.get(endpoint)).json()
    assert report["totals"]["build"] == {"units": 60, "priced_units": 60, "usd": "1037.50"}
    assert report["totals"]["replacement"]["units"] == 8
    assert report["totals"]["repair"]["units"] == 0
    assert report["held"] == 1
    assert len(report["rows"]) == 4
    assert not (await clients["other"].get(endpoint)).json()["rows"]
    await grant(owner, API + "/" + b["id"], users["viewer"], "read")
    mine = (await clients["viewer"].get(endpoint)).json()
    assert [row["usage_id"] for row in mine["rows"]] == [b["id"]]
    assert mine["totals"]["build"]["usd"] == "912.50"
    conflict = scoped(mesh, "A", annual_volume=None, demand_basis="bom", units_per_parent=10,
                      parent_assembly="R", bom_roots_per_year=1)
    conflict["design"]["revision"] = "C"
    await post(owner, API, conflict)
    report = (await owner.get(endpoint)).json()
    assert report["totals"]["build"]["units"] == 50
    assert report["held"] == 3
    for row in report["rows"]:
        if row["usage_id"] == a["id"]:
            assert row["reason"] == "duplicate_occurrence" and row["usd"] is None
    both = cmd(requirements={"annual_volume": 10})
    assert (await owner.patch(API + "/" + b["id"], json=both)).status_code == 422
    download = await owner.get(endpoint + "&download=true")
    assert download.json() == report
    assert "attachment" in download.headers["content-disposition"]


async def test_batch_atomic_scoped_prices_replay_and_stale_history(plant, monkeypatch):
    tenant, users, clients, mesh, _ = plant
    owner = clients["owner"]
    endpoint = API + "/decision-batch"
    a = await post(owner, API, body(mesh))
    bb = body(mesh, "B")
    bb["requirements"].update(quantity=60, tolerance_class="precision")
    b = await post(owner, API, bb)
    batch = {"command_id": "batch-1",
             "lines": [{"usage_id": row["id"], "expected_version": 1} for row in [a, b]]}
    assert (await clients["other"].post(endpoint, json=batch)).status_code == 404
    assert (await owner.post(endpoint, json={**batch, "lines": batch["lines"][:1] * 2})).status_code == 422
    bad = {**batch, "lines": [batch["lines"][0], {**batch["lines"][1], "expected_version": 2}]}
    assert (await owner.post(endpoint, json=bad)).status_code == 409
    async with get_session_factory()() as db:
        assert not await db.scalar(select(DecisionUsage.id).where(DecisionUsage.org_id == tenant["org"]))
    from src.api import routes
    loads = 0
    original = routes._parse_mesh_async

    async def meter(*args, **kwargs):
        nonlocal loads
        loads += 1
        return await original(*args, **kwargs)

    monkeypatch.setattr(routes, "_parse_mesh_async", meter)
    first, repeat = await asyncio.gather(*(post(owner, endpoint, batch) for _ in range(2)))
    assert first == repeat and repeat["files"] == 1 and loads <= 1
    left, right = first["decisions"]
    assert left["snapshot"]["usage_id"] == a["id"]
    assert right["snapshot"]["usage_id"] == b["id"]
    assert left["snapshot"]["inputs"]["quantity"] == 250
    assert right["snapshot"]["inputs"]["quantity"] == 60
    assert left["snapshot_hash"] != right["snapshot_hash"]
    assert (await owner.post(endpoint, json={**batch, "lines": batch["lines"][:1]})).status_code == 409
    assert (await owner.patch(API + "/" + b["id"], json=cmd(requirements={"quantity": 1}))).status_code == 200
    assert (await owner.post(endpoint, json={**batch, "command_id": "next"})).status_code == 409
    after = (await owner.get(API + "/" + a["id"] + "/history")).json()
    assert after["decisions"][0]["snapshot"] == left["snapshot"]
