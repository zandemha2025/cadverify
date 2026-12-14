"""Sign-in returns a session without issuing a key or sending people to key management."""
from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.auth.provisioning import ProvisionedLogin
from src.services.org_saml_service import SamlGroupAssignment

# ---------------------------------------------------------------------------
# Google OAuth callback
# ---------------------------------------------------------------------------


def _oauth_app():
    from src.auth.oauth import router

    app = FastAPI()
    app.include_router(router, prefix="/auth")
    return app


_TOKEN = {
    "userinfo": {"email": "user@example.com", "sub": "sub-123", "email_verified": True}
}


@pytest.mark.parametrize("verified", [None, False, "false", "yes"])
def test_google_callback_refuses_an_unverified_email(verified):
    """Google sign-in never creates or signs into an account on an unverified email."""
    userinfo = {"email": "user@example.com", "sub": "sub-123"}
    if verified is not None:
        userinfo["email_verified"] = verified
    app = _oauth_app()
    with patch("src.auth.oauth.oauth") as mock_oauth, patch(
        "src.auth.oauth.upsert_user", new_callable=AsyncMock, return_value=5
    ) as mock_upsert:
        mock_oauth.google.authorize_access_token = AsyncMock(
            return_value={"userinfo": userinfo}
        )
        client = TestClient(app, follow_redirects=False)
        resp = client.get("/auth/google/callback")

    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "oauth_email_unverified"
    assert "dash_session" not in resp.headers.get("set-cookie", "")
    mock_upsert.assert_not_called()


@pytest.mark.parametrize(
    "callback_origin,session_reaches_web",
    [("https://workspace.example", True), ("https://api.workspace.example", False)],
)
def test_google_opens_product_without_issuing_a_key(monkeypatch, callback_origin, session_reaches_web):
    from src.auth.dashboard_session import unsign

    monkeypatch.setenv("DASHBOARD_ORIGIN", "https://workspace.example/")
    monkeypatch.delenv("SESSION_COOKIE_DOMAIN", raising=False)
    with patch("src.auth.oauth.oauth") as mock_oauth, patch(
        "src.auth.two_step.sign_in_requirement_for", new_callable=AsyncMock, return_value=None
    ), patch(
        "src.auth.oauth.upsert_user", new_callable=AsyncMock, return_value=5
    ) as mock_upsert, patch(
        "src.auth.oauth.get_user_session_version", new_callable=AsyncMock, return_value=0
    ), patch(
        "src.services.audit_service.log_action", new_callable=AsyncMock
    ) as audit:
        mock_oauth.google.authorize_access_token = AsyncMock(return_value=_TOKEN)
        client = TestClient(_oauth_app(), base_url=callback_origin, follow_redirects=False)
        resp = client.get("/auth/google/callback")
    audit.assert_awaited_once_with(
        user_id=5, user_email="user@example.com", action="auth.login", resource_type="session",
        detail={"auth_provider": "google"}, ip_address="testclient", user_agent="testclient",
    )
    assert resp.status_code == 303
    assert resp.headers["location"] == "https://workspace.example/login/complete"
    assert "cv_mint_once" not in resp.headers.get("set-cookie", "")
    assert "dash_session=" in resp.headers.get("set-cookie", "")
    assert unsign(client.cookies["dash_session"]) == 5
    # Host-only cookies must stay on the callback host, even across the redirect.
    for url in (resp.headers["location"], "https://workspace.example/app"):
        request = client.build_request("GET", url)
        assert ("dash_session=" in request.headers.get("cookie", "")) is session_reaches_web
    mock_upsert.assert_awaited_once_with(
        "user@example.com", "sub-123", "user@example.com", auth_provider="google"
    )


# ---------------------------------------------------------------------------
# Magic-link verify
# ---------------------------------------------------------------------------


def _magic_app():
    from src.auth.magic_link import router

    app = FastAPI()
    app.include_router(router, prefix="/auth")
    return app


@pytest.mark.parametrize("created", [True, False])
def test_magic_verify_opens_product_without_issuing_a_key(created, monkeypatch):
    monkeypatch.setenv("DASHBOARD_ORIGIN", "https://workspace.example")
    monkeypatch.delenv("PRODUCTION_AUTH_PROXY_REQUIRED", raising=False)
    monkeypatch.setattr("src.auth.magic_link._owes_two_step", AsyncMock(return_value=False))
    monkeypatch.setattr("src.auth.magic_link._two_step_login", AsyncMock(return_value=None))
    app = _magic_app()
    fake_redis = AsyncMock()
    fake_redis.ttl = AsyncMock(return_value=900)
    fake_redis.getdel = AsyncMock(return_value="1")
    with patch("src.auth.magic_link._verify", return_value="user@example.com"), patch(
        "src.auth.magic_link._r", return_value=fake_redis
    ), patch(
        "src.auth.magic_link.provision_authenticated_login",
        new_callable=AsyncMock,
        return_value=ProvisionedLogin(
            user_id=5,
            user_email="user@example.com",
            session_version=0,
            created=created,
            group_assignment=SamlGroupAssignment(matched=False),
        ),
    ) as provision:
        client = TestClient(app, follow_redirects=False)
        resp = client.get(f"/auth/magic/verify?token={'a' * 32}")

    assert resp.status_code == 303
    assert resp.headers["location"] == "https://workspace.example/verify"
    assert "dash_session=" in resp.headers.get("set-cookie", "")
    assert "cv_mint_once" not in resp.headers.get("set-cookie", "")
    provision.assert_awaited_once_with(
        email="user@example.com",
        provider="magic_link",
        default_role="analyst",
        # Where the sign-in came from (TestClient's peer and browser).
        ip_address="testclient",
        user_agent="testclient",
    )
