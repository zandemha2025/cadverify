"""Capture local destination requests. Never use a configured provider."""
import json
from datetime import datetime, timezone
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException

from src.auth import phone_verify
from src.obs import tracing
from src.services import customer_sync


@pytest.mark.asyncio
async def test_restricted_processor_block_and_allowed_capture(monkeypatch):
    canary = "unapproved-file.stp"
    captured = []

    def capture(request):
        captured.append(json.loads(request.content))
        return httpx.Response(200, json={"id": str(uuid4())})

    person = {"id": 178, "email": "demo@example.test", "full_name": "Synthetic User", "auth_provider": "password",
              "created_at": datetime.now(timezone.utc), "last_seen_at": None, "phone": None,
              "notion_page_id": str(uuid4()), "signup_metadata": {"file_name": canary, "notes": canary}}
    monkeypatch.setenv("OTEL_TRACING_ENABLED", "1")
    for key in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_VERIFY_SERVICE_SID"):
        monkeypatch.setenv(key, "synthetic")
    async with httpx.AsyncClient(transport=httpx.MockTransport(capture), base_url="https://local.invalid") as client:
        monkeypatch.setenv("ENTERPRISE_RESTRICTED", "1")
        monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: pytest.fail("Unexpected HTTP request"))
        assert not tracing.tracing_enabled()
        assert not phone_verify.sms_configured()
        with pytest.raises(HTTPException):
            await phone_verify._twilio("Verifications", {"To": "+15555550123"})
        with pytest.raises(PermissionError):
            await customer_sync.sync_notion_user(client, person, str(uuid4()))
        monkeypatch.setenv("ENTERPRISE_PROCESSORS", "on")
        assert not tracing.tracing_enabled()
        monkeypatch.delenv("ENTERPRISE_RESTRICTED")
        monkeypatch.setenv("ENTERPRISE_PROCESSORS", "off")
        assert not phone_verify.sms_configured() and not tracing.tracing_enabled()
        assert not captured
        monkeypatch.delenv("ENTERPRISE_PROCESSORS")
        assert phone_verify.sms_configured() and tracing.tracing_enabled()
        await customer_sync.sync_notion_user(client, person, str(uuid4()))
        assert len(captured) == 1 and canary not in json.dumps(captured)


@pytest.mark.parametrize("setting,value", [("ENTERPRISE_RESTRICTED", "1"), ("ENTERPRISE_PROCESSORS", "off")])
def test_disabled_processor_does_not_preserve_or_restore_attribution(monkeypatch, setting, value):
    from src.auth.password import ProfileContextIn

    monkeypatch.setenv(setting, value)
    old = {"company": "Workshop", "analytics_consent": True, "country": "Canada", "utm_source": "first"}
    update = ProfileContextIn(analytics_consent=True, timezone="UTC", utm_source="second")
    assert customer_sync.profile_metadata(update) == {}
    assert customer_sync.merge_profile(old, update) == {"company": "Workshop", "analytics_consent": False}
