"""Processor policy follows account membership across active organization changes."""
import os
import pytest
from src.auth.password import me
from tests.test_tenant_controls_pg import evidence, lab, profile, put  # noqa: F401
from tests.test_usages_pg import plant  # noqa: F401

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL")]


async def test_browser_assignment_follows_most_restrictive_membership(lab, monkeypatch):  # noqa: F811
    _, users, clients, _, _ = lab
    monkeypatch.delenv("ENTERPRISE_RESTRICTED", raising=False)
    monkeypatch.delenv("ENTERPRISE_PROCESSORS", raising=False)
    assert (await me(users["owner"]))["nonessential_processors"] is True
    await put(clients["owner"], 0, evidence(users))
    for role in ("owner", "viewer", "engineering"):
        assert (await me(users[role]))["nonessential_processors"] is False
    assert (await me(users["other"]))["nonessential_processors"] is True
    await put(clients["owner"], 1, profile(users, incident_hold=True))
    assert (await me(users["owner"]))["nonessential_processors"] is False
    monkeypatch.setenv("ENTERPRISE_PROCESSORS", "off")
    assert (await me(users["other"]))["nonessential_processors"] is False
