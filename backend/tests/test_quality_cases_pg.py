"""Quality decisions through named dashboard sessions, real usage grants and PostgreSQL."""

import asyncio
import json
from datetime import timedelta
from uuid import uuid4

import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from src.api.imports import router as imports_router
from src.api.planning import router as planning_router
from src.api.quality import router
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.auth.rate_limit import limiter
from src.services import quality
from src.services.usage_access import now

from tests import test_import_staging_pg as staging
from tests import test_planning_api_pg as planning
from tests import test_usages_pg as u

plant = u.plant
pytestmark = u.pytestmark
BASE = "/api/v1/quality/cases"


@pytest_asyncio.fixture
async def lots(plant, monkeypatch):
    staging.enable_import_lab(monkeypatch)
    _, users, clients, mesh, _ = plant
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(router, prefix="/api/v1/quality")
    app.include_router(imports_router, prefix=staging.BASE)
    app.include_router(planning_router, prefix=planning.BASE)
    api = {
        r: AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
            cookies={COOKIE_NAME: sign(uid)} if uid else {},
        )
        for r, uid in {**users, "anonymous": None}.items()
    }
    owner = clients["owner"]
    usage = await u.post(owner, u.API, u.body(mesh))
    path = u.API + "/" + usage["id"]
    await u.grant(owner, path, users["quality"], "read")
    grant = await u.grant(owner, path, users["quality"], "quality")
    await u.grant(owner, path, users["viewer"], "read")
    try:
        yield api, usage, owner, path, grant
    finally:
        for client in api.values():
            await client.aclose()


def start(usage):
    return {
        "usage_id": usage["id"],
        "usage_version": usage["version"],
        "lot": "LOT-3",
        "specification": "Spec 27 v2",
        "quantity": 40,
        "reason": "Certificate missing",
        "command_id": uuid4().hex,
    }


def day(n=0):
    return (now() + timedelta(days=n)).date().isoformat()


def command(version, action, **values):
    return {
        "expected_version": version,
        "command_id": uuid4().hex,
        "action": action,
        "reason": "Reviewed lot",
        **values,
    }


def certificate(version):
    return command(
        version,
        "certificate",
        certificate={
            "reference": "CERT-A",
            "issuer": "Example lab",
            "sha256": "ab" * 32,
            "site": "A",
            "lot": "LOT-3",
            "specification": "Spec 27 v2",
            "quantity": 40,
            "issued": day(-2),
            "expires": day(4),
            "inspection_plan": "P1",
            "characteristic": "Length",
            "measured": "12.1",
            "lower": "12.0",
            "upper": "12.2",
            "unit": "mm",
            "samples": 2,
            "first_article": "pass",
            "inspected": day(-3),
        },
    )


async def test_missing_replaced_independent_review_and_revocation(lots):
    api, usage, owner, path, grant = lots
    writer = api["owner"]
    reviewer = api["quality"]
    body = start(usage)
    record = await u.post(writer, BASE, body)
    assert record["status"] == "missing" and record["version"] == 1 and record["can_edit"]
    assert (await u.post(writer, BASE, body))["id"] == record["id"]
    assert (await writer.post(BASE, json=start(usage))).status_code == 409
    detail = BASE + "/" + record["id"]
    endpoint = detail + "/events"
    for name in ("other", "viewer", "anonymous"):
        expected = 401 if name == "anonymous" else 404
        assert (await api[name].get(detail)).status_code == expected
        assert (await api[name].get(detail + "/export")).status_code == expected
    assert (await reviewer.post(endpoint, json=certificate(1))).status_code == 403
    candidate = await u.post(writer, endpoint, certificate(1))
    assert candidate["status"] == "pending" and not candidate["eligible"]
    accept = command(2, "accept")
    assert (await writer.post(endpoint, json=accept)).status_code == 403
    result = await u.post(reviewer, endpoint, accept)
    assert result["eligible"] and result["status"] == "current" and not result["release_authorized"]
    assert (await reviewer.get(BASE + "?eligible=true")).json()["cases"][0]["id"] == record["id"]
    export = await reviewer.get(detail + "/export")
    assert export.headers["cache-control"] == "private, no-store"
    assert "attachment" in export.headers["content-disposition"]
    assert export.json()["certificate"]["sha256"] == "ab" * 32 and "buy_price" not in export.text
    assert "mesh_hash" not in export.text and "sample" not in export.json()
    await u.post(owner, path + "/grants/" + grant["id"] + "/revoke", u.cmd(reason="Reassigned"), 200)
    assert not (await writer.get(detail)).json()["eligible"]
    assert (await reviewer.get(detail)).status_code == 404
    assert not (await writer.get(BASE + "?eligible=true")).json()["cases"]


async def test_held_evidence_cannot_be_waived(lots):
    api, usage, _, _, _ = lots
    writer = api["owner"]
    reviewer = api["quality"]
    item = await u.post(writer, BASE, start(usage))
    endpoint = BASE + "/" + item["id"] + "/events"
    version = 1
    for changes in (
        {"site": "sibling"},
        {"lot": "LOT-4"},
        {"quantity": 39},
        {"specification": "old"},
        {"expires": day(-1)},
        {"measured": "12.3"},
        {"first_article": "fail"},
    ):
        data = certificate(version)
        data["certificate"].update(changes)
        held = await u.post(writer, endpoint, data)
        version += 1
        assert held["status"] == "held" and held["reasons"] and not held["eligible"]
        assert (await reviewer.post(endpoint, json=command(version, "accept"))).status_code == 409
        assert (
            await writer.post(endpoint, json=command(version, "exception", expires=day(3), quantity=12))
        ).status_code == 409
    bad = certificate(version)
    bad["certificate"]["measured"] = "NaN"
    assert (await writer.post(endpoint, json=bad)).status_code == 422


async def test_inspection_after_issue_requires_new_evidence_and_retains_history(lots):
    api, usage, *_ = lots
    owner, reviewer = api["owner"], api["quality"]
    case = await u.post(owner, BASE, start(usage))
    path = BASE + "/" + case["id"]
    events = path + "/events"
    early = certificate(1)
    early["certificate"]["inspected"] = day(-1)
    held = await u.post(owner, events, early)
    reason = "Inspection date is after the certificate issue date."
    assert held["status"] == "held" and reason in held["reasons"]
    assert (await reviewer.post(events, json=command(2, "accept"))).status_code == 409

    replacement = certificate(2)
    replacement["certificate"]["inspected"] = replacement["certificate"]["issued"]
    assert (await u.post(owner, events, replacement))["status"] == "pending"
    assert (await u.post(reviewer, events, command(3, "accept")))["eligible"]
    history = (await owner.get(path + "/export?version=2")).json()
    assert history["historical"] and not history["eligible"] and reason in history["reasons"]
    assert history["certificate"] == early["certificate"]
    assert history["snapshot_sha256"] == held["snapshot_sha256"]


async def test_bounded_exception_replacement_and_spec_change(lots):
    api, usage, owner, path, _ = lots
    writer = api["owner"]
    reviewer = api["quality"]
    item = await u.post(writer, BASE, start(usage))
    detail = BASE + "/" + item["id"]
    endpoint = detail + "/events"
    for patch in (
        {"quantity": 41, "expires": day(3)},
        {"quantity": 3, "expires": day(-1)},
        {"quantity": 3, "expires": day(31)},
    ):
        assert (await writer.post(endpoint, json=command(1, "exception", **patch))).status_code == 422
    request = command(1, "exception", quantity=3, expires=day(2))
    pending = await u.post(writer, endpoint, request)
    assert pending["status"] == "pending"
    races = await asyncio.gather(*(reviewer.post(endpoint, json=command(2, "accept")) for _ in range(2)))
    assert sorted(r.status_code for r in races) == [201, 409]
    accepted = (await reviewer.get(detail)).json()
    assert accepted["status"] == "exception" and accepted["exception"]["quantity"] == 3
    assert not accepted["eligible"] and not accepted["release_authorized"]
    new = await u.post(writer, endpoint, command(3, "replacement"))
    assert new["status"] == "missing" and not new["exception"]
    await u.post(writer, endpoint, certificate(4))
    await u.post(reviewer, endpoint, command(5, "accept"))
    assert (await owner.patch(path, json=u.cmd(requirements={"annual_volume": 999}))).status_code == 200
    old = (await writer.get(detail)).json()
    assert old["status"] == "stale" and not old["eligible"]
    assert (await writer.post(endpoint, json=command(6, "replacement"))).status_code == 409
    assert not (await writer.get(BASE + "?eligible=true")).json()["cases"]


async def test_expiry_reopens_record_and_holds_linked_plan(lots, monkeypatch):
    api, usage, *_ = lots
    owner = api["owner"]
    created = await u.post(owner, BASE, start(usage))
    detail = BASE + "/" + created["id"]
    await u.post(owner, detail + "/events", certificate(1))
    await u.post(api["quality"], detail + "/events", command(2, "accept"))
    plan = await u.post(owner, planning.SCENARIOS, planning.new(usage_id=usage["id"], usage_version=1))
    assert not plan["stale"]
    original = now()
    monkeypatch.setattr(quality, "now", lambda: original + timedelta(days=5))
    assert not (await owner.get(BASE + "?eligible=true")).json()["cases"]
    result = (await owner.get(detail)).json()
    assert "Certificate expired." in result["reasons"] and result["status"] == "held"
    assert (await owner.get(planning.SCENARIOS + "/" + plan["id"])).json()["stale"]


async def test_qms_samples_must_fit_the_lot_before_independent_acceptance(lots):
    api, usage, *_ = lots
    owner, reviewer = api["owner"], api["quality"]
    case = await u.post(owner, BASE, start(usage))
    path = BASE + "/" + case["id"]
    events = path + "/events"
    data, rows = staging.editable("quality")
    row = rows[0]
    row.update(
        site_id=usage["site"],
        part_id=usage["design"]["part_number"],
        drawing=usage["design"]["revision"],
        lot="LOT-3",
        usage_id=usage["id"],
        usage_version="1",
        sample_count="41",
    )
    data.update(allowed_sites=[usage["site"]], expected_rows=1, content=json.dumps([row]))
    await staging.publish(owner, await staging.stage(owner, data))
    held = await u.post(owner, events, certificate(1))
    assert held["status"] == "held" and not held["eligible"]
    assert "Imported inspection sample count must be between one and the lot quantity." in held["reasons"]
    assert not held["inspection"]["inspections"][0]["current"]
    assert (await reviewer.post(events, json=command(2, "accept"))).status_code == 409

    row.update(sample_count="40.0", revision="0002", event_time=data["as_of"])
    data["content"] = json.dumps([row])
    await staging.publish(owner, await staging.stage(owner, data))
    changed = (await reviewer.get(path)).json()
    assert changed["inspection_changed"] and changed["inspection"]["inspections"][0]["current"]
    assert changed["status"] == "held" and not changed["can_accept"]
    assert (await u.post(owner, events, certificate(2)))["status"] == "pending"
    assert (await u.post(reviewer, events, command(3, "accept")))["eligible"]
    history = (await owner.get(path + "/export?version=2")).json()
    assert history["inspection_at_record"]["inspections"][0]["sample_count"] == "41"
    assert history["snapshot_sha256"] == held["snapshot_sha256"] and not history["eligible"]


async def test_qms_failure_overrides_local_acceptance_without_exporting_sibling_lot(lots):
    api, usage, *_ = lots
    owner = api["owner"]
    case = await u.post(owner, BASE, start(usage))
    path = BASE + "/" + case["id"]
    await u.post(owner, path + "/events", certificate(1))
    await u.post(api["quality"], path + "/events", command(2, "accept"))
    data, rows = staging.editable("quality")
    data["allowed_sites"] = [usage["site"]]
    for row in rows:
        row.update(
            site_id=usage["site"], part_id=usage["design"]["part_number"], usage_id=usage["id"], usage_version="1"
        )
    rows[0].update(lot="private-other-lot", certificate="private-other-certificate")
    rows[1]["lot"] = "LOT-3"
    data["content"] = json.dumps(rows)
    batch = await staging.stage(owner, data)
    assert batch["publishable"]
    await staging.publish(owner, batch)
    response = await owner.get(path + "/export")
    result = response.json()
    assert "private-other" not in response.text and len(result["inspection"]["inspections"]) == 1
    assert result["status"] == "held" and not result["eligible"] and result["inspection"]["held"]
    await u.post(owner, path + "/events", certificate(3))
    assert (await api["quality"].post(path + "/events", json=command(4, "accept"))).status_code == 409


async def test_dual_role_may_never_sign_own_submission(lots, plant):
    api, usage, owner, path, _ = lots
    _, users, _, _, _ = plant
    await u.grant(owner, path, users["quality"], "write")
    reviewer = api["quality"]
    item = await u.post(api["owner"], BASE, start(usage))
    endpoint = BASE + "/" + item["id"] + "/events"
    submission = certificate(1)
    pending = await u.post(reviewer, endpoint, submission)
    assert not pending["can_review"] and not pending["can_accept"]
    assert (await reviewer.post(endpoint, json=command(2, "accept"))).status_code == 403
    assert (await u.post(reviewer, endpoint, submission))["version"] == 2
    submission["reason"] = "Different submission"
    assert (await reviewer.post(endpoint, json=submission)).status_code == 409


async def test_rejected_and_expired_exceptions_never_qualify(lots, monkeypatch):
    api, usage, *_ = lots
    owner = api["owner"]
    reviewer = api["quality"]
    item = await u.post(owner, BASE, start(usage))
    path = BASE + "/" + item["id"]
    endpoint = path + "/events"
    await u.post(owner, endpoint, command(1, "exception", quantity=3, expires=day(1)))
    rejected = await u.post(reviewer, endpoint, command(2, "reject"))
    assert rejected["status"] == "held" and rejected["decision"] == "reject"
    assert (await reviewer.post(endpoint, json=command(3, "accept"))).status_code == 403
    await u.post(owner, endpoint, command(3, "exception", quantity=2, expires=day(1)))
    approved = await u.post(reviewer, endpoint, command(4, "accept"))
    assert approved["status"] == "exception"
    original = now()
    monkeypatch.setattr(quality, "now", lambda: original + timedelta(days=2))
    result = (await reviewer.get(path)).json()
    assert result["status"] == "held" and "Exception expired." in result["reasons"]
