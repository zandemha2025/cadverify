"""Show the active workspace's upload policy before anyone selects a file."""

from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient

from src.api import billing, org_routes
from src.auth import phone_verify, validation_caps
from src.services import tenant_processors
from src.auth.dashboard_session import bind_boundary
from src.auth.models import SessionUserRow
from src.auth.require_api_key import AuthedUser, require_api_key


@pytest.mark.asyncio
@pytest.mark.parametrize("account_role,scope,may_write", [
    ("analyst", "read_write", True),
    ("admin", "read_write", True),
    ("viewer", "read_write", False),
    ("analyst", "read", False),
])
@pytest.mark.parametrize("restricted,incident,dedicated,active,mode", [
    (False, False, False, "my-org", "standard"),
    (True, False, False, "my-org", "controlled"),
    (False, False, True, "my-org", "controlled"),
    (False, True, False, "my-org", "paused"),
    (True, True, True, "my-org", "paused"),
    (True, False, False, "other-org", None),
])
async def test_memberships_report_only_the_authenticated_workspace_policy(
    monkeypatch, restricted, incident, dedicated, active, mode, account_role, scope, may_write,
):
    monkeypatch.setenv("ENTERPRISE_RESTRICTED", "on" if dedicated else "off")
    monkeypatch.setenv("ENTERPRISE_PROCESSORS", "on")
    monkeypatch.setattr(org_routes.limiter, "enabled", False)
    unrestricted = not restricted and not incident
    eligibility = AsyncMock(return_value=unrestricted)
    monkeypatch.setattr(tenant_processors, "account_allowed", eligibility)
    memberships = {
        "active_org_id": active,
        "organizations": [{"org_id": key, "org_role": "admin", "is_active": key == active} for key in ("my-org", "other-org")],
    }
    monkeypatch.setattr(org_routes.svc, "list_my_orgs", AsyncMock(return_value=memberships))

    async def member(request: Request):
        row = SessionUserRow(7, account_role, True, 0, restricted=restricted, incident_hold=incident)
        bind_boundary(request, row, "my-org")
        return AuthedUser(user_id=7, api_key_id=0, key_prefix="session", role=account_role, scope=scope)

    app = FastAPI()
    app.include_router(org_routes.router, prefix="/api/v1/orgs")
    app.dependency_overrides[require_api_key] = member
    app.dependency_overrides[org_routes.get_db_session] = lambda: None
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/orgs")
    if mode is None:
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "workspace_changed"
        assert response.headers["x-scalecad-workspace-changed"] == "1"
    else:
        assert response.status_code == 200
        assert response.json() == {
            **memberships, "upload_mode": mode, "account_can_write": may_write,
            "nonessential_processors": unrestricted and not dedicated,
        }
        if mode == "standard":
            eligibility.assert_awaited_once_with(None, 7)


@pytest.mark.asyncio
@pytest.mark.parametrize("processors,configured,member_allowed,required,public,available", [
    ("on", True, True, True, True, True),
    ("off", True, True, True, False, False),
    ("on", False, True, True, False, False),
    ("on", True, False, True, True, False),
    ("on", True, False, False, True, False),
])
async def test_sms_availability_does_not_waive_verification(
    monkeypatch, processors, configured, member_allowed, required, public, available,
):
    monkeypatch.delenv("ENTERPRISE_RESTRICTED", raising=False)
    monkeypatch.setenv("ENTERPRISE_PROCESSORS", processors)
    monkeypatch.setenv("SMS_VERIFICATION_REQUIRED", "on")
    for key in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_VERIFY_SERVICE_SID"):
        monkeypatch.setenv(key, "fixture" if configured else "")
    monkeypatch.setattr(billing, "billing_enabled", lambda: False)
    monkeypatch.setattr(phone_verify, "account_allowed", AsyncMock(return_value=member_allowed))
    monkeypatch.setattr(validation_caps, "get_session_factory", lambda: AsyncMock)
    quota = validation_caps.Allowance("trial", "work", 7, phone_required=required)
    monkeypatch.setattr(validation_caps, "_allowance", AsyncMock(return_value=quota))
    monkeypatch.setattr(validation_caps, "_counts", AsyncMock(return_value=(0, 0)))
    monkeypatch.setattr(validation_caps, "catalog_usage", AsyncMock(return_value={}))

    plans = await billing.public_plans()
    usage = await validation_caps.user_trial_usage(7)
    assert plans["free"]["phone_verification_required"] is True
    assert usage["phone_verification_required"] is required
    assert usage["phone_verification_available"] is available
    assert plans["free"]["phone_verification_available"] is public
