"""Exact quality scope gates the release itself, even after the prior supplier received access."""
import asyncio
from datetime import timedelta

from fastapi import FastAPI
import pytest
from sqlalchemy import delete, select

from src.api.supplier_evidence import router
from src.db.engine import get_session_factory
from src.db.models import User
from src.db.quality import QualityEvent
from src.services import usage_reviews
from src.services.usage_access import now
from tests import test_quality_cases_pg as q
from tests import test_quality_version_pg as v
from tests.test_supplier_access_lifecycle_pg import RIGHTS, denied
from tests.test_supplier_evidence_pg import client, success

plant, lots, pytestmark = q.plant, q.lots, q.pytestmark
cmd, post = q.u.cmd, q.u.post


async def setup(plant, lots):
    _, users, clients, _, _ = plant
    api, _, owner, path, _ = lots
    for seat in ("engineering", "purchasing"):
        for action in ("read", seat):
            await q.u.grant(owner, path, users[seat], action)
    await q.u.grant(owner, path, users["owner"], "release")
    use = await v._bind(owner, path)
    return api, owner, path, use, clients


async def calculate(owner, path, version=2):
    return await post(owner, path + "/decisions", cmd(version, rerun=True))


async def sign(clients, path, d, seat, *, action="approve", status=200):
    return await post(clients[seat], path + "/decisions/" + d["id"] + "/reviews",
                      cmd(d["version"], action=action, seat=seat, snapshot_hash=d["snapshot_hash"],
                          reason="Compared exact approval evidence"), status)


async def test_missing_certificate_blocks_approval_but_permits_rejection(plant, lots):
    _, owner, path, _, clients = await setup(plant, lots)
    d = await calculate(owner, path)
    assert d["reason_code"] == "quality" and not d["release_ready"]
    assert d["snapshot"]["quality"]["status"] == "missing"
    await sign(clients, path, d, "quality", status=409)
    rejected = await sign(clients, path, d, "quality", action="reject")
    assert rejected["reviews"][-1]["action"] == "reject"


async def test_accepted_limited_exception_never_substitutes_for_a_required_certificate(plant, lots):
    api, owner, path, use, clients = await setup(plant, lots)
    item = await post(api["owner"], q.BASE, q.start(use))
    route = q.BASE + "/" + item["id"] + "/events"
    await post(api["owner"], route, q.command(1, "exception", quantity=3, expires=q.day(2)))
    await post(api["quality"], route, q.command(2, "accept"))
    d = await calculate(owner, path)
    assert d["quality"]["blocked"] and d["quality"]["status"] == "held"
    await sign(clients, path, d, "engineering", status=409)


async def approved(plant, lots):
    api, owner, path, use, clients = await setup(plant, lots)
    source, _ = await v._accepted(api, use)
    d = await calculate(owner, path)
    assert d["snapshot"]["quality"] == d["quality"] and d["quality"]["status"] == "current"
    assert d["quality"]["evidence_sha256"]
    for seat in ("engineering", "quality", "purchasing"):
        d = await sign(clients, path, d, seat)
    assert d["release_ready"], d["blockers"]
    return api, owner, path, use, clients, source, d


@pytest.mark.parametrize("scope", [None, {"lot": "LOT-4", "specification": "Spec 27 v2"},
                                    {"lot": "LOT-3", "specification": "Other spec"}])
async def test_requirements_edit_cannot_clear_required_quality_or_reuse_another_lot(plant, lots, scope):
    _, owner, path, _, _, _, d = await approved(plant, lots)
    patch = await owner.patch(path, json=cmd(2, requirements={"quality": scope}))
    assert patch.status_code == 200
    changed = await calculate(owner, path, 3)
    assert changed["id"] != d["id"] and changed["quality"]["blocked"]
    assert changed["quality"]["status"] == ("missing" if scope else "unresolved")


async def test_certificate_disappears_without_editing_requirements(plant, lots):
    _, owner, path, use, _, _, _ = await approved(plant, lots)
    async with get_session_factory()() as db:
        await db.execute(delete(QualityEvent).where(QualityEvent.usage_id == use["id"]))
        await db.commit()
    d = (await owner.get(path)).json()["decision"]
    assert d["quality"]["status"] == "missing" and d["reason_code"] == "quality"
    assert not d["release_ready"]


async def test_certificate_replaced_under_same_scope_closes_old_invitations_and_reviews(plant, lots):
    api, owner, path, use, clients, source, d = await approved(plant, lots)
    _, users, *_ = plant
    w = {"app": FastAPI(), **users}
    w["app"].include_router(router)
    async with get_session_factory()() as db:
        email = await db.scalar(select(User.email).filter_by(id=w["other"]))
    async with client(w, "owner") as buyer, client(w, "other") as supplier:
        identity = success(await supplier.get("/identity"))
        contact = dict(email=email, facility_id="Q-02", supplier_group="Inspection fixture",
                       verification_ref="demo", proof=identity["proof"], contact_label="Desk",
                       expires_at=(now() + timedelta(days=12)).isoformat())
        success(await buyer.post("/contacts", json=contact))
        spec = dict(usage_id=use["id"], usage_version=use["version"], decision_id=d["id"],
                    snapshot_hash=d["snapshot_hash"], recipient_id=w["other"], facility_id=contact["facility_id"],
                    supplier_group=contact["supplier_group"], expires_at=(now()+timedelta(days=2)).isoformat(),
                    permissions=RIGHTS)
        key = success(await buyer.post("/invitations", json=spec))["id"]
        assert (await supplier.get("/inbox/" + key + "/download.zip")).content.startswith(b"PK")
        await post(api["owner"], source + "/events", q.certificate(3))
        await denied(supplier, key)
        await post(api["quality"], source + "/events", q.command(4, "accept"))
        await denied(supplier, key)
        current = (await owner.get(path)).json()["decision"]
        assert current["quality"]["status"] == "current"
        assert current["quality"]["evidence_sha256"] != d["quality"]["evidence_sha256"]
        assert current["reason_code"] == "quality" and not current["release_ready"]
        await sign(clients, path, d, "engineering", status=409)
        await sign(clients, path, d, "engineering", action="withdraw")


async def test_release_waiting_on_quality_change_rechecks_after_commit_and_alerts_owner(plant, lots, monkeypatch):
    from fastapi import HTTPException
    from sqlalchemy import text

    from src.db.models import Notification
    from src.jobs.release_tasks import sweep_release_alerts
    from src.services import quality

    tenant, users, *_ = plant
    api, _, _, use, _, source, d = await approved(plant, lots)
    issuer = q.u.OrgAuthContext(user_id=users["owner"], org_id=tenant["org"], api_key_id=0,
                                key_prefix="session", role="analyst", org_role="admin", is_superadmin=False)
    written, finish = asyncio.Event(), asyncio.Event()
    write = quality._record

    async def paused(*args, **kwargs):
        result = await write(*args, **kwargs)
        written.set()
        await asyncio.wait_for(finish.wait(), 12)
        return result

    monkeypatch.setattr(quality, "_record", paused)
    pending = asyncio.create_task(post(api["owner"], source + "/events", q.command(3, "replacement")))
    try:
        await asyncio.wait_for(written.wait(), 6)
        async with get_session_factory()() as db, get_session_factory()() as observe:
            pid = await db.scalar(text("SELECT pg_backend_pid()"))
            request = asyncio.create_task(usage_reviews.require_release(
                db, issuer, use["id"], d["id"], d["snapshot_hash"]))
            async with asyncio.timeout(5):
                while not await observe.scalar(text("SELECT cardinality(pg_blocking_pids(:pid))"), {"pid": pid}):
                    await asyncio.sleep(.01)
            assert not request.done()
            finish.set()
            with pytest.raises(HTTPException, match="409"):
                await request
    finally:
        finish.set()
        await pending
    result = await sweep_release_alerts({})
    assert result["alerted"] == 1 and not result["failed"]
    async with get_session_factory()() as db:
        notice = await db.scalar(select(Notification).filter_by(org_id=tenant["org"],
                                                               source_id=use["id"], kind="usage.expiry"))
        assert "Quality" in notice.body and "LOT-3" not in notice.body and "CERT-A" not in notice.body
