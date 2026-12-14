"""Processor policy follows account membership across active organization changes."""
import os
import pytest
from sqlalchemy import select
from src.auth.password import ProfileContextIn, me, profile_context
from src.db.engine import get_session_factory
from src.db.models import User
from tests.test_tenant_controls_pg import evidence, lab, profile, put  # noqa: F401
from tests.test_usages_pg import plant  # noqa: F401

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL")]


async def test_browser_assignment_follows_most_restrictive_membership(lab, monkeypatch):  # noqa: F811
    _, users, clients, _, _ = lab
    monkeypatch.delenv("ENTERPRISE_RESTRICTED", raising=False)
    monkeypatch.delenv("ENTERPRISE_PROCESSORS", raising=False)

    async def check(role, expected):
        assert (await me(users[role]))["nonessential_processors"] is expected
        refreshed = await clients[role].get("/api/v1/orgs")
        assert refreshed.status_code == 200
        assert refreshed.json()["nonessential_processors"] is expected

    await check("owner", True)
    await put(clients["owner"], 0, evidence(users))
    for role in ("owner", "viewer", "engineering"):
        await check(role, False)
    await check("other", True)
    await put(clients["owner"], 1, profile(users, incident_hold=True))
    await check("owner", False)
    monkeypatch.setenv("ENTERPRISE_PROCESSORS", "off")
    await check("other", False)


async def test_restricted_membership_blocks_a_delayed_profile_opt_in(lab, monkeypatch):  # noqa: F811
    _, users, clients, _, _ = lab
    monkeypatch.delenv("ENTERPRISE_RESTRICTED", raising=False)
    monkeypatch.delenv("ENTERPRISE_PROCESSORS", raising=False)
    profile_request = ProfileContextIn(analytics_consent=True, utm_campaign="Trial", timezone="UTC")

    async def update(uid):
        async with get_session_factory()() as db:
            await profile_context(profile_request, user_id=uid, session=db)
            return await db.scalar(select(User.signup_metadata).where(User.id == uid))

    expected = {"analytics_consent": True, "utm_campaign": "Trial", "timezone": "UTC"}
    assert await update(users["owner"]) == expected
    await put(clients["owner"], 0, evidence(users))
    assert await update(users["owner"]) == {"analytics_consent": False, "timezone": "UTC"}
    assert await update(users["engineering"]) == {"analytics_consent": False}
    assert await update(users["other"]) == expected
