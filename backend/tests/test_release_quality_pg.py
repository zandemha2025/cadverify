"""Exact quality scope gates the release itself, even after the prior supplier received access."""
import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
from hashlib import sha256
from io import BytesIO
from zipfile import ZipFile

from fastapi import FastAPI
import pytest
from sqlalchemy import delete, select

from src.api.supplier_evidence import router
from src.db.engine import get_session_factory
from src.db.models import User
from src.db.quality import QualityEvent
from src.services import quality, usage_reviews
from src.services.usage_access import now
from tests import test_import_staging_pg as staging
from tests import test_quality_cases_pg as q
from tests import test_quality_version_pg as v
from tests.test_import_assurance_pg import admin, packet
from tests.test_supplier_access_lifecycle_pg import RIGHTS, denied
from tests.test_supplier_evidence_pg import OFFER, client, success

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


@asynccontextmanager
async def _supplier_request(plant, use, d):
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
        yield buyer, supplier, spec


async def test_certificate_replaced_under_same_scope_closes_old_invitations_and_reviews(plant, lots):
    api, owner, path, use, clients, source, d = await approved(plant, lots)
    async with _supplier_request(plant, use, d) as (buyer, supplier, spec):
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


def _inspection_files(use, deadline):
    stamp = now() - timedelta(minutes=5)
    source = dict(source="quality", schema_version=1, allowed_sites=[use["site"]], as_of=stamp.isoformat(),
                  cursor="inspection-2", complete=True)
    scope = dict(usage_id=use["id"], usage_version=str(use["version"]), site_id=use["site"],
                 part_id=use["design"]["part_number"], drawing=use["design"]["revision"], revision="0001")
    inspection = dict(**scope, kind="inspection", event_time=(stamp - timedelta(minutes=1)).isoformat(),
                      inspection_plan="P1", characteristic="Depth", sample_count="2", unit="MM")
    rows = [
        dict(**inspection, source_key="depth-3", lot="LOT-3", result="11.90", certificate="DEPTH-3",
             first_article="fail", disposition="fail"),
        dict(**inspection, source_key="depth-4", lot="LOT-4", result="12.10", certificate="DEPTH-4",
             first_article="pass", disposition="pass"),
    ]
    deviation = dict(**scope, kind="deviation", source_key="deviation-3", parent_key="depth-3", lot="LOT-3",
                     authority="QA-3", event_time=stamp.isoformat(), valid_until=deadline.isoformat(),
                     disposition="deviation")
    return packet({**source, "cursor": "inspection-1"}, rows), packet(source, [*rows, deviation])


@pytest.mark.parametrize("cause", ["expired", "regranted"])
async def test_imported_deviation_lapse_closes_signed_supplier_package_for_its_lot(plant, lots, monkeypatch, cause):
    _, _, owner, path, _ = lots
    # Import approval must lapse independently of the certificate and the three decision seats.
    reviewer = plant[1]["viewer"]
    await admin(plant, "viewer")
    await q.u.grant(owner, path, reviewer, "write")
    grant = await q.u.grant(owner, path, reviewer, "quality")
    api, owner, path, use, clients = await setup(plant, lots)
    deadline = now() + timedelta(hours=2)
    failed, reviewed = _inspection_files(use, deadline)
    writer = api["owner"]
    first = await staging.publish(writer, await staging.stage(writer, failed))
    assert first["summary"]["held_lots"] == ["LOT-3"]
    draft = await staging.stage(writer, reviewed)
    publish = staging.path(draft) + "/publish"
    assert (await writer.post(publish, json={"digest": draft["digest"]})).status_code == 403
    published = await staging.publish(api["viewer"], draft)
    assert not published["training"] and not published["summary"]["release_authorized"]

    target, accepted = await v._accepted(api, use)
    sibling, other = await v._accepted(api, use, "LOT-4")
    evidence = accepted["inspection"]["inspections"]
    assert len(evidence) == 2 and sum("review_sha256" in item for item in evidence) == 1
    assert len(other["inspection"]["inspections"]) == 1
    d = await calculate(owner, path)
    for seat in ("engineering", "quality", "purchasing"):
        d = await sign(clients, path, d, seat)
    assert d["release_ready"] and d["quality"]["status"] == "current"
    assert len(d["reviews"]) == 3 and reviewer not in {row["actor"] for row in d["reviews"]}

    async with _supplier_request(plant, use, d) as (buyer, supplier, spec):
        key = success(await buyer.post("/invitations", json=spec))["id"]
        url = "/inbox/" + key
        detail = success(await supplier.get(url))
        assert detail["parts"][0]["quantity"] == 40
        cad = await supplier.get(url + "/cad/1")
        assert cad.status_code == 200 and sha256(cad.content).hexdigest() == use["mesh_hash"]
        archive = await supplier.get(url + "/download.zip")
        assert archive.status_code == 200
        with ZipFile(BytesIO(archive.content)) as files:
            assert files.read("part.stl") == cad.content
        bid = success(await supplier.post(url + "/offers", json=OFFER))
        assert bid["amount"] == OFFER["amount"]
        correction = {**OFFER, "previous_id": bid["id"], "amount": "13.25", "idempotency_key": "revised"}

        async def held():
            await denied(supplier, key)
            assert (await supplier.post(url + "/offers", json=correction)).status_code == 404
            current = success(await owner.get(path))["decision"]
            assert current["id"] == d["id"] and current["reviews"] == d["reviews"]
            assert not current["missing_seats"] and current["reason_code"] == "quality"
            assert not current["release_ready"] and current["quality"]["blocked"]
            changed = success(await writer.get(target))
            assert changed["inspection"]["held"] and not changed["eligible"]
            assert changed["snapshot_sha256"] == accepted["snapshot_sha256"]
            unchanged = success(await writer.get(sibling))
            assert unchanged["eligible"] and unchanged["inspection"] == other["inspection"]
            assert unchanged["snapshot_sha256"] == other["snapshot_sha256"]

        if cause == "expired":
            monkeypatch.setattr(quality, "now", lambda: deadline)
        else:
            await post(owner, path + "/grants/" + grant["id"] + "/revoke",
                       cmd(use["version"], reason="End inspection assignment"), 200)
            await held()
            replacement = await post(owner, path + "/grants", cmd(
                use["version"], user_id=reviewer, action="quality", expires_at=q.u.future(),
                reason="New assignment for future inspections"))
            assert replacement["id"] != grant["id"]
        await held()


async def test_environment_excluded_estimate_cannot_authorize_an_unpriced_invitation(plant, lots):
    api, owner, path, use, clients = await setup(plant, lots)
    use = success(await owner.patch(path, json=cmd(
        use["version"], requirements={"service_environment": {"sour_service": True}})))
    await v._accepted(api, use)
    d = await calculate(owner, path, use["version"])
    # The aluminum route has a real price but no suitable material for the declared environment.
    row, = [e for e in d["snapshot"]["result"]["estimates"]
            if e["process"] == "cnc_3axis" and e["quantity"] == 40]
    assert row["unit_cost_usd"] > 0 and row["dfm_ready"] and row["environment_excluded"]
    for seat in ("engineering", "quality", "purchasing"):
        d = await sign(clients, path, d, seat)
    assert d["quality"]["status"] == "current" and not d["missing_seats"]
    assert not d["release_ready"] and d["reason_code"] == "route" and d["estimate"] is None
    active = success(await owner.get(path))
    assert active["estimate"] is None and "service environment" in active["price_reason"]
    async with _supplier_request(plant, use, d) as (buyer, supplier, spec):
        # Hiding prices must not bypass the release check for the underlying process.
        request = {**spec, "permissions": ["preview", "zip", "cad", "reply"]}
        for endpoint in ("/invitations/preview", "/invitations"):
            assert (await buyer.post(endpoint, json=request)).status_code == 409
        assert not success(await supplier.get("/inbox"))["invitations"]


async def test_release_waiting_on_quality_change_rechecks_after_commit_and_alerts_owner(plant, lots, monkeypatch):
    from fastapi import HTTPException
    from sqlalchemy import text

    from src.db.models import Notification
    from src.jobs.release_tasks import sweep_release_alerts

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
