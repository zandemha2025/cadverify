"""Tests for audit logging service and admin endpoint.

Covers: transactional/standalone audit writes, fail-closed security mutations,
query/export, admin access control, and the 90-day range limit.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _make_audit_entry(
    id_: int = 1,
    user_id: int = 42,
    user_email: str = "test@example.com",
    action: str = "analysis.created",
    resource_type: str = "analysis",
    resource_id: str | None = "abc123",
    detail_json: dict | None = None,
    ip_address: str | None = "127.0.0.1",
    user_agent: str | None = None,
    file_hash: str | None = "deadbeef",
    result_summary: str | None = "pass",
    timestamp: datetime | None = None,
):
    """Build a mock AuditLog-like object."""
    entry = MagicMock()
    entry.id = id_
    entry.user_id = user_id
    entry.user_email = user_email
    entry.action = action
    entry.resource_type = resource_type
    entry.resource_id = resource_id
    entry.detail_json = detail_json
    entry.ip_address = ip_address
    entry.user_agent = user_agent
    entry.file_hash = file_hash
    entry.result_summary = result_summary
    entry.timestamp = timestamp or datetime.now(timezone.utc)
    return entry


def _mock_session_factory(entries=None):
    """Return a patched get_session_factory that yields a mock session."""
    entries = entries or []
    session = AsyncMock()
    # SQLAlchemy's AsyncSession.add() is synchronous even though the session's
    # persistence methods are awaitable. Model that API accurately so tests do
    # not create an unawaited coroutine warning.
    session.add = MagicMock()

    exec_result = MagicMock()
    exec_result.scalars.return_value.all.return_value = entries
    session.execute.return_value = exec_result

    factory = MagicMock()
    factory.return_value = session
    # Support async context manager
    session.__aenter__ = AsyncMock(return_value=session)
    session.__aexit__ = AsyncMock(return_value=False)

    return factory, session


@pytest.mark.asyncio
async def test_append_audit_entry_uses_caller_transaction_without_commit():
    """A mutation owns the one commit boundary for itself and its audit row."""
    from src.services.audit_service import append_audit_entry

    session = AsyncMock()
    session.add = MagicMock()

    await append_audit_entry(
        session,
        7,
        "user.role_changed",
        "user",
        "9",
        {"new_role": "admin"},
        user_email="actor@example.com",
        org_id="org-1",
    )

    session.add.assert_called_once()
    session.commit.assert_not_awaited()
    entry = session.add.call_args.args[0]
    assert entry.action == "user.role_changed"
    assert entry.org_id == "org-1"


@pytest.mark.asyncio
async def test_log_action_propagates_commit_failure():
    """Standalone auth events fail closed when the ledger cannot commit."""
    factory, session = _mock_session_factory()
    session.commit.side_effect = RuntimeError("audit ledger unavailable")

    with patch("src.services.audit_service.get_session_factory", return_value=factory):
        from src.services.audit_service import log_action

        with pytest.raises(RuntimeError, match="audit ledger unavailable"):
            await log_action(
                user_id=42,
                user_email="test@example.com",
                action="auth.login",
                resource_type="session",
            )


@pytest.mark.asyncio
async def test_api_key_creation_does_not_commit_when_audit_append_fails():
    """A requested key cannot commit without a durable creation event."""
    from fastapi import Response

    from src.auth import keys_api

    session = AsyncMock()
    session.__aenter__.return_value = session
    factory = MagicMock(return_value=session)
    with patch.object(keys_api, "_session", return_value=factory), patch.object(
        keys_api, "_active_membership", new=AsyncMock(return_value=("org-1", "member"))
    ), patch.object(
        keys_api, "_insert_key", new=AsyncMock(return_value=(123, "prefix", "unused"))
    ) as insert, patch.object(
        keys_api, "append_audit_entry", new=AsyncMock(side_effect=RuntimeError("audit append failed"))
    ):
        with pytest.raises(RuntimeError, match="audit append failed"):
            await keys_api.create_key(keys_api.CreateIn(name="Analysis", scope="read"), Response(), user_id=7)

    insert.assert_awaited_once()
    session.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_platform_role_change_retires_old_dashboard_sessions_once():
    from src.api import admin_routes
    from src.services import audit_service

    target = MagicMock(id=9, email="target@example.test", role="analyst", session_version=7)
    session = AsyncMock()
    result = MagicMock()
    result.scalars.return_value.first.return_value = target
    session.execute.return_value = result
    ctx = MagicMock(user_id=7, is_superadmin=True, org_id=None)

    with patch.object(audit_service, "emit_event", new=AsyncMock()) as audit:
        for role, expected in [("viewer", 8), ("viewer", 8), ("analyst", 9)]:
            reply = await admin_routes.update_user_role(
                9, admin_routes.RoleUpdate(role=role), ctx=ctx, session=session
            )
            assert reply["role"] == role
            assert target.session_version == expected
        assert [c.kwargs["detail"]["new_role"] for c in audit.await_args_list] == ["viewer", "analyst"]


@pytest.mark.asyncio
async def test_role_change_does_not_commit_when_audit_append_fails():
    """A privileged role mutation and its audit evidence are one transaction."""
    from src.api import admin_routes
    from src.services import audit_service

    target = MagicMock(id=9, email="target@example.com", role="analyst")
    query_result = MagicMock()
    query_result.scalars.return_value.first.return_value = target
    session = AsyncMock()
    session.execute.return_value = query_result
    ctx = MagicMock(user_id=7, is_superadmin=True, org_id="org-1")

    with patch.object(
        audit_service,
        "emit_event",
        new=AsyncMock(side_effect=RuntimeError("audit append failed")),
    ):
        with pytest.raises(RuntimeError, match="audit append failed"):
            await admin_routes.update_user_role(
                9,
                admin_routes.RoleUpdate(role="admin"),
                ctx=ctx,
                session=session,
            )

    session.commit.assert_not_awaited()


# ---------------------------------------------------------------------------
# test_log_action_creates_entry
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_log_action_creates_entry():
    """log_action should add an AuditLog row and commit."""
    factory, session = _mock_session_factory()

    with patch("src.services.audit_service.get_session_factory", return_value=factory):
        from src.services.audit_service import log_action

        await log_action(
            user_id=42,
            user_email="test@example.com",
            action="analysis.created",
            resource_type="analysis",
            resource_id="ulid_123",
            file_hash="abc",
            result_summary="pass",
        )

    # Verify session.add was called with an AuditLog-like object
    assert session.add.called
    added_obj = session.add.call_args[0][0]
    assert added_obj.action == "analysis.created"
    assert added_obj.user_email == "test@example.com"
    assert added_obj.resource_type == "analysis"
    session.commit.assert_awaited_once()


# ---------------------------------------------------------------------------
# test_audit_log_preserves_email_after_user_delete
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_audit_log_preserves_email_after_user_delete():
    """Audit entry user_email is denormalized, survives user deletion."""
    factory, session = _mock_session_factory()

    with patch("src.services.audit_service.get_session_factory", return_value=factory):
        from src.services.audit_service import log_action

        # Create audit entry
        await log_action(
            user_id=99,
            user_email="deleted@example.com",
            action="analysis.created",
            resource_type="analysis",
        )

    added_obj = session.add.call_args[0][0]
    # user_email is stored directly on the row, not via FK
    assert added_obj.user_email == "deleted@example.com"
    # Even if user_id FK is SET NULL, the email column is preserved
    assert added_obj.user_id == 99


# ---------------------------------------------------------------------------
# test_query_audit_log_time_range
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_query_audit_log_time_range():
    """query_audit_log returns entries within the given time range."""
    now = datetime.now(timezone.utc)
    entries = [
        _make_audit_entry(id_=1, timestamp=now - timedelta(hours=1)),
        _make_audit_entry(id_=2, timestamp=now),
    ]
    factory, session = _mock_session_factory(entries)

    with patch("src.services.audit_service.get_session_factory", return_value=factory):
        from src.services.audit_service import query_audit_log

        result = await query_audit_log(
            start=now - timedelta(hours=2),
            end=now + timedelta(hours=1),
            session=session,
        )

    assert "entries" in result
    assert len(result["entries"]) == 2
    assert "has_more" in result
    assert result["has_more"] is False


# ---------------------------------------------------------------------------
# test_query_audit_log_filter_by_action
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_query_audit_log_filter_by_action():
    """query_audit_log filters entries by action when specified."""
    entries = [
        _make_audit_entry(id_=1, action="share.created"),
    ]
    factory, session = _mock_session_factory(entries)

    with patch("src.services.audit_service.get_session_factory", return_value=factory):
        from src.services.audit_service import query_audit_log

        now = datetime.now(timezone.utc)
        result = await query_audit_log(
            start=now - timedelta(days=1),
            end=now + timedelta(days=1),
            action="share.created",
            session=session,
        )

    assert len(result["entries"]) == 1
    assert result["entries"][0]["action"] == "share.created"


# ---------------------------------------------------------------------------
# test_export_audit_csv_format
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_export_audit_csv_format():
    """export_audit_csv returns CSV with correct header columns."""
    entries = [
        _make_audit_entry(id_=1, action="analysis.created"),
    ]
    factory, session = _mock_session_factory(entries)

    with patch("src.services.audit_service.get_session_factory", return_value=factory):
        from src.services.audit_service import export_audit_csv

        now = datetime.now(timezone.utc)
        csv_str = await export_audit_csv(
            start=now - timedelta(days=1),
            end=now + timedelta(days=1),
            session=session,
        )

    lines = csv_str.strip().split("\n")
    header = lines[0]
    assert "timestamp" in header
    assert "user_email" in header
    assert "action" in header
    assert "resource_type" in header
    # Should have header + 1 data row
    assert len(lines) == 2


# ---------------------------------------------------------------------------
# test_audit_export_requires_admin
# ---------------------------------------------------------------------------

def test_audit_export_requires_admin():
    """GET /audit-log requires ORG-admin: a non-admin member gets 403.

    W1 step 2: the gate is now ``require_org_role(OrgRole.admin)``. We stub the
    membership-resolution seam (``lookup_org_membership``) so no live DB is
    needed; a user whose org_role is not admin is rejected before any handler
    logic runs.
    """
    from unittest.mock import AsyncMock, patch

    from fastapi.testclient import TestClient

    from src.api.admin_routes import router
    from src.auth.require_api_key import AuthedUser, require_api_key
    from src.db.engine import get_db_session

    # Build a minimal app with the admin router
    from fastapi import FastAPI
    app = FastAPI()
    app.include_router(router)

    def _member_user():
        return AuthedUser(user_id=1, api_key_id=1, key_prefix="test", role="analyst")

    async def _fake_db():
        yield AsyncMock()

    app.dependency_overrides[require_api_key] = _member_user
    app.dependency_overrides[get_db_session] = _fake_db

    client = TestClient(app)
    # org_role="member" (< admin) -> 403 insufficient_org_role.
    with patch(
        "src.auth.rbac.lookup_org_membership",
        new=AsyncMock(return_value=("org-x", "member")),
    ):
        resp = client.get(
            "/api/v1/admin/audit-log?start=2026-01-01T00:00:00&end=2026-01-02T00:00:00"
        )
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "insufficient_org_role"


# ---------------------------------------------------------------------------
# test_audit_export_90_day_limit
# ---------------------------------------------------------------------------

def test_audit_export_90_day_limit():
    """GET /audit-log with >90 day range returns 400 (org-admin cleared)."""
    from unittest.mock import AsyncMock, patch

    from fastapi.testclient import TestClient

    from src.api.admin_routes import router
    from src.auth.require_api_key import AuthedUser, require_api_key
    from src.db.engine import get_db_session

    from fastapi import FastAPI
    app = FastAPI()
    app.include_router(router)

    def _admin_user():
        return AuthedUser(user_id=1, api_key_id=1, key_prefix="test", role="analyst")

    async def _fake_db():
        yield AsyncMock()

    app.dependency_overrides[require_api_key] = _admin_user
    app.dependency_overrides[get_db_session] = _fake_db

    client = TestClient(app)
    # org_role="admin" clears the gate; the 90-day window check then rejects.
    with patch(
        "src.auth.rbac.lookup_org_membership",
        new=AsyncMock(return_value=("org-x", "admin")),
    ):
        resp = client.get(
            "/api/v1/admin/audit-log?start=2026-01-01T00:00:00&end=2026-06-01T00:00:00"
        )
    assert resp.status_code == 400
    assert "90" in resp.text


# ---------------------------------------------------------------------------
# Ordering + cursor pagination against a real (in-memory SQLite) table
# ---------------------------------------------------------------------------


async def _sqlite_audit_sessionmaker():
    """In-memory SQLite with the real ``audit_log`` table shape;
    ``query_audit_log``'s own ``select(AuditLog)`` runs unmodified against it."""
    from src.db.models import AuditLog, Organization, User
    from tests.sqlite_tables import sqlite_sessionmaker

    return await sqlite_sessionmaker(Organization, User, AuditLog)


async def _seed_audit(maker, n: int, base: datetime):
    from src.db.models import AuditLog

    async with maker() as s:
        for i in range(1, n + 1):
            s.add(
                AuditLog(
                    id=i,
                    timestamp=base + timedelta(minutes=i),
                    user_email="auditor@example.com",
                    action=f"event.{i}",
                    resource_type="test",
                )
            )
        await s.commit()


@pytest.mark.asyncio
async def test_query_audit_log_returns_newest_entries_first():
    """The JSON audit read leads with the NEWEST entries, so a bounded first page
    (the Calibration screen shows the first 40 of a 50-row page) is the most
    recent activity, not the oldest rows in the window."""
    from src.services.audit_service import query_audit_log

    engine, maker = await _sqlite_audit_sessionmaker()
    try:
        base = datetime(2026, 10, 1, tzinfo=timezone.utc)
        await _seed_audit(maker, 5, base)
        async with maker() as s:
            result = await query_audit_log(
                start=base, end=base + timedelta(days=1), limit=3, session=s
            )
    finally:
        await engine.dispose()

    assert [e["id"] for e in result["entries"]] == [5, 4, 3]
    assert result["has_more"] is True
    assert result["next_cursor"] == "3"


@pytest.mark.asyncio
async def test_query_audit_log_cursor_pages_back_to_the_oldest_entry():
    """Following ``next_cursor`` walks strictly OLDER pages and reaches every entry
    in the window exactly once, ending with has_more=False / next_cursor=None."""
    from src.services.audit_service import query_audit_log

    engine, maker = await _sqlite_audit_sessionmaker()
    try:
        base = datetime(2026, 10, 1, tzinfo=timezone.utc)
        await _seed_audit(maker, 7, base)
        pages = []
        cursor = None
        async with maker() as s:
            for _ in range(10):  # bounded: a cursor bug must not loop forever
                page = await query_audit_log(
                    start=base,
                    end=base + timedelta(days=1),
                    cursor=cursor,
                    limit=3,
                    session=s,
                )
                pages.append(page)
                cursor = page["next_cursor"]
                if not page["has_more"]:
                    break
    finally:
        await engine.dispose()

    assert [[e["id"] for e in p["entries"]] for p in pages] == [
        [7, 6, 5],
        [4, 3, 2],
        [1],
    ]
    assert [p["has_more"] for p in pages] == [True, True, False]
    assert pages[-1]["next_cursor"] is None
