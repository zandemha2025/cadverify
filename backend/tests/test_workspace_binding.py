"""An old browser tab can narrow its destination, never authorize a different one."""
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from src.auth import dashboard_session as sessions, models, rbac
from src.auth.require_api_key import AuthedUser, require_api_key


@pytest.fixture
def browser(monkeypatch):
    """
    Sign in as one user with an active organization. The tab may have been
    opened before a switch or sign-in in a separate browser tab.
    """
    account = models.SessionUserRow(4, "analyst", True, 2, policy_org_id="current")
    monkeypatch.setattr(models, "lookup_session_user", AsyncMock(return_value=account))
    monkeypatch.setattr("src.auth.require_api_key.lookup_session_user", AsyncMock(return_value=account))
    monkeypatch.setattr(rbac, "lookup_org_membership", AsyncMock(return_value=("current", "member")))
    app = FastAPI()
    writes = []

    @app.post("/profile")
    async def profile(user_id: int = Depends(sessions.require_dashboard_session)):
        writes.append(("profile", user_id))
        return {"accepted": True}

    @app.post("/phone")
    async def phone(user: AuthedUser = Depends(require_api_key)):
        writes.append(("phone", user.user_id))
        return {"accepted": True}

    @app.get("/records")
    async def records(user: AuthedUser = Depends(rbac.require_role(rbac.Role.viewer))):
        return {"workspace": rbac.gate_org(user.user_id)}

    @app.post("/approve")
    async def approve(user: AuthedUser = Depends(rbac.require_role(rbac.Role.analyst))):
        writes.append(("approve", user.user_id, rbac.gate_org(user.user_id)))
        return {"accepted": True}

    @app.post("/check")
    async def check(user: AuthedUser = Depends(rbac.require_org_checker)):
        writes.append(("check", user.user_id, rbac.gate_org(user.user_id)))
        return {"accepted": True}

    with TestClient(app) as client:
        client.cookies.set(sessions.COOKIE_NAME, sessions.sign(4, session_version=2))
        yield client, writes


def stopped(response):
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "workspace_changed"
    assert response.headers["x-scalecad-workspace-changed"] == "1"
    assert response.headers["cache-control"] == "no-store"
    assert "current" not in response.text and "other" not in response.text


@pytest.mark.parametrize("path", ["/profile", "/phone", "/check"])
def test_a_tab_cannot_switch_accounts_mid_request(browser, path):
    client, writes = browser
    key = "x-scalecad-account-id"
    for bad in ["99", "", "04", "4, 99"]:
        stopped(client.post(path, headers={key: bad}))
    stopped(client.post(path, headers=[(key, "4"), (key, "99")]))
    a, b = sessions.sign(4, session_version=2), sessions.sign(99, session_version=2)
    for first, last in [(a, b), (b, a)]:
        stopped(client.post(path, headers={"cookie": f"dash_session={first}; dash_session={last}"}))
    assert not writes
    for headers in ({}, {key: "4"}):
        assert client.post(path, headers=headers).status_code == 200
    assert len(writes) == 2 and all(row[1] == 4 for row in writes)


def test_an_account_switch_is_distinct_from_an_organization_switch(browser):
    client, writes = browser
    account = ("x-scalecad-account-id", "4")
    org = "x-scalecad-workspace-id"
    for expected in ["other", "", "CURRENT"]:
        stopped(client.post("/check", headers=[account, (org, expected)]))
    stopped(client.post("/check", headers=[account, (org, "current"), (org, "other")]))
    assert not writes
    assert client.post("/check", headers=[account, (org, "current")]).status_code == 200
    assert writes == [("check", 4, "current")]


def test_expected_identifiers_alone_cannot_sign_in(browser):
    client, writes = browser
    client.cookies.clear()
    for path in ("/profile", "/phone", "/check"):
        response = client.post(path, headers={"x-scalecad-account-id": "4", "x-scalecad-workspace-id": "current"})
        assert response.status_code == 401
    assert not writes


def test_records_and_approval_require_the_tab_workspace_even_without_a_write_gate(browser):
    client, writes = browser
    key = "x-scalecad-workspace-id"
    assert client.get("/records").json() == {"workspace": None}
    for value in ("other", "", "current, other"):
        stopped(client.get("/records", headers={key: value}))
        stopped(client.post("/approve", headers={key: value}))
    assert not writes
    assert client.get("/records", headers={key: "current"}).json() == {"workspace": "current"}
    assert client.post("/approve", headers={key: "current"}).status_code == 200
    assert writes == [("approve", 4, "current")]
    assert client.get("/records").json() == {"workspace": None}


def test_missing_membership_refuses_the_sent_workspace_even_for_an_active_session(browser, monkeypatch):
    client, writes = browser
    monkeypatch.setattr(rbac, "lookup_org_membership", AsyncMock(return_value=None))
    stopped(client.post("/approve", headers={"x-scalecad-workspace-id": "current"}))
    assert not writes


@pytest.mark.asyncio
@pytest.mark.parametrize(("at_admission", "at_dispatch", "expected", "status", "received"), [
    ("current", "current", "current", 200, True),
    ("other", "other", "current", 409, False),
    (None, None, "current", 409, False),
    ("current", "other", "current", 409, True),
    ("current", "other", None, 409, True),
])
async def test_ingress_rejects_a_stale_workspace_before_parsing_and_rechecks_after_a_slow_body(
    monkeypatch, at_admission, at_dispatch, expected, status, received,
):
    from src.services.tenant_ingress import TenantIngress

    monkeypatch.setenv("DATABASE_URL", "in-process-stub")
    monkeypatch.delenv("ENTERPRISE_RESTRICTED", raising=False)
    account = models.SessionUserRow(4, "analyst", True, 2, policy_org_id=at_admission)
    monkeypatch.setattr("src.auth.require_api_key.lookup_session_user", AsyncMock(return_value=account))
    app = FastAPI()
    app.add_middleware(TenantIngress)
    reads, writes = [], []

    @app.post("/api/v1/review")
    async def review(body: dict, user: AuthedUser = Depends(require_api_key)):
        writes.append(user.user_id)
        return {"accepted": True}

    async def delayed():
        reads.append(True)
        account.policy_org_id = at_dispatch
        yield b"{}"

    headers = {"Content-Type": "application/json"}
    if expected is not None:
        headers["X-ScaleCAD-Workspace-ID"] = expected
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        client.cookies.set(sessions.COOKIE_NAME, sessions.sign(4, session_version=2))
        response = await client.post("/api/v1/review", headers=headers, content=delayed())
    assert response.status_code == status
    assert bool(reads) is received
    if status == 409:
        stopped(response)
        assert not writes
    else:
        assert writes == [4]
