"""Exercise auth, optimistic edits and review history through real HTTP handlers and migrated PostgreSQL."""

import asyncio
import os

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from src.api.planning import router
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.auth.rate_limit import limiter
from src.db.engine import get_session_factory
from src.db.planning import Scenario, ScenarioRevision
from src.planning.samples import inputs_for

from tests import test_supplier_evidence_pg as supplier
from tests import test_usages_pg
from tests.test_usages_pg import API, body, cmd, grant, post

plant = test_usages_pg.plant
evidence_plant = supplier.plant

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="Requires migrated PostgreSQL"
    ),
]
BASE = "/api/v1/planning"
SCENARIOS = BASE + "/scenarios"


@pytest_asyncio.fixture
async def planning(plant):
    _, users, _, _, _ = plant
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(router, prefix=BASE)
    clients = {
        role: AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
            cookies={COOKIE_NAME: sign(uid)} if uid else {},
        )
        for role, uid in {**users, "anonymous": None}.items()
    }
    try:
        yield clients
    finally:
        for client in clients.values():
            await client.aclose()


def new(sector="tooling", **kwargs):
    return dict(title="Example – اختبار 部品", sector=sector, inputs=inputs_for(sector), **kwargs)


async def count(model):
    async with get_session_factory()() as db:
        return await db.scalar(select(func.count()).select_from(model))


async def test_signed_preview_does_not_write_or_accept_authority_claims(planning):
    owner = planning["owner"]
    before = await count(Scenario)
    assert (await planning["anonymous"].get(BASE + "/samples/spares")).status_code == 401
    assert (await planning["viewer"].post(SCENARIOS, json=new())).status_code == 403
    for sector in ("spares", "tooling"):
        sample = await owner.get(BASE + "/samples/" + sector)
        assert sample.status_code == 200
        assert sample.headers["cache-control"] == "private, no-store"
        preview = await post(owner, BASE + "/preview", {"sector": sector, "inputs": inputs_for(sector)}, 200)
        assert preview["report"] == sample.json()["report"]
        assert preview["synthetic"] and preview["report"]["status"] == "hold"
        assert preview["report"]["portfolio"]["realized_cents"] is None
        assert all(
            m["source"] and m["scope"] and (m["value"] is not None or m["reason"])
            for m in preview["report"]["metrics"]
        )
    for key, value in [
        ("paired_yield_percent", True),
        ("paired_yield_percent", 101),
        ("qualified", True),
        ("reviews", ["approved"]),
        ("shift_min", "400"),
    ]:
        data = new()
        data["inputs"]["tooling"][key] = value
        assert (await owner.post(SCENARIOS, json=data)).status_code == 422
    assert (await owner.post(SCENARIOS, json={**new(), "synthetic": False})).status_code == 422
    bad = new()
    bad["inputs"]["portfolio"]["ledger"]["returned"] = 11
    assert (await owner.post(SCENARIOS, json=bad)).status_code == 422
    assert await count(Scenario) == before


async def test_retry_race_read_back_and_immutable_replay(planning):
    owner = planning["owner"]
    before = await count(ScenarioRevision)
    original = new(command_id="create")
    a, b = await asyncio.gather(*(post(owner, SCENARIOS, original) for _ in range(2)))
    assert a["id"] == b["id"] and a["version"] == 1
    assert await count(ScenarioRevision) == before + 1
    assert (await owner.post(SCENARIOS, json=new("spares", command_id="create"))).status_code == 409
    path = SCENARIOS + "/" + a["id"]
    assert a["report"]["sector"]["options"][0]["short_min"] == 162
    for role in ("other", "engineering", "viewer"):
        client = planning[role]
        assert (await client.get(path)).status_code == 404
        assert (await client.post(path + "/replay")).status_code == 404
        assert (await client.get(SCENARIOS)).json() == {"scenarios": []}
    edited = inputs_for("tooling")
    edited["tooling"]["shift_min"] = 642
    edited["tooling"]["options"][0]["fee_cents"] = 7920
    data = {"expected_version": 1, "inputs": edited}
    updated = await post(owner, path + "/revisions", data)
    assert updated["report"]["status"] == "review" and updated["version"] == 2
    assert await post(owner, path + "/revisions", data) == updated
    assert await count(ScenarioRevision) == before + 2
    old = (await owner.get(path + "?version=1")).json()
    assert old["stale"] and old["inputs"] == a["inputs"] and old["report"] == a["report"]
    assert (await owner.get(path)).json()["report"] == updated["report"]
    for version in (1, 2):
        replay = (await owner.post(f"{path}/replay?version={version}")).json()
        assert replay["matches"] and replay["stale"] == (version == 1)
    responses = await asyncio.gather(
        *(
            owner.post(path + "/revisions", json={"expected_version": 2, "inputs": edited, "title": title})
            for title in ("one", "two")
        )
    )
    assert sorted(r.status_code for r in responses) == [201, 409]
    assert await count(ScenarioRevision) == before + 3
    items = (await owner.get(SCENARIOS)).json()["scenarios"]
    assert len(items) == 1 and items[0]["version"] == 3 and "report" not in items[0]
    packet = await owner.get(path + "/packet")
    assert packet.json()["synthetic"] and packet.json()["purpose"].startswith("Synthetic")
    assert (
        await owner.post(
            path + "/reviews",
            json={
                "expected_version": 3,
                "input_sha256": a["input_sha256"],
                "role": "engineering",
                "decision": "reviewed",
                "reason": "Self",
                "valid_days": 3,
            },
        )
    ).status_code == 403


async def test_exceptions_preserve_failed_state_and_scope_blocks_packet(planning):
    owner = planning["owner"]
    data = new("spares")
    inputs = data["inputs"]
    inputs["spares"]["scope"]["criticality"] = "critical"
    issue = {
        "id": "freeze",
        "owner": "quality",
        "version": 1,
        "apply_to": 1,
        "due_day": 8,
        "state": "open",
        "reason": "Drawing changed",
        "action": "Recheck",
        "escalation": "lead",
    }
    inputs["portfolio"]["exception"] = issue
    saved = await post(owner, SCENARIOS, data)
    path = SCENARIOS + "/" + saved["id"]
    assert (await owner.get(path + "/packet")).status_code == 409
    inbox = (await owner.get(BASE + "/exceptions")).json()
    assert inbox["blocked_on_page"] == 1 and inbox["exceptions"][0]["exception"] == issue
    assert (
        await owner.post(path + "/revisions", json={"expected_version": 1, "inputs": inputs_for("spares")})
    ).status_code == 409
    issue.update(state="resolved", apply_to=2, version=2)
    change = {"expected_version": 1, "inputs": inputs}
    assert (await owner.post(path + "/revisions", json=change)).status_code == 422
    issue["evidence"] = "Inspection record A"
    resolved = await post(owner, path + "/revisions", change)
    assert resolved["version"] == 2 and resolved["status"] == "hold"
    (item,) = (await owner.get(BASE + "/exceptions")).json()["exceptions"]
    assert item["observed_revisions"] == 2 and item["resolution_seconds"] >= 0
    assert (await owner.get(path + "?version=1")).json()["inputs"]["portfolio"]["exception"]["state"] == "open"


async def test_controlled_scope_is_revocable_and_cannot_upgrade_assumptions(planning, plant):
    _, users, clients, mesh, _ = plant
    owner = planning["owner"]
    admin = clients["owner"]
    usage = await post(admin, API, body(mesh))
    ref = API + "/" + usage["id"]
    request = new(usage_id=usage["id"], usage_version=1)
    assert (await planning["other"].post(SCENARIOS, json=request)).status_code == 404
    saved = await post(owner, SCENARIOS, request)
    path = SCENARIOS + "/" + saved["id"]
    assert saved["synthetic"] and saved["reference"]["revision"] == "B" and saved["status"] == "hold"
    assert (await planning["quality"].get(path)).status_code == 404
    reads = {}
    for name, seat in (("quality", "quality"), ("engineering", "engineering"), ("purchasing", "sourcing")):
        reads[name] = await grant(admin, ref, users[name], "read")
        await grant(admin, ref, users[name], name)
        reviewer = planning[name]
        data = {
            "expected_version": 1,
            "input_sha256": saved["input_sha256"],
            "role": seat,
            "decision": "reviewed",
            "reason": "Reviewed calculation",
            "valid_days": 4,
        }
        reviewed = await post(reviewer, path + "/reviews", data, 200)
        assert reviewed["reviews"][-1]["current"]
        assert (
            await reviewer.post(path + "/revisions", json={"expected_version": 1, "inputs": request["inputs"]})
        ).status_code == 403
    assert reviewed["pending_reviews"] == [] and reviewed["status"] == "hold" and reviewed["synthetic"]
    await post(admin, ref + "/grants/" + reads["quality"]["id"] + "/revoke", cmd(reason="Reassigned"), 200)
    assert (await planning["quality"].get(path)).status_code == 404
    assert (await planning["quality"].get(SCENARIOS)).json() == {"scenarios": []}
    assert (await planning["quality"].post(path + "/replay")).status_code == 404
    assert (await owner.get(path)).json()["pending_reviews"] == ["quality"]
    assert (await admin.patch(ref, json=cmd(requirements={"annual_volume": 999}))).status_code == 200
    assert (await owner.get(path)).json()["stale"]
    assert (await owner.get(path + "/packet")).status_code == 409
    replay = (await owner.post(path + "/replay")).json()
    assert replay["matches"] and replay["stale"]
    data = {"expected_version": 1, "inputs": request["inputs"]}
    assert (await owner.post(path + "/revisions", json=data)).status_code == 409
    next_rev = await post(owner, path + "/revisions", {**data, "usage_version": 2})
    assert next_rev["usage_version"] == 2 and next_rev["reviews"] == []


async def test_accepted_scope_is_rechecked_without_promoting_sample_prices(evidence_plant):
    data = evidence_plant
    data["app"].include_router(router, prefix=BASE)
    async with (
        supplier.client(data, "buyer") as buyer,
        supplier.client(data, "purchasing") as reviewer,
    ):
        staged = supplier.success(
            await buyer.post("/imports/preview", json={"rows": [supplier.receipt(data)]})
        )
        supplier.success(await buyer.post(f"/imports/{staged['id']}/commit"))
        (row,) = supplier.success(await buyer.get("/register"))["records"]
        url = f"/register/{row['id']}/review"
        supplier.success(await reviewer.post(url, json={"decision": "accepted", "reason": "Recorded test"}))
        saved = await post(buyer, SCENARIOS, new("spares", usage_id=data["usage_id"], usage_version=1))
        assert saved["synthetic"] and not saved["stale"]
        (metric,) = [m for m in saved["report"]["metrics"] if m["label"] == "Reviewed records for linked usage"]
        assert metric["value"] == "1" and saved["report"]["sector"]["simulated_delta_cents"] is None
        supplier.success(await reviewer.post(url, json={"decision": "withdrawn", "reason": "Test change"}))
        path = SCENARIOS + "/" + saved["id"]
        (item,) = saved["evidence"]["receipts"]
        assert item["id"] == row["id"] and "price" not in item
        current = (await buyer.get(path)).json()
        assert current["stale"] and current["evidence"]["receipts"] == []
        changed = await buyer.post(
            path + "/revisions",
            json={
                "inputs": saved["inputs"],
                "expected_version": 1,
                "preview_sha256": saved["input_sha256"],
            },
        )
        assert changed.status_code == 409
        assert (await buyer.get(path + "/packet")).status_code == 409
        replay = (await buyer.post(path + "/replay")).json()
        assert replay["matches"] and replay["stale"]


async def test_every_example_previews_through_the_signed_in_boundary(planning):
    owner = planning["owner"]
    endpoint = BASE + "/examples"
    for path in (endpoint, endpoint + "/spares-replay"):
        assert (await planning["anonymous"].get(path)).status_code == 401
    catalog = (await owner.get(endpoint)).json()
    assert (await owner.get(endpoint + "/invented")).status_code == 404
    assert {entry["id"] for entry in catalog} == {
        "spares-replay",
        "spares-outage",
        "tooling-family-100",
        "tooling-ramp",
        "tooling-review",
        "tooling-actuals",
        "portfolio-100",
        "portfolio-exception",
    }
    before = await count(Scenario)
    previews = {}
    for record in catalog:
        name = record["id"]
        body = (await owner.get(endpoint + "/" + name)).json()
        assert body["sector"] == record["sector"]
        result = await post(owner, BASE + "/preview", body, 200)
        assert result["synthetic"] and "release" in result["report"]["denied_actions"]
        calculated = (await owner.get(endpoint + "/" + name + "?calculate=true")).json()
        assert calculated["result_sha256"] == result["result_sha256"]
        assert calculated["inputs"] == body["inputs"] and calculated["title"] == record["title"]
        previews[name] = result["report"]
    assert before == await count(Scenario)
    assert len(previews["tooling-family-100"]["sector"]["affected_uses"]) == 100
    assert previews["tooling-actuals"]["sector"]["matched_count"] == 1
    assert previews["tooling-ramp"]["sector"]["ramp"]["accepted_pairs"] == 180
    assert previews["tooling-review"]["sector"]["process_review"]
    assert previews["spares-replay"]["sector"]["reconciled"]
    assert previews["spares-outage"]["sector"]["supplier_lead_days"] is None
    assert previews["portfolio-100"]["portfolio"]["booked_count"] == 100
    assert previews["portfolio-exception"]["portfolio"]["overdue_exception"]


async def test_changed_reservation_invalidates_preview_and_stale_save(planning):
    owner = planning["owner"]
    base = new()
    initial = await post(owner, SCENARIOS, base)
    endpoint = SCENARIOS + "/" + initial["id"] + "/revisions"
    plan = base["inputs"]["portfolio"]
    plan["commitments"][0]["end"] = 360
    changed = {"inputs": base["inputs"], "expected_version": 1}
    first = await owner.post(endpoint, json={**changed, "preview_sha256": initial["input_sha256"]})
    assert first.status_code == 409
    current = await post(owner, BASE + "/preview", {"inputs": base["inputs"], "sector": "tooling"}, 200)
    accepted = await post(owner, endpoint, {**changed, "preview_sha256": current["input_sha256"]})
    assert accepted["version"] == 2 and accepted["report"]["portfolio"]["booked_count"] == 0
    stale = await owner.post(
        endpoint,
        json={
            "expected_version": 1,
            "inputs": initial["inputs"],
            "preview_sha256": initial["input_sha256"],
        },
    )
    assert stale.status_code == 409
    assert (await owner.get(SCENARIOS + "/" + initial["id"])).json()["version"] == 2
