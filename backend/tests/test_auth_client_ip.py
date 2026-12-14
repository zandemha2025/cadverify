from __future__ import annotations

import base64
import hashlib
import hmac
import time
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from starlette.requests import Request


def _request(
    *,
    headers: dict[str, str] | None = None,
    method: str = "POST",
    path: str = "/auth/login",
) -> Request:
    scope = {
        "type": "http",
        "http_version": "1.1",
        "scheme": "https",
        "method": method,
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "headers": [
            (key.lower().encode(), value.encode())
            for key, value in (headers or {}).items()
        ],
        "client": ("203.0.113.90", 12345),
        "server": ("api.example.test", 443),
    }
    return Request(scope)


def _signed_headers(
    secret: bytes, ip: str, timestamp: str, path: str = "/auth/login"
) -> dict[str, str]:
    payload = f"{timestamp}\nPOST\n{path}\n{ip}".encode()
    signature = base64.urlsafe_b64encode(
        hmac.new(secret, payload, hashlib.sha256).digest()
    ).rstrip(b"=").decode()
    return {
        "x-cadverify-client-ip": ip,
        "x-cadverify-proxy-timestamp": timestamp,
        "x-cadverify-proxy-signature": signature,
    }


def test_valid_proxy_signature_restores_real_client_ip(monkeypatch):
    from src.auth.client_ip import client_ip, verified_proxy_client_ip

    secret = b"p" * 32
    monkeypatch.setenv("AUTH_PROXY_SECRET", base64.b64encode(secret).decode())
    headers = _signed_headers(secret, "198.51.100.44", str(int(time.time())))
    request = _request(headers=headers)

    assert verified_proxy_client_ip(request) == "198.51.100.44"
    assert client_ip(request) == "198.51.100.44"


@pytest.mark.asyncio
@pytest.mark.parametrize("proxied", [True, False])
@pytest.mark.parametrize("required", [True, False])
async def test_signup_keeps_dashboard_sms_out_of_customer_contacts(monkeypatch, proxied, required):
    from src.auth import password
    from src.services.customer_sync import notion_properties

    secret = b"s" * 32
    monkeypatch.setenv("AUTH_PROXY_SECRET", base64.b64encode(secret).decode())
    monkeypatch.setenv("PRODUCTION_AUTH_PROXY_REQUIRED", "1" if required else "0")
    monkeypatch.setenv("PUBLIC_PASSWORD_SIGNUP_ENABLED", "1")
    path = "/auth/signup"
    headers = _signed_headers(secret, "198.51.100.44", str(int(time.time())), path) if proxied else {}
    create = AsyncMock(return_value=42)
    monkeypatch.setattr(password, "create_password_user", create)
    monkeypatch.setattr(password, "_run_abuse_controls", AsyncMock(return_value="ok"))
    monkeypatch.setattr(password, "hash_password", lambda _: "test-hash")
    monkeypatch.setattr(password, "sign", lambda _: "test-session")
    phone = "+12025550101"
    body = password.SignupIn(email="person@example.test", password="Password1", phone=phone)
    request = _request(path=path, headers=headers)
    if required and not proxied:
        with pytest.raises(HTTPException) as exc:
            await password.signup(body, request)
        assert exc.value.status_code == 503
        create.assert_not_awaited()
        return

    result = await password.signup(body, request)
    expected = None if proxied else phone
    saved = create.await_args.kwargs
    assert saved["phone"] == expected
    properties = notion_properties({
        **saved, "id": result["user"]["id"], "auth_provider": "password", "created_at": None, "last_seen_at": None,
    })
    assert properties["Phone"]["phone_number"] == expected
    if proxied:
        assert phone not in str(properties)


def test_spoofed_or_expired_proxy_header_falls_back_to_socket_peer(monkeypatch):
    from src.auth.client_ip import client_ip

    secret = b"p" * 32
    monkeypatch.setenv("AUTH_PROXY_SECRET", base64.b64encode(secret).decode())
    expired = _signed_headers(secret, "198.51.100.44", str(int(time.time()) - 300))
    assert client_ip(_request(headers=expired)) == "203.0.113.90"

    tampered = _signed_headers(secret, "198.51.100.44", str(int(time.time())))
    tampered["x-cadverify-client-ip"] = "198.51.100.45"
    assert client_ip(_request(headers=tampered)) == "203.0.113.90"


def test_proxy_handshake_requires_a_verified_signature(monkeypatch):
    from src.auth.client_ip import require_verified_proxy

    monkeypatch.delenv("AUTH_PROXY_SECRET", raising=False)
    with pytest.raises(HTTPException) as exc:
        require_verified_proxy(_request())
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == "auth_proxy_unavailable"


def test_auth_proxy_enforcement_is_deploy_gated(monkeypatch):
    from src.auth.client_ip import require_auth_proxy_if_enabled

    monkeypatch.delenv("PRODUCTION_AUTH_PROXY_REQUIRED", raising=False)
    assert require_auth_proxy_if_enabled(_request()) is None

    monkeypatch.setenv("PRODUCTION_AUTH_PROXY_REQUIRED", "1")
    monkeypatch.delenv("AUTH_PROXY_SECRET", raising=False)
    with pytest.raises(HTTPException) as exc:
        require_auth_proxy_if_enabled(_request())
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == "auth_proxy_unavailable"
