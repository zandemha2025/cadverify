"""Account metadata stays bounded and the CRM payload never includes credentials."""
import pytest
import os
from pydantic import ValidationError


def test_signup_profile_validation_and_metadata_allowlist():
    from src.auth.password import SignupIn
    from src.services.customer_sync import profile_metadata
    body = SignupIn(email="lead@example.com", password="Password1", name=" Nazeem Ahmed ", phone="+1 (555) 123-4567", timezone="America/New_York", analytics_consent=True)
    assert body.name == "Nazeem Ahmed"
    assert body.phone == "+1 (555) 123-4567"
    assert SignupIn(email="a@b.com", password="Password1", utm_campaign="summer & fall").utm_campaign == ""
    assert profile_metadata(body) == {"timezone": "America/New_York", "analytics_consent": True}
    with pytest.raises(ValidationError):
        SignupIn(email="a@b.com", password="Password1", phone="call me at <script>")
    with pytest.raises(ValidationError):
        SignupIn(email="a@b.com", password="Password1", name="x" * 161)


def test_crm_payload_allowlists_fields_and_preserves_status_on_update():
    from datetime import datetime, timezone
    from src.services.customer_sync import notion_properties
    user = {"id": 42, "email": "lead@example.com", "full_name": "A Person", "phone": "+15551234567", "created_at": datetime(2026, 10, 11, tzinfo=timezone.utc), "last_seen_at": None, "auth_provider": "password", "signup_metadata": {"timezone": "America/New_York", "country": "US", "password": "SECRET"}, "password_hash": "HASH"}
    properties = notion_properties(user)
    assert properties["Account ID"]["rich_text"][0]["text"]["content"] == "scalecad-user-42"
    assert properties["Joined at"]["date"]["start"] == "2026-10-11T00:00:00+00:00"
    assert properties["Company"]["title"][0]["text"]["content"] == "A Person"
    assert properties["Contact Person"]["rich_text"][0]["text"]["content"] == "A Person"
    assert "Name" not in properties
    assert "Status" not in properties
    assert "SECRET" not in str(properties) and "HASH" not in str(properties)


def _crm(metadata):
    from src.services.customer_sync import notion_properties
    return notion_properties({
        "id": 42, "email": "person@example.test", "full_name": "A Person", "phone": "+15550100",
        "auth_provider": "password", "created_at": None, "last_seen_at": None, "signup_metadata": metadata,
    })


@pytest.mark.parametrize("consent", [False, "true", 1, None])
def test_signup_and_historical_projection_require_boolean_opt_in(consent):
    from src.auth.password import SignupIn
    from src.services.customer_sync import profile_metadata
    fields = {"timezone": "UTC", "utm_source": "first", "utm_campaign": "launch", "utm_medium": "email"}
    if consent is not None:
        fields["analytics_consent"] = consent
    body = SignupIn(email="person@example.test", password="Password1", **fields)
    assert profile_metadata(body) == {"timezone": "UTC"}
    projected = _crm({**fields, "country": "US", "region": "MI", "city": "Troy"})
    for name in ("Source", "Campaign", "Country", "Region", "City"):
        assert projected[name] == {"rich_text": []}
    assert projected["Timezone"]["rich_text"][0]["text"]["content"] == "UTC"
    assert projected["Phone"]["phone_number"] == "+15550100"
    assert projected["Company"]["title"][0]["text"]["content"] == "A Person"


def test_invalid_optional_labels_never_block_signup_or_leak_into_sync():
    from src.auth.password import SignupIn
    from src.services.customer_sync import profile_metadata
    for bad in (None, 42, {"code": "a"}, "https://example.test", "person@example.test", "example.test",
                "Bearer demo", "sk_demo", "api-key-test", "cv_live_test", "abc123" * 4, "𐐀" * 51):
        fields = {"analytics_consent": True, "utm_source": bad, "utm_campaign": " 測定具 ", "utm_medium": "Größe"}
        body = SignupIn(email="person@example.test", password="Password1", **fields)
        assert profile_metadata(body) == {"analytics_consent": True, "utm_campaign": "測定具", "utm_medium": "Größe"}
        projected = _crm({**fields, "city": bad, "timezone": bad, "country": "Côte d’Ivoire"})
        assert projected["Source"] == projected["City"] == projected["Timezone"] == {"rich_text": []}
        assert projected["Campaign"]["rich_text"][0]["text"]["content"] == "測定具"
        assert projected["Country"]["rich_text"][0]["text"]["content"] == "Côte d’Ivoire"


def test_profile_preserves_first_campaign_only_during_continuous_consent():
    from src.auth.password import ProfileContextIn
    from src.services.customer_sync import merge_profile
    independent = {"timezone": "UTC", "company": "Company"}
    old = {**independent, "analytics_consent": True, "utm_source": "first", "city": "Boston"}
    assert merge_profile(old, ProfileContextIn(
        analytics_consent=True, utm_source="other", utm_campaign="unrelated",
    )) == old
    revoked = merge_profile(old, ProfileContextIn(utm_source="ignored"))
    assert revoked == {**independent, "analytics_consent": False}
    renewed = ProfileContextIn(analytics_consent=True)
    assert merge_profile(revoked, renewed) == {**independent, "analytics_consent": True}
    replay = ProfileContextIn(analytics_consent=True, utm_source="first")
    assert merge_profile({}, replay) == {"analytics_consent": True, "utm_source": "first"}
    reopted = merge_profile(revoked, replay)
    assert reopted == {**independent, "analytics_consent": True}
    assert merge_profile(reopted, replay) == reopted
    assert merge_profile({"utm_source": "first"}, replay) == {"analytics_consent": True}
    for previous in [False, "true", None]:
        assert merge_profile({**old, "analytics_consent": previous}, renewed) == {
            **independent, "analytics_consent": True,
        }


def test_crm_location_payload_is_bounded_and_excludes_other_account_data():
    from src.auth.password import CrmLocationIn
    assert CrmLocationIn(account_id="scalecad-user-42", city=" Boston ").city == "Boston"
    for body in (
        {"account_id": "42"},
        {"account_id": "scalecad-user-42", "city": "x" * 101},
        {"account_id": "scalecad-user-42", "country": "US\n"},
        {"account_id": "scalecad-user-42", "city": "local@example.test"},
        {"account_id": "scalecad-user-42", "country": "https://example.test"},
        {"account_id": "scalecad-user-42", "ip": "192.0.2.1"},
    ):
        with pytest.raises(ValidationError):
            CrmLocationIn(**body)


@pytest.mark.skipif(not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires Postgres")
@pytest.mark.asyncio
async def test_crm_location_webhook_auth_consent_and_durable_sync(monkeypatch):
    import uuid
    import httpx
    from fastapi import FastAPI
    from sqlalchemy import text
    from src.auth.password import router
    from src.db.engine import get_session_factory, dispose_engine
    monkeypatch.setenv("RELEASE", "dev")
    monkeypatch.setenv("PUBLIC_PASSWORD_SIGNUP_ENABLED", "1")
    monkeypatch.delenv("POSTHOG_CRM_WEBHOOK_TOKEN", raising=False)
    token = "test-crm-webhook-" + "x" * 32
    app = FastAPI()
    app.include_router(router, prefix="/auth")
    uid = None
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
            response = await client.post("/auth/signup", json={"email": f"geo-{uuid.uuid4().hex}@example.com", "password": "Password123"})
            assert response.status_code == 200, response.text
            uid = response.json()["user"]["id"]
            account = {"cookie": f"dash_session={response.json()['session']}", "X-ScaleCAD-Account-ID": str(uid)}
            body = {"account_id": f"scalecad-user-{uid}", "country": "United States", "region": "Massachusetts", "city": "Boston"}
            assert (await client.post("/auth/crm/location", json=body)).status_code == 503
            monkeypatch.setenv("POSTHOG_CRM_WEBHOOK_TOKEN", token)
            assert (await client.post("/auth/crm/location", json=body)).status_code == 401
            assert (await client.post("/auth/crm/location", json=body, headers={"authorization": "Bearer wrong"})).status_code == 401
            headers = {"authorization": f"Bearer {token}"}
            # A valid webhook cannot enrich an account that has not consented.
            assert (await client.post("/auth/crm/location", json=body, headers=headers)).status_code == 200
            async with get_session_factory()() as db:
                assert (await db.scalar(text("SELECT signup_metadata FROM users WHERE id=:id"), {"id": uid})) == {}
                await db.execute(text(
                    "UPDATE users SET signup_metadata=jsonb_build_object('analytics_consent', 'true'::text), "
                    "crm_sync_after='infinity' WHERE id=:id"
                ), {"id": uid})
                await db.commit()
            assert (await client.post("/auth/crm/location", json=body, headers=headers)).status_code == 200
            async with get_session_factory()() as db:
                assert (await db.scalar(text("SELECT signup_metadata FROM users WHERE id=:id"), {"id": uid})) == {"analytics_consent": "true"}
                await db.execute(text("UPDATE users SET signup_metadata=CAST(:metadata AS jsonb), crm_sync_after='infinity' WHERE id=:id"), {"id": uid, "metadata": '{"analytics_consent":true,"timezone":"America/New_York"}'})
                await db.commit()
            assert (await client.post("/auth/crm/location", json=body, headers=headers)).status_code == 200
            async with get_session_factory()() as db:
                row = (await db.execute(text("SELECT signup_metadata, crm_sync_after <= now() FROM users WHERE id=:id"), {"id": uid})).first()
                assert row[0] == {"analytics_consent": True, "timezone": "America/New_York", "country": "United States", "region": "Massachusetts", "city": "Boston"}
                assert row[1]
                await db.execute(text("UPDATE users SET crm_sync_after='infinity' WHERE id=:id"), {"id": uid})
                await db.commit()
            # Retried delivery is a no-op after the same values were committed.
            assert (await client.post("/auth/crm/location", json=body, headers=headers)).status_code == 200
            async with get_session_factory()() as db:
                assert await db.scalar(text("SELECT crm_sync_after='infinity' FROM users WHERE id=:id"), {"id": uid})
                await db.execute(text(
                    "UPDATE users SET signup_metadata=signup_metadata || jsonb_build_object('utm_source', 'first'::text), "
                    "last_seen_at=now() WHERE id=:id"
                ), {"id": uid})
                await db.commit()
            stale = {**account, "X-ScaleCAD-Account-ID": str(uid + 1)}
            withdraw = {"analytics_consent": False}
            denied = await client.post("/auth/me/profile", json=withdraw, headers=stale)
            assert denied.status_code == 409
            error = denied.json()
            assert error.get("detail", error)["code"] == "workspace_changed"
            async with get_session_factory()() as db:
                assert await db.scalar(text("SELECT crm_sync_after='infinity' FROM users WHERE id=:id"), {"id": uid})
                assert await db.scalar(text("SELECT signup_metadata->>'city' FROM users WHERE id=:id"), {"id": uid}) == "Boston"
                await db.execute(text("UPDATE users SET signup_metadata=signup_metadata || jsonb_build_object('analytics_consent', false) WHERE id=:id"), {"id": uid})
                await db.commit()
            body["city"] = "Elsewhere"
            assert (await client.post("/auth/crm/location", json=body, headers=headers)).status_code == 200
            async with get_session_factory()() as db:
                row = (await db.execute(text("SELECT signup_metadata->>'city', crm_sync_after='infinity' FROM users WHERE id=:id"), {"id": uid})).first()
                assert row == ("Boston", True)
            # Clean an older denial even within the hour. A fresh opt-in must
            # not restore either the location or the original campaign.
            for consent in (False, True):
                update = await client.post("/auth/me/profile", json={"analytics_consent": consent}, headers=account)
                assert update.status_code == 200
                async with get_session_factory()() as db:
                    row = (await db.execute(text(
                        "SELECT signup_metadata, crm_sync_after <= now() FROM users WHERE id=:id"
                    ), {"id": uid})).first()
                    assert row == ({"analytics_consent": consent, "timezone": "America/New_York"}, True)
                    await db.execute(text("UPDATE users SET crm_sync_after='infinity' WHERE id=:id"), {"id": uid})
                    await db.commit()
    finally:
        if uid:
            async with get_session_factory()() as db:
                await db.execute(text("DELETE FROM audit_log WHERE user_id=:id"), {"id": uid})
                await db.execute(text("DELETE FROM users WHERE id=:id"), {"id": uid})
                await db.commit()
        await dispose_engine()


@pytest.mark.asyncio
async def test_notion_retry_recovers_created_page_without_duplicates():
    from datetime import datetime, timezone
    import json
    import httpx
    from src.services.customer_sync import sync_notion_user
    page_id = "01234567-89ab-4def-8123-456789abcdef"
    calls = []
    def handle(request):
        calls.append(request)
        if request.url.path.endswith("/query"):
            return httpx.Response(200, json={"results": [{"id": page_id}]})
        assert request.method == "PATCH"
        assert "Status" not in request.content.decode()
        assert "Company" not in request.content.decode()
        props = json.loads(request.content)["properties"]
        for key in ("Source", "Campaign", "Country", "Region", "City"):
            assert props[key] == {"rich_text": []}
        return httpx.Response(200, json={"id": page_id})
    user = {"id": 42, "email": "lead@example.com", "full_name": None, "phone": None, "created_at": datetime.now(timezone.utc), "last_seen_at": None, "auth_provider": "oidc", "signup_metadata": {"analytics_consent": False, "utm_source": "withdrawn", "city": "Troy"}}
    async with httpx.AsyncClient(base_url="https://api.notion.com", transport=httpx.MockTransport(handle)) as client:
        assert await sync_notion_user(client, user, page_id) == page_id
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_new_lead_uses_existing_clients_database_schema():
    from datetime import datetime, timezone
    import json
    import httpx
    from src.services.customer_sync import sync_notion_user
    page_id = "01234567-89ab-4def-8123-456789abcdef"
    data_source = "6e8703f9-0aae-8263-b7b8-070691bd03f0"
    def handle(request):
        if request.url.path.endswith("/query"):
            return httpx.Response(200, json={"results": []})
        body = json.loads(request.content)
        assert body["parent"]["data_source_id"] == data_source
        assert body["properties"]["Status"] == {"status": {"name": "New Lead"}}
        assert body["properties"]["Company"]["title"][0]["text"]["content"] == "lead@example.com"
        assert body["properties"]["Contact Person"] == {"rich_text": []}
        return httpx.Response(200, json={"id": page_id})
    user = {"id": 42, "email": "lead@example.com", "full_name": None, "phone": None, "created_at": datetime.now(timezone.utc), "last_seen_at": None, "auth_provider": "oidc", "signup_metadata": {}}
    async with httpx.AsyncClient(base_url="https://api.notion.com", transport=httpx.MockTransport(handle)) as client:
        assert await sync_notion_user(client, user, data_source) == page_id


@pytest.mark.skipif(not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires Postgres")
@pytest.mark.asyncio
async def test_profile_signup_crm_retry_and_sync_with_real_postgres(monkeypatch):
    import uuid
    import httpx
    from fastapi import FastAPI
    from sqlalchemy import text
    from src.auth.password import router
    from src.db.engine import get_session_factory, dispose_engine
    from src.services import customer_sync
    monkeypatch.setenv("RELEASE", "dev")
    monkeypatch.setenv("SIGNUP_RATE_LIMIT_DISABLED", "1")
    monkeypatch.setenv("PUBLIC_PASSWORD_SIGNUP_ENABLED", "1")
    monkeypatch.setenv("NOTION_INTEGRATION_TOKEN", "test-not-real")
    monkeypatch.setenv("NOTION_CRM_DATA_SOURCE_ID", "6e8703f9-0aae-8263-b7b8-070691bd03f0")
    app = FastAPI()
    app.include_router(router, prefix="/auth")
    uid = None
    previous_sync = []
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
            response = await client.post("/auth/signup", json={"email": f"crm-{uuid.uuid4().hex}@example.com", "password": "Password123", "name": "A Person", "phone": "+15551234567", "timezone": "America/New_York"})
            assert response.status_code == 200, response.text
            uid = response.json()["user"]["id"]
            session = response.json()["session"]
            response = await client.post("/auth/me/profile", json={"analytics_consent": True, "timezone": "America/New_York"}, headers={"cookie": f"dash_session={session}"})
            assert response.status_code == 200, response.text
            assert (await client.post("/auth/me/profile", json={})).status_code == 401
        async with get_session_factory()() as db:
            row = (await db.execute(text("SELECT full_name, phone, signup_metadata FROM users WHERE id=:id"), {"id": uid})).first()
            assert row[0:2] == ("A Person", "+15551234567")
            assert row[2] == {"timezone": "America/New_York", "analytics_consent": True}
            # Restore other fixtures after temporarily isolating this queue.
            previous_sync = (await db.execute(text("SELECT id, crm_sync_after::text FROM users WHERE id != :id"), {"id": uid})).all()
            await db.execute(text("UPDATE users SET crm_sync_after='infinity' WHERE id != :id"), {"id": uid})
            await db.commit()
        async def fail(*args):
            raise httpx.ConnectError("provider unavailable")
        monkeypatch.setattr(customer_sync, "sync_notion_user", fail)
        await customer_sync.sync_customer_accounts({})
        async with get_session_factory()() as db:
            retry = (await db.execute(text("SELECT notion_page_id, crm_sync_after > now() FROM users WHERE id=:id"), {"id": uid})).first()
            assert retry[0] is None and retry[1]
            await db.execute(text("UPDATE users SET crm_sync_after=now() WHERE id=:id"), {"id": uid})
            await db.commit()
        async def succeed(client, user, source):
            assert "password" not in user and "password_hash" not in user
            return "01234567-89ab-4def-8123-456789abcdef"
        monkeypatch.setattr(customer_sync, "sync_notion_user", succeed)
        await customer_sync.sync_customer_accounts({})
        async with get_session_factory()() as db:
            assert await db.scalar(text("SELECT notion_page_id FROM users WHERE id=:id"), {"id": uid}) == "01234567-89ab-4def-8123-456789abcdef"
    finally:
        if uid:
            async with get_session_factory()() as db:
                for other_id, sync_after in previous_sync:
                    await db.execute(text("UPDATE users SET crm_sync_after=CAST(CAST(:after AS text) AS timestamptz) WHERE id=:id"), {"id": other_id, "after": sync_after})
                await db.execute(text("DELETE FROM audit_log WHERE user_id=:id"), {"id": uid})
                await db.execute(text("DELETE FROM users WHERE id=:id"), {"id": uid})
                await db.commit()
        await dispose_engine()


def test_a_deleted_account_keeps_no_crm_field_that_names_the_person():
    """Every field the CRM sync writes is blanked on deletion, except the pseudonymous Account ID."""
    from datetime import datetime, timezone

    from src.services.customer_sync import erased_properties, notion_properties

    written = notion_properties({
        "id": 7, "email": "a@b.co", "full_name": "Ann B", "phone": "+15550100", "auth_provider": "password",
        "created_at": datetime.now(timezone.utc), "last_seen_at": None,
        "signup_metadata": {"timezone": "UTC", "utm_source": "x", "utm_campaign": "y", "country": "US", "region": "MI", "city": "Troy"},
    })
    erased = erased_properties()
    assert set(written) - {"Account ID"} == set(erased)
    flat = str(erased)
    for personal in ("a@b.co", "Ann B", "+15550100", "Troy", "UTC"):
        assert personal not in flat
