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


ADMIN = API + "/transition"


async def inspect(owner):
    response = await owner.get(ADMIN)
    assert response.status_code == 200, response.text[:300]
    return response.json()


def act(report, action, **values):
    return cmd(report["version"], action=action, preview_digest=report["digest"],
               reason="Reviewed source and annual ledger for this test", **values)


async def test_transition_reconciles_old_references_requires_adjudication_and_retains_control(plant):
    tenant, _, clients, mesh, _ = plant
    owner = clients["owner"]
    context = "/api/v1/part-context/" + mesh
    report = await inspect(owner)
    assert report["mode"] == "individual" and report["version"] == 0
    assert report["legacy"]["source_counts"] == {"context": 1, "analysis": 0, "decision": 4}
    assert report["journal"]["hashes"] == 0 and report["legacy"]["hashes"] == 3
    assert (await clients["viewer"].get(ADMIN)).status_code == 403
    assert (await clients["staff"].get(ADMIN)).status_code == 403
    assert (await owner.put(context, json={"annual_volume": 10, "buy_price": {"usd_each": 12.5}})).status_code == 200
    await post(owner, ADMIN, act(report, "capture"), 409)
    a = await post(owner, API, scoped(mesh, "A", annual_volume=10, buy_price={"usd_each": 12.5}))
    b = await post(owner, API, scoped(mesh, "B"))
    report = await inspect(owner)
    assert report["legacy"]["declared_flat_usd"] == "125.00"
    request = act(report, "capture")
    reports = await asyncio.gather(*(post(owner, ADMIN, request, 200) for _ in range(2)))
    report = reports[0]
    assert report == reports[1] and report["mode"] == "shadow"
    assert report["legacy"] == report["journal"] and report["pending"] == 3
    assert (await clients["other"].post(ADMIN, json=request)).status_code == 409
    line = next(r for r in report["rows"] if r["mesh_hash"] == mesh)
    assert tenant["source"] in line["legacy_ids"]["decision"] and len(line["choices"]) == 2
    assert not line["reviewed"] and not line["usage_id"]
    await post(owner, ADMIN, act(report, "enable"), 409)
    await post(owner, ADMIN, act(report, "review", mesh_hash=mesh), 409)
    await post(owner, ADMIN, act(report, "review", mesh_hash=mesh, usage_id="no"), 409)
    await post(owner, API + "/" + b["id"] + "/decisions", cmd(cost_decision_id=tenant["source"]), 409)
    for row in report["rows"]:
        selected = a["id"] if row["mesh_hash"] == mesh else None
        report = await post(owner, ADMIN, act(report, "review", mesh_hash=row["mesh_hash"], usage_id=selected), 200)
    assert report["pending"] == 0
    enabled = await post(owner, ADMIN, act(report, "enable"), 200)
    assert enabled["mode"] == "enabled"
    assert enabled["mapped"]["units"] == 10 and enabled["mapped"]["usd"] == "125.00"
    assert enabled["unresolved"]["units"] == 1200 and enabled["unresolved"]["hashes"] == 2
    unmapped = next(r["mesh_hash"] for r in report["rows"] if not r["choices"])
    assert (await owner.put("/api/v1/part-context/" + unmapped, json={"annual_volume": 55})).status_code == 409
    path = API + "/" + a["id"]
    first = await post(owner, path + "/decisions", cmd(cost_decision_id=tenant["source"]))
    assert first["snapshot"]["reference_only"] and not first["release_ready"]
    await post(owner, API + "/" + b["id"] + "/decisions", cmd(cost_decision_id=tenant["source"]), 409)
    assert (await owner.patch(path, json=cmd(requirements={"annual_volume": 15}))).status_code == 200
    await post(owner, ADMIN, act(enabled, "freeze"), 409)
    frozen = await post(owner, ADMIN, act(await inspect(owner), "freeze"), 200)
    assert frozen["mode"] == "frozen" and frozen["pending"] == 1 and not frozen["rollback_safe"]
    assert (await owner.patch(path, json=cmd(2, requirements={"annual_volume": 5}))).status_code == 503
    await post(owner, ADMIN, act(frozen, "rollback"), 409)
    replay = await post(owner, ADMIN, act(frozen, "replay"), 200)
    assert replay["mode"] == "shadow" and replay["journal_valid"]
    still = (await owner.get(path + "/history")).json()
    assert still["decisions"][0]["snapshot"] == first["snapshot"]
    assert (await owner.get(path)).json()["requirements"]["annual_volume"] == 15
    assert (await owner.get(context)).status_code == 204


async def test_clean_rollback_reopens_unmapped_legacy_rows_without_granting_access(plant):
    _, _, clients, _, _ = plant
    owner = clients["owner"]
    report = await post(owner, ADMIN, act(await inspect(owner), "capture"), 200)
    for row in report["rows"]:
        report = await post(owner, ADMIN, act(report, "review", mesh_hash=row["mesh_hash"]), 200)
    enabled = await post(owner, ADMIN, act(report, "enable"), 200)
    assert enabled["unresolved"]["hashes"] == 3
    frozen = await post(owner, ADMIN, act(enabled, "freeze"), 200)
    assert frozen["rollback_safe"]
    rolled = await post(owner, ADMIN, act(frozen, "rollback"), 200)
    assert rolled["mode"] == "individual" and rolled["journal_valid"]
    assert (await owner.get(API)).json()["count"] == 0
    context = "/api/v1/part-context/" + report["rows"][0]["mesh_hash"]
    assert (await owner.put(context, json={"annual_volume": 6})).status_code == 200
    changed = await inspect(owner)
    assert changed["journal"] != changed["legacy"]
    await post(owner, ADMIN, act(changed, "enable"), 409)


async def test_transition_rejects_an_unpriced_transfer_and_lost_command(plant):
    from sqlalchemy import delete

    from src.db.usages import UsageCommand

    tenant, _, clients, mesh, _ = plant
    owner = clients["owner"]
    assert (await owner.put("/api/v1/part-context/" + mesh,
                            json={"annual_volume": 10, "buy_price": {"usd_each": 4}})).status_code == 200
    a = await post(owner, API, scoped(mesh, "A", annual_volume=10, buy_price=None))
    report = await post(owner, ADMIN, act(await inspect(owner), "capture"), 200)
    for row in report["rows"]:
        selected = a["id"] if row["mesh_hash"] == mesh else None
        report = await post(owner, ADMIN, act(report, "review", mesh_hash=row["mesh_hash"], usage_id=selected), 200)
    assert report["blocked"] == 1 and report["pending"] == 0
    await post(owner, ADMIN, act(report, "enable"), 409)
    async with get_session_factory()() as db:
        await db.execute(delete(UsageCommand).where(UsageCommand.org_id == tenant["org"]))
        await db.commit()
    damaged = await inspect(owner)
    assert not damaged["journal_valid"]
    await post(owner, ADMIN, act(damaged, "enable"), 409)


async def test_replacing_decisions_requires_the_opened_snapshot_and_queue_slices_before_hydration(plant, monkeypatch):
    from src.services import usage_reviews

    tenant, _, clients, mesh, _ = plant
    owner = clients["owner"]
    a, b = [await post(owner, API, body(mesh, site)) for site in ("A", "B")]
    endpoint = API + "/" + a["id"] + "/decisions"
    initial = cmd(cost_decision_id=tenant["source"])
    await post(owner, endpoint, initial, 409)
    first = await post(owner, endpoint, cmd(rerun=True))
    await post(owner, endpoint, cmd(rerun=True), 409)
    run = cmd(rerun=True, expected_decision_id=first["id"])
    second = await post(owner, endpoint, run)
    await post(owner, endpoint, cmd(rerun=True, expected_decision_id=first["id"]), 409)
    batch = {"command_id": "stale-batch", "lines": [
        {"usage_id": b["id"], "expected_version": 1},
        {"usage_id": a["id"], "expected_version": 1, "expected_decision_id": first["id"]}]}
    await post(owner, API + "/decision-batch", batch, 409)
    assert not (await owner.get(API + "/" + b["id"])).json()["decision"]
    batch["lines"][1]["expected_decision_id"] = second["id"]
    third = await post(owner, API + "/decision-batch", batch)
    assert third["decisions"][1]["id"] != second["id"]
    replay = await post(owner, endpoint, run)
    assert replay["id"] == second["id"] and replay["status"] == "superseded"
    current = (await owner.get(API + "/" + a["id"])).json()["decision"]
    assert current["id"] == third["decisions"][1]["id"]
    original = usage_reviews._decisions
    sizes = []

    async def meter(session, org, items, **kw):
        sizes.append(len(items))
        return await original(session, org, items, **kw)

    monkeypatch.setattr(usage_reviews, "_decisions", meter)
    first_page = (await owner.get(API + "?limit=1")).json()
    second_page = (await owner.get(API + "?limit=1&offset=1")).json()
    assert first_page["count"] == second_page["count"] == 2 and sizes == [1, 1]
    assert first_page["items"][0]["id"] != second_page["items"][0]["id"]
    assert (await owner.get(API + "?limit=1&status=blocked")).json()["count"] == 2


async def test_first_calculation_of_next_requirements_version_keeps_superseded_record(plant):
    _, _, clients, mesh, _ = plant
    owner = clients["owner"]
    row = await post(owner, API, body(mesh))
    path = API + "/" + row["id"]
    first = await post(owner, path + "/decisions", cmd(rerun=True))
    edit = await owner.patch(path, json=cmd(requirements={"quantity": 8}))
    assert edit.json()["decision"]["status"] == "superseded"
    next_run = await post(owner, path + "/decisions", cmd(2, rerun=True, expected_decision_id=None))
    assert next_run["snapshot"]["inputs"]["quantity"] == 8
    history = (await owner.get(path + "/history")).json()["decisions"]
    assert len(history) == 2 and history[1]["snapshot_hash"] == first["snapshot_hash"]


async def test_source_review_acknowledges_a_cent_difference_at_equal_volume(plant):
    _, _, clients, mesh, _ = plant
    owner = clients["owner"]
    update = await owner.put("/api/v1/part-context/" + mesh, json={
        "annual_volume": 1, "buy_price": {"usd_each": 0.025},
    })
    assert update.status_code == 200
    site = await post(owner, API, scoped(mesh, "A", annual_volume=1, buy_price={"usd_each": 0.015}))
    report = await post(owner, ADMIN, act(await inspect(owner), "capture"), 200)
    line = next(row for row in report["rows"] if row["mesh_hash"] == mesh)
    assert line["usd"] == "0.03"
    assert line["choices"][0]["demand"]["usd"] == "0.02"
    mapping = {"mesh_hash": mesh, "usage_id": site["id"]}
    await post(owner, ADMIN, act(report, "review", **mapping), 409)
    assert await inspect(owner) == report
    command = act(report, "review", **mapping, acknowledge_difference=True)
    accepted = await post(owner, ADMIN, command, 200)
    assert accepted["mapped"] == {"hashes": 1, "units": 1, "usd": "0.02"}
    assert accepted["journal_valid"] and accepted["journal"] == report["legacy"]
    assert await post(owner, ADMIN, command, 200) == accepted


async def test_two_independent_lots_survive_the_portfolio_download(plant):
    _, _, clients, mesh, _ = plant
    owner = clients["owner"]
    for site in ("A", "B"):
        await post(owner, API, scoped(mesh, site, annual_volume=7, buy_price={"price_usd": 1.005, "per": 7}))
    response = await owner.get(API + "/portfolio?year=2031&download=true")
    assert response.status_code == 200
    data = response.json()
    assert [row["usd"] for row in data["rows"]] == ["1.01", "1.01"]
    assert all(row["price_lot"] == {"price_usd": 1.005, "per": 7} for row in data["rows"])
    assert data["totals"]["build"] == {"units": 14, "priced_units": 14, "usd": "2.02"}


async def test_largest_assembly_occurrence_roundtrips_exact_units_and_cents(plant):
    from decimal import Decimal, localcontext

    _, _, clients, mesh, _ = plant
    owner = clients["owner"]
    limit = 2_147_483_647
    payload = scoped(mesh, "C", annual_volume=None, demand_basis="bom",
                     parent_assembly="R", units_per_parent=limit, bom_roots_per_year=limit,
                     buy_price={"usd_each": 999999.123456})
    await post(owner, API, payload)
    report = (await owner.get(API + "/portfolio?year=2031")).json()
    assert report["rows"][0]["units"] == str(limit * limit)
    assert report["totals"]["build"]["units"] == report["totals"]["build"]["priced_units"] == str(limit * limit)
    with localcontext() as decimal:
        decimal.prec = 50
        expected = format(Decimal("999999.123456") * limit * limit, ".2f")
    assert report["rows"][0]["usd"] == report["totals"]["build"]["usd"] == expected
    preview = await inspect(owner)
    chosen = next(row for row in preview["rows"] if row["mesh_hash"] == mesh)
    assert chosen["choices"][0]["demand"]["units"] == str(limit * limit)


async def test_historical_signature_and_matched_actuals_remain_unresolved_without_demand(plant):
    from src.db.models import GroundTruthRecordRow, PartSignature

    tenant, _, clients, _, _ = plant
    owner = clients["owner"]
    before = await inspect(owner)
    async with get_session_factory()() as db:
        signature = PartSignature(org_id=tenant["org"], mesh_hash="e" * 64, signature=[1] * 18,
                                  declared_part_id="00012", declared_name="ring.stl", source="manifest")
        linked = GroundTruthRecordRow(org_id=tenant["org"], part_id="ring.stl", process="cnc_3axis", quantity=40,
                                      evidence_sha256="f" * 64, match_basis="file_name", actual_unit_cost_usd=25)
        attachment = GroundTruthRecordRow(org_id=tenant["org"], part_id="ring.stl", process="cnc_3axis", quantity=20,
                                          evidence_sha256="a" * 64, actual_unit_cost_usd=25)
        db.add_all([signature, linked, attachment])
        await db.commit()
    after = await inspect(owner)
    assert after["legacy"]["hashes"] == before["legacy"]["hashes"] + 2
    assert after["legacy"]["declared_flat_units"] == before["legacy"]["declared_flat_units"]
    assert after["legacy"]["declared_flat_usd"] == before["legacy"]["declared_flat_usd"]
    captured = await post(owner, ADMIN, act(after, "capture"), 200)
    original = {row["mesh_hash"]: row for row in captured["rows"]}
    assert "a" * 64 not in original
    assert original["e" * 64]["legacy_ids"]["signature"] == [str(signature.id)]
    assert original["f" * 64]["legacy_ids"]["actual"] == [linked.ulid]
    assert not original["f" * 64]["choices"]
    assert captured["journal"] == captured["legacy"]
