"""Email + password authentication router.

The only login method that works end-to-end locally with zero external infra.
Reuses the existing primitives:
  - dashboard_session.sign / require_dashboard_session  (30-day HMAC session)
  - hashing.hash_password / verify_password             (Argon2id)
  - the users table + auth/models helpers
  - disposable classification + (deploy-gated) abuse controls

Session transport: signup/login return the signed token in the JSON body. The
Next.js server (never the browser JS) reads it and sets the first-party httpOnly
`dash_session` cookie; every later request is verified by `require_dashboard_session`
/ `require_api_key` reading that cookie. We never store, log, or return the
plaintext password or the Argon2 hash.
"""
from __future__ import annotations

from src.config.public_urls import error_doc_url

import asyncio
import hmac
import html
import logging
import os
import re
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.client_ip import (
    client_ip,
    client_user_agent,
    require_auth_proxy_if_enabled,
    require_verified_proxy,
    verified_proxy_client_ip,
)
from src.auth.dashboard_session import (
    COOKIE_NAME,
    clear_session_cookie,
    require_dashboard_session,
    sign,
    unsign_payload,
)
from src.auth.disposable import classify, normalize_email
from src.auth.hashing import hash_password, password_needs_rehash, verify_password
from src.auth.rate_limit import limiter
from src.auth.models import (
    bump_session_version,
    create_password_user,
    lookup_session_user,
    get_user_session_version,
    get_login_credentials,
    get_user_public,
    set_password_hash,
    update_password_hash,
)
from src.db.engine import get_db_session
from src.db.models import AuditLog
from src.services.customer_sync import attribution_label, merge_profile, profile_metadata, profile_timezone

router = APIRouter(tags=["auth"])
logger = logging.getLogger("cadverify.auth")

# A deliberately permissive email shape check (real validation happens at send
# time for magic-link). Matches the existing project posture of plain-str emails
# (no email-validator dependency). Trims surrounding whitespace before checking.
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

_PASSWORD_MIN = 8
_PASSWORD_MAX = 128
_TRUTHY = {"1", "true", "yes", "on"}
_DEV_RELEASES = {"", "dev", "development", "local", "test", "ci"}
# Always run one Argon2 verification, including unknown/magic-only accounts, so
# response timing does not become an account/provider enumeration oracle.
_DUMMY_PASSWORD_HASH = hash_password("CadVerify invalid credential sentinel 9")


def _err(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=status,
        detail={
            "code": code,
            "message": message,
            "doc_url": error_doc_url(code),
        },
    )


class ProfileContextIn(BaseModel):
    timezone: str = Field(default="", max_length=80)
    analytics_consent: bool = False
    utm_source: str = Field(default="", max_length=100)
    utm_medium: str = Field(default="", max_length=100)
    utm_campaign: str = Field(default="", max_length=100)

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str) -> str:
        if value and not profile_timezone(value):
            raise ValueError("Choose a valid timezone.")
        return value

    @field_validator("analytics_consent", mode="before")
    @classmethod
    def explicit_consent(cls, value: object) -> bool:
        return value is True

    @field_validator("utm_source", "utm_medium", "utm_campaign", mode="before")
    @classmethod
    def clean_attribution(cls, value: object) -> str:
        return attribution_label(value)


class SignupIn(ProfileContextIn):
    email: str = Field(max_length=320)
    password: str = Field(max_length=_PASSWORD_MAX)
    name: str = Field(default="", max_length=160)
    phone: str = Field(default="", max_length=32)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        if any(ord(c) < 32 for c in value):
            raise ValueError("Invalid name.")
        return value.strip()

    @field_validator("phone")
    @classmethod
    def clean_phone(cls, value: str) -> str:
        value = value.strip()
        if value and (not re.fullmatch(r"\+?[0-9 () .-]+", value) or not 7 <= sum(c.isdigit() for c in value) <= 15):
            raise ValueError("Enter a phone number with 7–15 digits.")
        return value


class CrmLocationIn(BaseModel):
    model_config = {"extra": "forbid"}
    account_id: str = Field(pattern=r"^scalecad-user-[1-9][0-9]{0,17}$")
    country: str = Field(default="", max_length=100)
    region: str = Field(default="", max_length=100)
    city: str = Field(default="", max_length=100)

    @field_validator("country", "region", "city")
    @classmethod
    def clean_location(cls, value: str) -> str:
        clean = attribution_label(value, location=True)
        if any(ord(c) < 32 or ord(c) == 127 for c in value) or (value.strip() and not clean):
            raise ValueError("Invalid location.")
        return clean


class LoginIn(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=_PASSWORD_MAX)


class SetInitialPasswordIn(BaseModel):
    password: str = Field(max_length=_PASSWORD_MAX)
    current_password: str | None = Field(default=None, max_length=_PASSWORD_MAX)


class PilotRequestIn(BaseModel):
    """Bounded public-pilot intake. ``website`` is an invisible honeypot."""

    request_id: UUID
    email: str = Field(max_length=320)
    company: str = Field(min_length=1, max_length=160)
    what: str = Field(min_length=1, max_length=2000)
    deployment: Literal["undecided", "cloud", "vpc", "air-gapped"] = "undecided"
    turnstile_token: str | None = Field(default=None, max_length=4096)
    website: str = Field(default="", max_length=200)


def _released() -> bool:
    return os.getenv("RELEASE", "dev").strip().lower() not in _DEV_RELEASES


def _password_login_enabled() -> bool:
    override = os.getenv("PASSWORD_LOGIN_ENABLED")
    if override is not None:
        return override.strip().lower() in _TRUTHY
    if not _released():
        return True
    return os.getenv("AUTH_MODE", "google").strip().lower() in {"password", "hybrid"}


def _public_password_signup_enabled() -> bool:
    if not _password_login_enabled():
        return False
    override = os.getenv("PUBLIC_PASSWORD_SIGNUP_ENABLED")
    if override is not None:
        return override.strip().lower() in _TRUTHY
    # Released accounts must prove email ownership through magic/SSO first.
    return not _released()


def _require_password_login() -> None:
    if not _password_login_enabled():
        raise _err(404, "password_login_disabled", "Password login is not enabled.")


@router.get("/proxy-health", include_in_schema=False)
async def proxy_health(request: Request) -> dict:
    """Deployment probe proving the frontend and API share the proxy secret."""
    require_verified_proxy(request)
    return {"ok": True}


@router.post("/pilot-request")
@limiter.limit("5/hour;20/day")
async def create_pilot_request(
    body: PilotRequestIn,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    """Persist a public pilot lead before best-effort inbox notification.

    The append-only audit ledger is the durable system of record for this
    pre-account event. Resend is notification only: provider failure can delay
    the inbox alert, but it cannot lose a request that the visitor was told we
    received. ``request_id`` makes browser retries idempotent.
    """
    require_auth_proxy_if_enabled(request)
    receipt = str(body.request_id)

    # Honeypots get the same outward success shape, without consuming Turnstile,
    # database, or email resources (and without teaching a bot what tripped it).
    if body.website.strip():
        return {"status": "received", "receipt": receipt}

    ip = client_ip(request)
    turnstile_secret = os.getenv("TURNSTILE_SECRET", "").strip()
    if turnstile_secret:
        if not body.turnstile_token:
            raise _err(
                400,
                "security_check_required",
                "Complete the security check, then send the request again.",
            )
        from src.auth.turnstile import verify_turnstile

        await verify_turnstile(body.turnstile_token, ip)
    elif _released():
        raise _err(
            503,
            "pilot_intake_unavailable",
            "Online pilot intake is temporarily unavailable. Please try again later.",
        )

    email = _clean_email(body.email)
    email_norm = normalize_email(email)
    company = body.company.strip()
    what = body.what.strip()
    if not company or not what:
        raise _err(400, "pilot_request_incomplete", "Complete every required field.")

    # A retry confirms only the details that were actually saved. Never return
    # the contents of a prior request to the holder of a receipt number.
    details = {
        "company": company,
        "what": what,
        "deployment": body.deployment,
        "source": "company_form",
    }

    async def already_received() -> bool:
        existing = await session.scalar(
            select(AuditLog)
            .where(
                AuditLog.action == "pilot.requested",
                AuditLog.resource_id == receipt,
            )
            .limit(1)
        )
        if existing is None:
            return False
        if existing.user_email != email_norm or existing.detail_json != details:
            raise _err(
                409,
                "pilot_request_changed",
                "This receipt can’t confirm those details. Start a new request.",
            )
        return True

    if await already_received():
        return {"status": "received", "receipt": receipt}

    user_agent = (request.headers.get("user-agent") or "")[:500] or None
    session.add(
        AuditLog(
            user_id=None,
            org_id=None,
            user_email=email_norm,
            action="pilot.requested",
            resource_type="pilot_request",
            resource_id=receipt,
            detail_json=details,
            ip_address=ip,
            user_agent=user_agent,
            result_summary="received",
        )
    )
    # Durable first. The provider call below is intentionally outside this
    # transaction so an email outage cannot roll the lead back.
    try:
        await session.commit()
    except IntegrityError:
        # The pre-check is only a fast path. Two retries can still observe no
        # row simultaneously, so the database owns the idempotency invariant via
        # uq_audit_log_pilot_request_receipt. The losing transaction returns the
        # same durable receipt and must not send a second notification.
        await session.rollback()
        if await already_received():
            return {"status": "received", "receipt": receipt}
        raise

    delivery = "recorded"
    resend_key = os.getenv("RESEND_API_KEY", "").strip()
    resend_from = os.getenv("RESEND_FROM", "").strip()
    inbox = os.getenv("PILOT_INBOX", "").strip()
    if resend_key and resend_from and inbox:
        try:
            import resend

            resend.api_key = resend_key
            safe_company = re.sub(r"[\r\n]+", " ", company)
            safe_what_html = html.escape(what).replace("\n", "<br>")
            payload: resend.Emails.SendParams = {
                "from": resend_from,
                "to": inbox,
                "reply_to": email,
                "subject": f"ScaleCAD pilot request — {safe_company}",
                "text": (
                    f"Pilot request {receipt}\n\nWork email: {email}\n"
                    f"Company: {company}\nDeployment: {body.deployment}\n\n"
                    f"What they make:\n{what}"
                ),
                "html": (
                    f"<h1>New ScaleCAD pilot request</h1>"
                    f"<p><strong>Receipt:</strong> {html.escape(receipt)}</p>"
                    f"<p><strong>Work email:</strong> {html.escape(email)}<br>"
                    f"<strong>Company:</strong> {html.escape(company)}<br>"
                    f"<strong>Deployment:</strong> {html.escape(body.deployment)}</p>"
                    f"<p><strong>What they make:</strong><br>{safe_what_html}</p>"
                ),
            }
            sent = await asyncio.to_thread(resend.Emails.send, payload)
            delivery = "notified"
            session.add(
                AuditLog(
                    user_id=None,
                    org_id=None,
                    # The receipt links to the original contact. A delayed
                    # provider response must not restore erased personal data.
                    user_email="pilot notification",
                    action="pilot.notification_sent",
                    resource_type="pilot_request",
                    resource_id=receipt,
                    detail_json={
                        "provider": "resend",
                        "delivery_id": sent.get("id") if isinstance(sent, dict) else getattr(sent, "id", None),
                    },
                    result_summary="notified",
                )
            )
            await session.commit()
        except Exception:
            # The durable request already committed. Alert operators without
            # logging the lead's email, company, or free text.
            logger.warning(
                "Pilot notification provider failed receipt=%s", receipt,
                exc_info=True,
            )
            await session.rollback()

    return {"status": "received", "receipt": receipt, "notification": delivery}


def _clean_email(raw: str) -> str:
    """Trim + lowercase the domain; raise 400 invalid_email on a bad shape."""
    email = (raw or "").strip()
    if not _EMAIL_RE.match(email):
        raise _err(400, "invalid_email", "Enter a valid email address.")
    return email


def _validate_password(password: str) -> None:
    """Server-side password policy. Raises 400 weak_password on failure.

    Policy: 8-128 chars, at least one letter AND at least one digit.
    """
    if not isinstance(password, str):
        raise _err(400, "weak_password", "Password is required.")
    if len(password) < _PASSWORD_MIN:
        raise _err(
            400,
            "weak_password",
            f"Password must be at least {_PASSWORD_MIN} characters.",
        )
    if len(password) > _PASSWORD_MAX:
        raise _err(
            400,
            "weak_password",
            f"Password must be at most {_PASSWORD_MAX} characters.",
        )
    if not any(c.isalpha() for c in password):
        raise _err(400, "weak_password", "Password must contain at least one letter.")
    if not any(c.isdigit() for c in password):
        raise _err(400, "weak_password", "Password must contain at least one digit.")


async def _run_abuse_controls(request: Request, email_norm: str) -> str:
    """Disposable hard-reject (always on) + Redis limits (only if REDIS_URL).

    Returns the disposable verdict ('ok' | 'soft_flag' | 'hard_reject' handled
    inline as a 400). Locally (no REDIS_URL) only the in-process disposable list
    runs — no captcha, no rate limiter — so signup works with zero infra.
    """
    # Per-IP throttle: only when Redis is configured (deploy-gated). The local
    # E2E launcher intentionally creates many throwaway accounts from 127.0.0.1;
    # allow that only outside production so repeated proof runs stay deterministic.
    from src.auth.signup_limits import ip_signup_limit_enabled, per_ip_signup_limit, release_slots

    counted = await per_ip_signup_limit(request) if ip_signup_limit_enabled() else None

    # Disposable classification. Soft-flag set lives in Redis; use an empty set
    # locally so the pure in-process hard-reject list still applies.
    soft_set: set[str] = set()
    verdict = classify(email_norm, soft_set)
    if verdict == "hard_reject":
        # A refused sign-up doesn't count toward the network's limit.
        await release_slots([counted])
        raise _err(
            400,
            "email_domain_blocked",
            "Disposable email addresses are not allowed. Use a permanent address.",
        )
    return verdict


@router.post("/signup")
async def signup(body: SignupIn, request: Request) -> dict:
    if not _public_password_signup_enabled():
        raise _err(
            404,
            "password_signup_disabled",
            "Create your account with a verified email link.",
        )
    proxy_ip = require_auth_proxy_if_enabled(request) or verified_proxy_client_ip(request)
    email = _clean_email(body.email)
    _validate_password(body.password)

    email_norm = normalize_email(email)
    verdict = await _run_abuse_controls(request, email_norm)

    password_hash = await asyncio.to_thread(hash_password, body.password)
    uid = await create_password_user(
        email=email,
        email_lower=email_norm,
        password_hash=password_hash,
        disposable_flag=(verdict == "soft_flag"),
        full_name=body.name or None,
        # Older dashboard forms collected this number only for SMS verification.
        phone=None if proxy_ip else body.phone or None,
        signup_metadata=profile_metadata(body),
    )
    if uid is None:
        from src.auth.signup_limits import ip_signup_key, ip_signup_limit_enabled, release_slots

        if ip_signup_limit_enabled():
            await release_slots([ip_signup_key(request)])  # refused: it doesn't count
        raise _err(
            409,
            "email_taken",
            "An account with this email already exists. Log in instead.",
        )

    return {
        "user": {"id": uid, "email": email, "role": "analyst"},
        "session": sign(uid),
    }


@router.post("/login")
# Per-IP brute-force throttle. Failed AND successful attempts both count, so a
# password-guessing bot from one source is capped hard while a human fumbling a
# password still has ample headroom. Enterprise tenants authenticate via
# SAML/OIDC (their own IdP throttles), so shared-NAT contention on this route is
# not the enterprise path. Keyed by IP for unauthenticated callers (see
# rate_limit._api_key_id). Requires REDIS_URL in production to be effective
# across replicas (fail-loud enforced by _resolve_storage_uri).
@limiter.limit("10/minute;100/hour")
async def login(body: LoginIn, request: Request, response: Response) -> dict:
    # `response` is unused by the handler but required so slowapi can inject the
    # X-RateLimit-* headers on the success path (headers_enabled=True).
    _require_password_login()
    require_auth_proxy_if_enabled(request)
    email = _clean_email(body.email)
    email_norm = normalize_email(email)

    creds = await get_login_credentials(email_norm)
    # Identical generic failure for: no such user, no password set (OAuth/SAML
    # account), or wrong password. No user enumeration, no provider leak.
    candidate_hash = (
        creds[1]
        if creds is not None and creds[1] is not None
        else _DUMMY_PASSWORD_HASH
    )
    password_valid = await asyncio.to_thread(
        verify_password, candidate_hash, body.password
    )
    if creds is None or creds[1] is None or not password_valid:
        raise _err(401, "invalid_credentials", "Invalid email or password.")

    assert creds is not None and creds[1] is not None
    user_id, password_hash, role = creds

    # §39: refuse a deactivated account — but only AFTER the password check
    # above passed, so an outsider guessing emails still gets the generic
    # invalid_credentials (no account-existence enumeration); only the real
    # offboarded user (correct password) sees account_deactivated.
    from src.auth.models import user_is_active

    if not await user_is_active(user_id):
        raise _err(403, "account_deactivated", "This account has been deactivated.")

    # Opportunistic re-hash if Argon2 parameters were upgraded.
    if password_hash is not None and password_needs_rehash(password_hash):
        try:
            upgraded_hash = await asyncio.to_thread(hash_password, body.password)
            await update_password_hash(user_id, upgraded_hash)
        except Exception:
            pass

    # Two-step sign-in: an account with it on (or in an organization that
    # requires it) gets a short-lived challenge, never a session, until the
    # code is checked (src/auth/two_step_routes.py writes auth.login then).
    from src.auth.two_step import make_challenge, sign_in_requirement_for

    two_step = await sign_in_requirement_for(user_id)
    if two_step is not None:
        response.headers["Cache-Control"] = "no-store"
        return {
            "user": {"id": user_id, "email": email, "role": role},
            "two_step": two_step,
            "challenge": make_challenge(
                user_id, await get_user_session_version(user_id), two_step, "password"
            ),
        }

    from src.services.audit_service import log_action

    # Where the sign-in came from, as two-step completions record it: the
    # verified proxy IP (else the direct peer) and the browser. Never the
    # password or the session.
    await log_action(
        user_id=user_id,
        user_email=email,
        action="auth.login",
        resource_type="user",
        resource_id=str(user_id),
        detail={"auth_provider": "password"},
        ip_address=client_ip(request),
        user_agent=client_user_agent(request),
    )
    return {
        "user": {"id": user_id, "email": email, "role": role},
        "session": sign(
            user_id,
            session_version=await get_user_session_version(user_id),
        ),
    }


@router.post("/password/initialize")
@limiter.limit("10/minute;100/hour")
async def initialize_password(
    body: SetInitialPasswordIn,
    request: Request,
    response: Response,
    user_id: int = Depends(require_dashboard_session),
) -> dict:
    """Set an initial password, or change one after verifying the current one."""
    _require_password_login()
    require_auth_proxy_if_enabled(request)
    _validate_password(body.password)
    expected_hash = None
    if body.current_password is not None:
        account = await get_user_public(user_id)
        creds = await get_login_credentials(normalize_email(account[0])) if account else None
        candidate = creds[1] if creds and creds[1] else _DUMMY_PASSWORD_HASH
        valid = await asyncio.to_thread(verify_password, candidate, body.current_password)
        if not creds or creds[0] != user_id or not creds[1] or not valid:
            raise _err(401, "invalid_current_password", "The current password is incorrect.")
        expected_hash = creds[1]
    password_hash = await asyncio.to_thread(hash_password, body.password)
    version = await set_password_hash(user_id, password_hash, expected_hash=expected_hash)
    if version is None:
        raise _err(
            409,
            "password_changed" if expected_hash else "password_already_set",
            "The password changed during this request. Sign in again and retry."
            if expected_hash else "A password is already configured. Enter your current password to change it.",
        )
    # The compare-and-set above rotates every pre-existing session in the same
    # transaction as the credential write. The Next route replaces the caller's
    # first-party session with this new version.
    return {"ok": True, "session": sign(user_id, session_version=version)}


@router.post("/logout")
async def logout(request: Request, response: Response):
    """Sign out: the session ends on the server, not only in this browser.

    Dashboard sessions are stateless HMAC tokens that carry the account's
    ``session_version``, so a copied cookie would outlive a cookie-only logout.
    A live session cookie bumps the version (ending every session of the
    account, as /logout-all does) and the cookie is cleared. A missing, forged
    or already-ended cookie only clears the cookie. If the account can't be
    read the cookie is still cleared and the answer is a 503, never a claimed
    sign-out.
    """
    cookie = request.cookies.get(COOKIE_NAME)
    payload = unsign_payload(cookie) if cookie else None
    revoked = False
    if payload is not None:
        try:
            row = await lookup_session_user(payload.user_id)
            if row is not None and row.session_version == payload.session_version:
                revoked = await bump_session_version(payload.user_id) is not None
        except Exception:
            logger.warning("logout: session could not be ended for user_id=%s", payload.user_id, exc_info=True)
            failed = JSONResponse(
                status_code=503,
                content={"detail": {
                    "code": "logout_unavailable",
                    "message": "This browser is signed out, but the session couldn't be ended on the server. Try again.",
                }},
            )
            clear_session_cookie(failed)
            return failed
    clear_session_cookie(response)
    return {"ok": True, "session_ended": revoked}


@router.post("/logout-all")
async def logout_all(
    response: Response,
    user_id: int = Depends(require_dashboard_session),
) -> dict:
    """Revoke every dashboard session for the current user."""
    version = await bump_session_version(user_id)
    clear_session_cookie(response)
    return {"ok": True, "session_version": version}


@router.get("/me/usage")
async def me_usage(user_id: int = Depends(require_dashboard_session)) -> dict:
    """The caller's own trial-quota read for the /history quota card.

    Same durable count and cap source as enforcement
    (src.auth.validation_caps), so the card can never disagree with the gate.
    """
    from src.auth.validation_caps import user_trial_usage

    try:
        return await user_trial_usage(user_id)
    except Exception:
        logger.warning("me/usage: usage read failed for user_id=%s", user_id, exc_info=True)
        raise _err(503, "usage_unavailable", "Usage data is temporarily unavailable.")


@router.get("/me")
async def me(user_id: int = Depends(require_dashboard_session)) -> dict:
    from src.services.tenant_processors import destination_allowed

    row = await get_user_public(user_id)
    if row is None:
        # Valid signature but the user no longer exists.
        raise _err(401, "dashboard_auth_required", "Dashboard session required.")
    email, role, auth_provider, has_password, unrestricted = row
    return {
        "id": user_id,
        "email": email,
        "role": role,
        "auth_provider": auth_provider,
        "has_password": has_password,
        "nonessential_processors": unrestricted and destination_allowed("analytics"),
    }


@router.post("/me/profile")
async def profile_context(
    body: ProfileContextIn,
    user_id: int = Depends(require_dashboard_session),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    import json
    from sqlalchemy import text

    from src.services.tenant_processors import UNRESTRICTED_ACCOUNT

    # Serialize against both GeoIP enrichment and the CRM worker. A change in
    # consent must be queued immediately, even after a recent profile update.
    row = (await session.execute(text(
        "SELECT signup_metadata, " + UNRESTRICTED_ACCOUNT + " FROM users WHERE id = :uid AND is_active FOR UPDATE"
    ), {"uid": user_id})).first()
    if row is None:
        raise _err(401, "dashboard_auth_required", "Dashboard session required.")
    previous, unrestricted = row
    metadata = merge_profile(previous, body if unrestricted else ProfileContextIn())
    await session.execute(text(
        "UPDATE users SET signup_metadata = CAST(:metadata AS jsonb), "
        "last_seen_at = now(), crm_sync_after = LEAST(crm_sync_after, now()) "
        "WHERE id = :uid AND is_active AND (last_seen_at IS NULL OR last_seen_at < now() - interval '1 hour' "
        "OR signup_metadata IS DISTINCT FROM CAST(:metadata AS jsonb))"
    ), {"uid": user_id, "metadata": json.dumps(metadata)})
    await session.commit()
    return {"ok": True}


@router.post("/crm/location", include_in_schema=False)
@limiter.limit("600/minute")
async def crm_location(
    body: CrmLocationIn,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    import json
    from sqlalchemy import text

    from src.services.tenant_processors import UNRESTRICTED_ACCOUNT, destination_allowed

    token = os.getenv("POSTHOG_CRM_WEBHOOK_TOKEN", "").strip()
    if not destination_allowed("crm") or len(token) < 32:
        raise _err(503, "crm_location_unavailable", "CRM location sync is unavailable.")
    if not hmac.compare_digest(request.headers.get("authorization", "").encode(), f"Bearer {token}".encode()):
        raise _err(401, "unauthorized", "Unauthorized.")
    metadata = {key: getattr(body, key) for key in ("country", "region", "city") if getattr(body, key)}
    if metadata:
        # GeoIP is approximate CRM context, never an authentication or access signal.
        await session.execute(text(
            "UPDATE users SET signup_metadata = signup_metadata || CAST(:metadata AS jsonb), "
            "crm_sync_after = LEAST(crm_sync_after, now()) "
            "WHERE id = :uid AND is_active AND signup_metadata->'analytics_consent' = 'true'::jsonb "
            "AND NOT (signup_metadata @> CAST(:metadata AS jsonb)) AND " + UNRESTRICTED_ACCOUNT
        ), {"uid": int(body.account_id.removeprefix("scalecad-user-")), "metadata": json.dumps(metadata)})
        await session.commit()
    return {"ok": True}


# Two-step sign-in (challenge, account and organization-rule routes) rides this
# router, which every deployment mounts at /auth.
from src.auth.two_step_routes import router as _two_step_router  # noqa: E402

router.include_router(_two_step_router)
