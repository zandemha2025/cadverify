"""Tests for the email + password auth router (src.auth.password).

Two layers:
  * Pure unit tests (no DB): Argon2 hashing, password policy, email shape, and
    the require_api_key dashboard-session cookie fallback.
  * One self-contained async integration test exercising the full flow
    (signup -> duplicate -> weak -> login -> me -> protected) against the real
    local Postgres. Skipped automatically when DATABASE_URL is not a Postgres
    URL, because the helpers use `ON CONFLICT ... RETURNING` + `email_lower`
    semantics that sqlite does not reproduce.

Run the integration test with:
    DATABASE_URL=postgresql://cadverify:localdev@localhost:5432/cadverify \
        .venv/bin/python -m pytest tests/test_auth_password.py -q
"""
from __future__ import annotations

import os
import uuid
from inspect import unwrap
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.testclient import TestClient

from src.auth.dashboard_session import sign
from src.auth.hashing import (
    hash_password,
    password_needs_rehash,
    verify_password,
)
from src.auth.password import _clean_email, _run_abuse_controls, _validate_password

_PG = os.environ.get("DATABASE_URL", "").startswith("postgresql")
_requires_pg = pytest.mark.skipif(
    not _PG, reason="requires local Postgres (set DATABASE_URL=postgresql://...)"
)


# ──────────────────────────────────────────────────────────────
# Argon2 password hashing — no DB
# ──────────────────────────────────────────────────────────────


def test_hash_password_is_argon2id_not_plaintext():
    h = hash_password("Passw0rd!")
    assert h != "Passw0rd!"
    assert h.startswith("$argon2id$")
    # Salt is random: two hashes of the same password differ.
    assert hash_password("Passw0rd!") != h


def test_verify_password_roundtrip():
    h = hash_password("Sup3rSecret")
    assert verify_password(h, "Sup3rSecret") is True
    assert verify_password(h, "wrong-password") is False


def test_verify_password_never_raises_on_garbage():
    assert verify_password("not-a-real-hash", "whatever") is False
    assert verify_password("", "x") is False


def test_password_needs_rehash_returns_bool():
    assert password_needs_rehash(hash_password("Passw0rd")) is False


# ──────────────────────────────────────────────────────────────
# Password policy + email shape — no DB
# ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "pw",
    [
        "short1",          # < 8
        "alllettersxyz",   # no digit
        "12345678",        # no letter
        "a1" + "x" * 130,  # > 128
    ],
)
def test_validate_password_rejects_weak(pw):
    with pytest.raises(HTTPException) as exc:
        _validate_password(pw)
    assert exc.value.status_code == 400
    assert exc.value.detail["code"] == "weak_password"


def test_validate_password_accepts_policy_valid():
    # No exception => valid.
    _validate_password("Passw0rd")
    _validate_password("a1bcdefg")
    _validate_password("é1234567")
    _validate_password("Abcdefg١")
    _validate_password("𝒜1" + "a" * 126)  # 128 code points, 129 UTF-16 units
    with pytest.raises(HTTPException):
        _validate_password("𝒜1" + "a" * 127)


def test_clean_email_trims_and_validates():
    assert _clean_email("  USER@Example.com ") == "USER@Example.com"
    for bad in ["", "no-at-sign", "a@b", "a@@b.com", "a b@c.com"]:
        with pytest.raises(HTTPException) as exc:
            _clean_email(bad)
        assert exc.value.detail["code"] == "invalid_email"


def test_released_auth_modes_close_unapproved_password_surfaces(monkeypatch):
    from src.auth.password import (
        _password_login_enabled,
        _public_password_signup_enabled,
        router,
    )

    monkeypatch.setenv("RELEASE", "sha-123")
    monkeypatch.delenv("PASSWORD_LOGIN_ENABLED", raising=False)
    monkeypatch.delenv("PUBLIC_PASSWORD_SIGNUP_ENABLED", raising=False)
    monkeypatch.setenv("AUTH_MODE", "saml")
    assert _password_login_enabled() is False
    assert _public_password_signup_enabled() is False

    app = FastAPI()
    app.include_router(router, prefix="/auth")
    response = TestClient(app).post(
        "/auth/signup",
        json={"email": "user@example.com", "password": "Password1"},
    )
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "password_signup_disabled"

    monkeypatch.setenv("AUTH_MODE", "password")
    assert _password_login_enabled() is True
    # Released password mode still requires email-first account creation.
    assert _public_password_signup_enabled() is False


def test_production_password_login_rejects_unsigned_direct_callers(monkeypatch):
    from src.auth.password import router

    monkeypatch.setenv("RELEASE", "sha-123")
    monkeypatch.setenv("AUTH_MODE", "password")
    monkeypatch.setenv("PASSWORD_LOGIN_ENABLED", "1")
    monkeypatch.setenv("PRODUCTION_AUTH_PROXY_REQUIRED", "1")
    monkeypatch.delenv("AUTH_PROXY_SECRET", raising=False)
    app = FastAPI()
    app.include_router(router, prefix="/auth")

    with patch(
        "src.auth.password.get_login_credentials", new_callable=AsyncMock
    ) as credentials:
        response = TestClient(app).post(
            "/auth/login",
            json={"email": "user@example.com", "password": "Password1"},
        )

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "auth_proxy_unavailable"
    credentials.assert_not_awaited()


# ──────────────────────────────────────────────────────────────
# Public pilot intake — durable, bounded, and retry-idempotent
# ──────────────────────────────────────────────────────────────


def _pilot_http_request() -> Request:
    return Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": "POST",
            "scheme": "https",
            "path": "/auth/pilot-request",
            "raw_path": b"/auth/pilot-request",
            "query_string": b"",
            "headers": [(b"user-agent", b"pilot-intake-test")],
            "client": ("203.0.113.8", 44321),
            "server": ("api.cadverify.com", 443),
        }
    )


def _pilot_body(**overrides):
    from src.auth.password import PilotRequestIn

    values = {
        "request_id": uuid.uuid4(),
        "email": "buyer@example.com",
        "company": "Example Manufacturing",
        "what": "Precision valve bodies",
        "deployment": "cloud",
        "website": "",
    }
    values.update(overrides)
    return PilotRequestIn(**values)


def _recorded_pilot():
    from src.db.models import AuditLog

    return AuditLog(
        action="pilot.requested",
        user_email="buyer@example.com",
        detail_json={
            "company": "Example Manufacturing",
            "what": "Precision valve bodies",
            "deployment": "cloud",
            "source": "company_form",
        },
    )


def _pilot_session(*, scalar=None) -> AsyncMock:
    session = AsyncMock()
    session.add = MagicMock()
    session.scalar = AsyncMock(return_value=scalar)
    return session


async def _call_pilot(body, session):
    from src.auth.password import create_pilot_request

    endpoint = unwrap(create_pilot_request)
    return await endpoint(body, _pilot_http_request(), Response(), session)


@pytest.mark.asyncio
async def test_pilot_request_commits_before_optional_notification(monkeypatch):
    monkeypatch.delenv("RELEASE", raising=False)
    monkeypatch.delenv("TURNSTILE_SECRET", raising=False)
    monkeypatch.delenv("RESEND_API_KEY", raising=False)
    monkeypatch.delenv("RESEND_FROM", raising=False)
    session = _pilot_session()
    body = _pilot_body()

    result = await _call_pilot(body, session)

    assert result == {
        "status": "received",
        "receipt": str(body.request_id),
        "notification": "recorded",
    }
    session.commit.assert_awaited_once()
    entry = session.add.call_args.args[0]
    assert entry.action == "pilot.requested"
    assert entry.resource_id == str(body.request_id)
    assert entry.user_email == "buyer@example.com"


@pytest.mark.asyncio
async def test_pilot_request_replay_returns_same_receipt_without_write(monkeypatch):
    monkeypatch.delenv("RELEASE", raising=False)
    monkeypatch.delenv("TURNSTILE_SECRET", raising=False)
    session = _pilot_session(scalar=_recorded_pilot())
    body = _pilot_body(company=" Example Manufacturing ", what="Precision valve bodies ")

    result = await _call_pilot(body, session)

    assert result == {"status": "received", "receipt": str(body.request_id)}
    session.add.assert_not_called()
    session.commit.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("concurrent", [False, True])
@pytest.mark.parametrize("change", [
    {"email": "edited@example.com"}, {"company": "New name"},
    {"what": "Different question"}, {"deployment": "vpc"},
])
async def test_pilot_receipt_does_not_confirm_different_details(monkeypatch, concurrent, change):
    from sqlalchemy.exc import IntegrityError

    monkeypatch.delenv("RELEASE", raising=False)
    monkeypatch.delenv("TURNSTILE_SECRET", raising=False)
    monkeypatch.delenv("RESEND_API_KEY", raising=False)
    original = _recorded_pilot()
    session = _pilot_session(scalar=original)
    if concurrent:
        session.scalar.side_effect = [None, original]
        session.commit.side_effect = IntegrityError("duplicate receipt", None, Exception())
    with pytest.raises(HTTPException) as error:
        await _call_pilot(_pilot_body(**change), session)
    assert error.value.status_code == 409
    assert error.value.detail["code"] == "pilot_request_changed"
    assert "buyer@example.com" not in str(error.value.detail)
    assert session.add.call_count == int(concurrent)
    assert session.rollback.await_count == int(concurrent)


@pytest.mark.asyncio
async def test_pilot_notification_does_not_copy_contact_details(monkeypatch):
    monkeypatch.delenv("RELEASE", raising=False)
    monkeypatch.delenv("TURNSTILE_SECRET", raising=False)
    monkeypatch.setenv("RESEND_API_KEY", "fixture")
    monkeypatch.setenv("RESEND_FROM", "sender@example.test")
    monkeypatch.setenv("PILOT_INBOX", "inbox@example.test")
    session = _pilot_session()
    body = _pilot_body()
    with patch("resend.Emails.send", return_value={"id": "fixture-id"}) as send, patch("resend.api_key"):
        result = await _call_pilot(body, session)
    send.assert_called_once()
    assert result["notification"] == "notified"
    assert session.commit.await_count == 2
    original, event = [call.args[0] for call in session.add.call_args_list]
    assert original.user_email == body.email and original.ip_address
    assert event.action == "pilot.notification_sent"
    assert event.resource_id == original.resource_id == str(body.request_id)
    assert "@" not in event.user_email and event.ip_address is None and event.user_agent is None
    assert event.detail_json == {"provider": "resend", "delivery_id": "fixture-id"}


@pytest.mark.asyncio
async def test_pilot_request_honeypot_is_success_without_db_or_provider(monkeypatch):
    monkeypatch.setenv("RELEASE", "release-sha")
    monkeypatch.delenv("TURNSTILE_SECRET", raising=False)
    session = _pilot_session()
    body = _pilot_body(website="https://bot.example")

    result = await _call_pilot(body, session)

    assert result == {"status": "received", "receipt": str(body.request_id)}
    session.scalar.assert_not_awaited()
    session.add.assert_not_called()
    session.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_pilot_request_concurrent_unique_collision_is_idempotent(monkeypatch):
    from sqlalchemy.exc import IntegrityError

    monkeypatch.delenv("RELEASE", raising=False)
    monkeypatch.delenv("TURNSTILE_SECRET", raising=False)
    session = _pilot_session()
    session.scalar = AsyncMock(side_effect=[None, _recorded_pilot()])
    session.commit = AsyncMock(
        side_effect=IntegrityError("duplicate receipt", params=None, orig=Exception())
    )
    body = _pilot_body()

    result = await _call_pilot(body, session)

    assert result == {"status": "received", "receipt": str(body.request_id)}
    session.rollback.assert_awaited_once()
    assert session.scalar.await_count == 2
    session.add.assert_called_once()


def test_initial_password_rotates_session_after_verified_login(monkeypatch):
    from src.auth.dashboard_session import require_dashboard_session, unsign_payload
    from src.auth.password import router

    monkeypatch.delenv("RELEASE", raising=False)
    app = FastAPI()
    app.include_router(router, prefix="/auth")
    app.dependency_overrides[require_dashboard_session] = lambda: 7

    with patch(
        "src.auth.password.set_password_hash",
        new_callable=AsyncMock,
        return_value=4,
    ) as set_hash:
        response = TestClient(app).post(
            "/auth/password/initialize", json={"password": "NewPassword1"}
        )

    assert response.status_code == 200
    payload = unsign_payload(response.json()["session"])
    assert payload is not None
    assert payload.user_id == 7
    assert payload.session_version == 4
    set_hash.assert_awaited_once()


def test_password_login_audit_failure_blocks_session(monkeypatch):
    from src.auth.password import router
    from src.services import audit_service

    monkeypatch.delenv("RELEASE", raising=False)
    app = FastAPI()
    app.include_router(router, prefix="/auth")

    with patch(
        "src.auth.password.get_login_credentials",
        new_callable=AsyncMock,
        return_value=(7, hash_password("Password1"), "analyst"),
    ), patch(
        "src.auth.models.user_is_active",
        new_callable=AsyncMock,
        return_value=True,
    ), patch(
        "src.auth.password.get_user_session_version",
        new_callable=AsyncMock,
        return_value=0,
    ), patch.object(
        audit_service,
        "log_action",
        new_callable=AsyncMock,
        side_effect=RuntimeError("audit ledger unavailable"),
    ):
        response = TestClient(app, raise_server_exceptions=False).post(
            "/auth/login",
            json={"email": "user@example.com", "password": "Password1"},
        )

    assert response.status_code == 500
    assert "session" not in response.text


@pytest.mark.asyncio
async def test_signup_rate_limit_can_be_disabled_for_local_e2e(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://cache:6379")
    monkeypatch.setenv("SIGNUP_RATE_LIMIT_DISABLED", "1")
    monkeypatch.delenv("RELEASE", raising=False)

    assert await _run_abuse_controls(_Req(), "local-e2e@example.com") == "ok"


@pytest.mark.asyncio
async def test_signup_rate_limit_disable_is_ignored_in_release(monkeypatch):
    import src.auth.signup_limits as signup_limits

    called = False

    async def record_call(request):  # noqa: ANN001
        nonlocal called
        called = True

    monkeypatch.setenv("REDIS_URL", "redis://cache:6379")
    monkeypatch.setenv("SIGNUP_RATE_LIMIT_DISABLED", "1")
    monkeypatch.setenv("RELEASE", "2026.07.08")
    monkeypatch.setattr(signup_limits, "per_ip_signup_limit", record_call)

    assert await _run_abuse_controls(_Req(), "prod@example.com") == "ok"
    assert called is True


# ──────────────────────────────────────────────────────────────
# require_api_key dashboard-session cookie fallback — no DB
# (lookup_session_user mocked, like test_require_api_key.py)
# ──────────────────────────────────────────────────────────────


class _Req:
    def __init__(self, cookies=None):
        self.client = type("C", (), {"host": "1.2.3.4"})()
        self.state = type("S", (), {})()
        self.cookies = cookies or {}


@pytest.mark.asyncio
async def test_require_api_key_accepts_session_cookie(monkeypatch):
    from src.auth import require_api_key as rak
    from src.auth.models import SessionUserRow

    monkeypatch.setattr(
        rak,
        "lookup_session_user",
        AsyncMock(
            return_value=SessionUserRow(
                user_id=7,
                role="analyst",
                is_active=True,
                session_version=0,
            )
        ),
    )
    req = _Req(cookies={"dash_session": sign(7)})
    user = await rak.require_api_key(req, authorization=None)
    assert user.user_id == 7
    assert user.api_key_id == 0          # session sentinel
    assert user.key_prefix == "session"
    assert user.role == "analyst"
    assert req.state.authed_user is user


@pytest.mark.asyncio
async def test_require_api_key_rejects_revoked_session_cookie(monkeypatch):
    from src.auth import require_api_key as rak
    from src.auth.models import SessionUserRow

    monkeypatch.setattr(
        rak,
        "lookup_session_user",
        AsyncMock(
            return_value=SessionUserRow(
                user_id=7,
                role="analyst",
                is_active=True,
                session_version=2,
            )
        ),
    )
    with pytest.raises(HTTPException) as exc:
        await rak.require_api_key(
            _Req(cookies={"dash_session": sign(7, session_version=1)}),
            authorization=None,
        )
    assert exc.value.status_code == 401
    assert exc.value.detail["code"] == "session_revoked"


@pytest.mark.asyncio
async def test_require_api_key_rejects_bad_session_cookie():
    from src.auth import require_api_key as rak

    with pytest.raises(HTTPException) as exc:
        await rak.require_api_key(
            _Req(cookies={"dash_session": "tampered.garbage"}), authorization=None
        )
    assert exc.value.status_code == 401
    assert exc.value.detail["code"] == "auth_missing"


@pytest.mark.asyncio
async def test_require_api_key_rejects_no_credential():
    from src.auth import require_api_key as rak

    with pytest.raises(HTTPException) as exc:
        await rak.require_api_key(_Req(), authorization=None)
    assert exc.value.detail["code"] == "auth_missing"


# ──────────────────────────────────────────────────────────────
# Full integration flow against real Postgres
# ──────────────────────────────────────────────────────────────


def _build_app() -> FastAPI:
    from src.auth.password import router as password_router
    from src.auth.require_api_key import AuthedUser, require_api_key

    app = FastAPI()
    app.include_router(password_router, prefix="/auth")

    @app.get("/protected")
    async def protected(user: AuthedUser = Depends(require_api_key)):  # noqa: ANN001
        return {
            "user_id": user.user_id,
            "api_key_id": user.api_key_id,
            "role": user.role,
        }

    return app


@_requires_pg
@pytest.mark.asyncio
async def test_full_signup_login_me_protected_flow(monkeypatch):
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import text

    import src.db.engine as eng
    from src.auth.disposable import normalize_email

    email = f"pwtest-{uuid.uuid4().hex[:12]}@example.com"
    email_norm = normalize_email(email)
    password = "Passw0rd123"
    monkeypatch.setenv("SIGNUP_RATE_LIMIT_DISABLED", "1")
    monkeypatch.delenv("RELEASE", raising=False)
    app = _build_app()
    transport = ASGITransport(app=app)

    try:
        async with AsyncClient(transport=transport, base_url="http://test") as ac:
            # 1. signup -> 200 + token + user
            r = await ac.post(
                "/auth/signup", json={"email": email, "password": password}
            )
            assert r.status_code == 200, r.text
            body = r.json()
            token = body["session"]
            assert token
            uid = body["user"]["id"]
            assert body["user"]["role"] == "analyst"

            # Argon2 hash persisted, NOT plaintext.
            async with eng.get_session_factory()() as s:
                row = (
                    await s.execute(
                        text(
                            "SELECT password_hash, auth_provider FROM users "
                            "WHERE id = :u"
                        ),
                        {"u": uid},
                    )
                ).first()
            assert row is not None
            assert row[0].startswith("$argon2id$")
            assert password not in row[0]
            assert row[1] == "password"

            # 2. duplicate email -> 409
            r = await ac.post(
                "/auth/signup", json={"email": email, "password": password}
            )
            assert r.status_code == 409
            assert r.json()["detail"]["code"] == "email_taken"

            # 3. weak password -> 400
            r = await ac.post(
                "/auth/signup",
                json={"email": f"x-{uuid.uuid4().hex[:8]}@example.com", "password": "weak"},
            )
            assert r.status_code == 400
            assert r.json()["detail"]["code"] == "weak_password"

            # 4. login wrong password -> 401 generic
            r = await ac.post(
                "/auth/login", json={"email": email, "password": "WrongPass99"}
            )
            assert r.status_code == 401
            assert r.json()["detail"]["code"] == "invalid_credentials"

            # 5. login success -> 200 + token
            r = await ac.post(
                "/auth/login", json={"email": email, "password": password}
            )
            assert r.status_code == 200, r.text
            login_token = r.json()["session"]
            assert login_token

            # 6. /auth/me with cookie -> 200 user
            r = await ac.get(
                "/auth/me", headers={"Cookie": f"dash_session={login_token}"}
            )
            assert r.status_code == 200, r.text
            me = r.json()
            assert me["id"] == uid
            assert me["email"] == email
            assert me["auth_provider"] == "password"

            # 7. /auth/me WITHOUT cookie -> 401
            r = await ac.get("/auth/me")
            assert r.status_code == 401
            assert r.json()["detail"]["code"] == "dashboard_auth_required"

            # 8. protected route accepts the session cookie (api_key_id=0)
            r = await ac.get(
                "/protected", headers={"Cookie": f"dash_session={login_token}"}
            )
            assert r.status_code == 200, r.text
            assert r.json()["api_key_id"] == 0
            assert r.json()["user_id"] == uid

            # 9. protected route WITHOUT any credential -> 401
            r = await ac.get("/protected")
            assert r.status_code == 401
            assert r.json()["detail"]["code"] == "auth_missing"

            # 10. logout -> 200 ok (single-browser cookie clear)
            r = await ac.post("/auth/logout")
            assert r.status_code == 200
            assert r.json()["ok"] is True

            # 11. logout-all with the live cookie bumps server-side version;
            # the old cookie is rejected everywhere after that.
            r = await ac.post(
                "/auth/logout-all",
                headers={"Cookie": f"dash_session={login_token}"},
            )
            assert r.status_code == 200, r.text
            assert r.json()["ok"] is True
            assert r.json()["session_version"] == 1

            r = await ac.get(
                "/protected", headers={"Cookie": f"dash_session={login_token}"}
            )
            assert r.status_code == 401
            assert r.json()["detail"]["code"] == "session_revoked"

            # A fresh login receives the current version and works again.
            r = await ac.post(
                "/auth/login", json={"email": email, "password": password}
            )
            assert r.status_code == 200, r.text
            fresh_token = r.json()["session"]
            r = await ac.get(
                "/protected", headers={"Cookie": f"dash_session={fresh_token}"}
            )
            assert r.status_code == 200, r.text

            # Existing password accounts can change it only after proving the
            # current password. Failures preserve the credential and session.
            headers = {"Cookie": f"dash_session={fresh_token}"}
            new_password = "ChangedPassw0rd456"
            r = await ac.post("/auth/password/initialize", headers=headers,
                              json={"password": new_password})
            assert r.status_code == 409
            r = await ac.post("/auth/password/initialize", headers=headers,
                              json={"password": new_password, "current_password": "WrongPass99"})
            assert r.status_code == 401
            assert r.json()["detail"]["code"] == "invalid_current_password"
            r = await ac.post("/auth/password/initialize", headers=headers,
                              json={"password": "weak", "current_password": password})
            assert r.status_code == 400
            r = await ac.get("/protected", headers=headers)
            assert r.status_code == 200
            r = await ac.get("/auth/me", headers=headers)
            assert r.json()["has_password"] is True
            r = await ac.post("/auth/password/initialize", headers=headers,
                              json={"password": new_password, "current_password": password})
            assert r.status_code == 200, r.text
            changed_token = r.json()["session"]
            assert changed_token != fresh_token
            assert password not in r.text and new_password not in r.text
            r = await ac.get("/protected", headers=headers)
            assert r.status_code == 401
            assert r.json()["detail"]["code"] == "session_revoked"
            r = await ac.get("/protected", headers={"Cookie": f"dash_session={changed_token}"})
            assert r.status_code == 200
            r = await ac.post("/auth/login", json={"email": email, "password": password})
            assert r.status_code == 401
            r = await ac.post("/auth/login", json={"email": email, "password": new_password})
            assert r.status_code == 200
            async with eng.get_session_factory()() as s:
                actions = (await s.execute(text(
                    "SELECT action FROM audit_log WHERE user_id = :u AND action = 'auth.password_changed'"
                ), {"u": uid})).scalars().all()
            assert actions == ["auth.password_changed"]
            # A concurrent writer that verified the old hash cannot overwrite
            # the already changed credential or revoke the new session.
            from src.auth.models import set_password_hash
            assert await set_password_hash(uid, hash_password("StalePassword789"),
                                           expected_hash=row[0]) is None
            r = await ac.get("/protected", headers={"Cookie": f"dash_session={changed_token}"})
            assert r.status_code == 200
    finally:
        # Clean up the test user + dispose the engine (same loop).
        try:
            async with eng.get_session_factory()() as s:
                await s.execute(
                    text("DELETE FROM users WHERE email_lower = :el"),
                    {"el": email_norm},
                )
                await s.commit()
        finally:
            await eng.dispose_engine()
