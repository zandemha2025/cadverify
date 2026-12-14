def _collect_route_paths(routes, prefix=""):
    paths = set()
    for route in routes:
        path = getattr(route, "path", None)
        if path is not None:
            paths.add(f"{prefix}{path}")

        nested = getattr(route, "routes", None)
        if nested:
            paths.update(
                _collect_route_paths(nested, f"{prefix}{getattr(route, 'prefix', '')}")
            )

    return paths


def test_oauth_router_importable():
    from src.auth.oauth import router
    paths = _collect_route_paths(router.routes)
    assert "/google/start" in paths
    assert "/google/callback" in paths


def test_magic_router_importable():
    from src.auth.magic_link import router
    paths = _collect_route_paths(router.routes)
    assert "/magic/start" in paths
    assert "/magic/verify" in paths


def test_main_wires_auth_routers():
    import os
    from unittest.mock import AsyncMock, patch

    os.environ.setdefault("SESSION_SECRET", "test-only")
    import importlib
    from fastapi.responses import RedirectResponse
    from fastapi.testclient import TestClient

    import main as mainmod
    importlib.reload(mainmod)

    # Hermetic: /auth/google/start would otherwise call authlib's
    # authorize_redirect, which performs a REAL network GET to
    # https://accounts.google.com/.well-known/openid-configuration
    # (OIDC discovery, via server_metadata_url) before it can even build the
    # redirect — independent of whether the test client follows redirects.
    # Mock the authlib call so this route-existence check never touches the
    # network, and disable follow_redirects as defense in depth so a 302 to
    # a real external host is never dereferenced by the test client either.
    with patch(
        "src.auth.oauth.oauth.google.authorize_redirect", new_callable=AsyncMock
    ) as mock_authorize_redirect:
        mock_authorize_redirect.return_value = RedirectResponse(
            "https://accounts.google.com/mock-authorize", status_code=302
        )
        client = TestClient(
            mainmod.app, raise_server_exceptions=False, follow_redirects=False
        )
        assert client.get("/auth/google/start").status_code != 404
        mock_authorize_redirect.assert_awaited_once()

    client = TestClient(mainmod.app, raise_server_exceptions=False)
    assert client.get("/auth/google/callback").status_code != 404
    assert client.post("/auth/magic/start").status_code != 404
    assert client.get("/auth/magic/verify").status_code != 404


def test_password_mode_with_magic_config_mounts_magic_without_google(monkeypatch):
    """Launch config: AUTH_MODE=password + the magic-link trio configured
    (RESEND_API_KEY/MAGIC_LINK_SECRET/DASHBOARD_ORIGIN) must mount
    /auth/magic/* WITHOUT any Google credentials — magic-link is decoupled
    from AUTH_MODE (see main._magic_link_enabled)."""
    import importlib

    from fastapi.testclient import TestClient

    import main as mainmod

    monkeypatch.setenv("AUTH_MODE", "password")
    monkeypatch.delenv("MAGIC_LINK_ENABLED", raising=False)
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")
    monkeypatch.delenv("GOOGLE_CLIENT_ID", raising=False)
    monkeypatch.delenv("GOOGLE_CLIENT_SECRET", raising=False)
    # MAGIC_LINK_SECRET and DASHBOARD_ORIGIN are already set to valid values
    # by the autouse _auth_env fixture in conftest.py.
    importlib.reload(mainmod)

    client = TestClient(mainmod.app, raise_server_exceptions=False)
    assert client.post("/auth/magic/start").status_code != 404
    assert client.get("/auth/magic/verify").status_code != 404
    # Google is NOT mounted — password+magic must not require it.
    assert client.get("/auth/google/start").status_code == 404
    assert client.get("/auth/google/callback").status_code == 404
    # Password auth stays mounted unconditionally.
    assert client.post("/auth/login").status_code != 404


def test_password_mode_without_resend_key_magic_absent(monkeypatch):
    """AUTH_MODE=password with the magic-link trio incomplete (no
    RESEND_API_KEY) → magic routes are NOT mounted (unchanged pre-fix
    behavior for an unconfigured password deployment); password login is
    unaffected."""
    import importlib

    from fastapi.testclient import TestClient

    import main as mainmod

    monkeypatch.setenv("AUTH_MODE", "password")
    monkeypatch.delenv("MAGIC_LINK_ENABLED", raising=False)
    monkeypatch.delenv("RESEND_API_KEY", raising=False)
    importlib.reload(mainmod)

    client = TestClient(mainmod.app, raise_server_exceptions=False)
    assert client.post("/auth/magic/start").status_code == 404
    assert client.get("/auth/magic/verify").status_code == 404
    assert client.get("/auth/google/start").status_code == 404
    assert client.post("/auth/login").status_code != 404


# ── Google sign-in against Postgres ─────
import os as _os
import uuid as _uuid

import pytest as _pytest

_requires_pg = _pytest.mark.skipif(
    not _os.environ.get("DATABASE_URL", "").startswith("postgresql"),
    reason="requires Postgres migrated to head",
)


async def _password_account(email: str) -> int:
    from src.auth.disposable import normalize_email
    from src.auth.models import create_password_user

    uid = await create_password_user(email, normalize_email(email), "x")
    assert uid is not None
    return uid


async def _drop(*emails: str) -> None:
    import src.db.engine as eng
    from sqlalchemy import text

    from src.auth.disposable import normalize_email

    try:
        async with eng.get_session_factory()() as s:
            ids = list((await s.execute(text("SELECT id FROM users WHERE email_lower = ANY(:e)"),
                                        {"e": [normalize_email(e) for e in emails]})).scalars().all())
            orgs = list((await s.execute(text("SELECT org_id FROM memberships WHERE user_id = ANY(:u)"),
                                         {"u": ids})).scalars().all())
            await s.execute(text("DELETE FROM audit_log WHERE user_id = ANY(:u)"), {"u": ids})
            await s.execute(text("DELETE FROM organizations WHERE id = ANY(:o)"), {"o": orgs})
            await s.execute(text("DELETE FROM users WHERE id = ANY(:u)"), {"u": ids})
            await s.commit()
    finally:
        await eng.dispose_engine()


@_requires_pg
@_pytest.mark.asyncio
async def test_google_callback_records_both_sign_ins_without_creating_credentials(monkeypatch):
    import base64
    from unittest.mock import AsyncMock

    import httpx
    from fastapi import Depends, FastAPI
    from fastapi.responses import RedirectResponse
    from sqlalchemy import text

    import src.db.engine as eng
    from src.auth import oauth
    from src.auth.dashboard_session import require_dashboard_session

    monkeypatch.setenv("DASHBOARD_ORIGIN", "https://workspace.example")
    monkeypatch.delenv("SESSION_COOKIE_DOMAIN", raising=False)
    monkeypatch.setenv("DASHBOARD_SESSION_SECRET", base64.b64encode(b"d" * 32).decode())
    tag = _uuid.uuid4().hex
    email = f"g-{tag}@example.com"
    profile = {"email": email, "sub": f"s-{tag}", "email_verified": True}
    monkeypatch.setattr(oauth.oauth.google, "authorize_access_token", AsyncMock(return_value={"userinfo": profile}))
    app = FastAPI()
    app.include_router(oauth.router, prefix="/auth")

    @app.get("/login/complete")
    async def complete():
        return RedirectResponse("/app", status_code=303)

    @app.get("/app")
    async def workspace(user_id: int = Depends(require_dashboard_session)):
        return {"user_id": user_id}

    visits = []
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://workspace.example") as client:
            for _ in range(2):
                response = await client.get("/auth/google/callback")
                assert response.status_code == 303
                assert response.headers["location"] == "https://workspace.example/login/complete"
                assert "dash_session=" in response.headers["set-cookie"]
                assert "cv_mint_once" not in response.headers["set-cookie"]
                bridge = await client.get(response.headers["location"])
                assert bridge.status_code == 303 and bridge.headers["location"] == "/app"
                opened = await client.get(bridge.headers["location"])
                assert opened.status_code == 200
                visits.append(opened.json()["user_id"])
                client.cookies.clear()
        async with eng.get_session_factory()() as session:
            uid = (await session.execute(text("SELECT id FROM users WHERE email_lower=:email"), {"email": email})).scalar_one()
            assert visits == [uid, uid]
            assert not (await session.execute(text("SELECT 1 FROM api_keys WHERE user_id=:id"), {"id": uid})).first()
            actions = (await session.execute(
                text("SELECT action FROM audit_log WHERE user_id=:id"), {"id": uid}
            )).scalars().all()
            assert actions.count("auth.login") == 2 and "api_key.created" not in actions
    finally:
        await _drop(email)


@_requires_pg
@_pytest.mark.asyncio
async def test_google_links_an_account_only_on_its_exact_address_and_its_own_subject():
    """users.email_lower drops "+tag", so "dana+x@corp" names dana@corp's row.
    A Google account for dana+x@corp must never open it; dana@corp's own Google
    account (any case) links once; a different Google account never opens it."""
    import src.db.engine as eng
    from fastapi import HTTPException
    from sqlalchemy import text

    from src.auth.disposable import normalize_email
    from src.auth.models import upsert_user

    tag = _uuid.uuid4().hex[:10]
    email = f"dana-{tag}@corp.example"
    local, domain = email.split("@")
    plus = f"{local}+x@{domain}"

    async def sub_of(uid: int):
        async with eng.get_session_factory()() as s:
            return (await s.execute(text("SELECT google_sub FROM users WHERE id = :u"), {"u": uid})).scalar_one()

    try:
        uid = await _password_account(email)
        with _pytest.raises(HTTPException) as refused:
            await upsert_user(plus, f"sub-plus-{tag}", normalize_email(plus), auth_provider="google")
        assert refused.value.status_code == 409
        assert refused.value.detail["code"] == "google_link_refused"
        assert "different form of this address" in refused.value.detail["message"]
        assert await sub_of(uid) is None

        assert await upsert_user(email.upper(), f"sub-{tag}", normalize_email(email), auth_provider="google") == uid
        assert await sub_of(uid) == f"sub-{tag}"
        assert await upsert_user(email, f"sub-{tag}", normalize_email(email), auth_provider="google") == uid

        with _pytest.raises(HTTPException) as other:
            await upsert_user(email, f"sub-other-{tag}", normalize_email(email), auth_provider="google")
        assert other.value.status_code == 409
        assert "linked to a different Google account" in other.value.detail["message"]
        assert await sub_of(uid) == f"sub-{tag}"
    finally:
        await _drop(email)


def test_same_mailbox_sets_aside_case_and_only_gmail_dots():
    from src.auth.models import _same_mailbox

    assert _same_mailbox("Dana.Smith@Gmail.com", "danasmith@gmail.com")
    assert _same_mailbox("danasmith@gmail.com", "dana.smith@gmail.com")
    assert _same_mailbox("dana.smith@googlemail.com", "DanaSmith@GoogleMail.com")
    assert _same_mailbox("Dana@Corp.example", "dana@corp.example")
    # A "+tag" is never set aside, and dots count everywhere else.
    assert not _same_mailbox("danasmith@gmail.com", "danasmith+x@gmail.com")
    assert not _same_mailbox("dana@corp.example", "dana+x@corp.example")
    assert not _same_mailbox("dana.smith@corp.example", "danasmith@corp.example")
    assert not _same_mailbox("danasmith@gmail.com", "danasmith@googlemail.com.evil.example")


@_requires_pg
@_pytest.mark.asyncio
async def test_google_links_a_gmail_account_whose_dots_differ_either_way_but_never_a_plus_tag():
    """Google guarantees dots never matter on Gmail: a dotted Google address
    links to an undotted stored one and the reverse. A "+tag" stays refused."""
    from fastapi import HTTPException

    from src.auth.disposable import normalize_email
    from src.auth.models import upsert_user

    tag = _uuid.uuid4().hex[:8]
    undotted, dotted_google = f"danasmith{tag}@gmail.com", f"Dana.Smith{tag}@gmail.com"
    dotted, undotted_google = f"lee.ray{tag}@gmail.com", f"leeray{tag}@gmail.com"
    try:
        stored_undotted = await _password_account(undotted)
        stored_dotted = await _password_account(dotted)
        # A "+tag" on the not-yet-linked account: refused, and it stays unlinked.
        plus = f"lee.ray{tag}+x@gmail.com"
        with _pytest.raises(HTTPException) as refused:
            await upsert_user(plus, f"sub-c-{tag}", normalize_email(plus), auth_provider="google")
        assert refused.value.status_code == 409 and refused.value.detail["code"] == "google_link_refused"
        assert "different form of this address" in refused.value.detail["message"]

        assert await upsert_user(dotted_google, f"sub-a-{tag}", normalize_email(dotted_google),
                                 auth_provider="google") == stored_undotted
        assert await upsert_user(undotted_google, f"sub-b-{tag}", normalize_email(undotted_google),
                                 auth_provider="google") == stored_dotted
    finally:
        await _drop(undotted, dotted)
