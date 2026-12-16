"""Private tenant administration. Nothing here changes public deployment claims."""
from __future__ import annotations

from datetime import date
from hashlib import sha256
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Form, HTTPException, Query, Request, Response
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.dashboard_session import COOKIE_NAME, unsign_payload
from src.auth.rate_limit import limiter
from src.auth.rbac import OrgAuthContext, OrgRole, require_org_role, require_org_writer
from src.db.engine import get_db_session
from src.services import tenant_audit as audit
from src.services import tenant_controls as controls
from src.services import tenant_vault as vault

_ADMIN = require_org_role(OrgRole.admin)


def _private(response: Response, organization: str | None = None, ctx: OrgAuthContext = Depends(_ADMIN)) -> None:
    if organization is not None and organization != ctx.org_id:
        raise HTTPException(409, "The active organization changed. Reload before continuing.")
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(tags=["tenant-controls"], dependencies=[Depends(_private)])
_WRITE = [Depends(require_org_writer)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]
Key = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
Digest = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]
Positive = Annotated[int, Field(strict=True, ge=1)]
Days = Annotated[int, Field(strict=True, ge=1, le=365)]


class _Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Command(_Input):
    command_id: Key
    expected_version: Annotated[int, Field(strict=True, ge=0)]


class Encryption(_Input):
    expected_version: Positive
    target: Digest


class Evidence(_Input):
    kind: Key
    processor: Name
    classification: Name
    region: Name
    key_owner: Name
    access: Name
    disposal: Name
    contract_ref: Name
    evidence_date: date
    valid_until: date | None = None
    decision: Literal["allowed", "forbidden", "unknown"]


class Versions(_Input):
    web: Name
    api: Name
    worker: Name
    schema_revision: Name = Field(alias="schema")


class ReviewPolicy(_Input):
    admin_seats: list[Literal["engineering", "quality", "purchasing"]] = Field(default_factory=list, max_length=3)
    max_delegation_days: Days = 365
    max_approval_days: Days | None = None
    separate_grantor: StrictBool = False
    separate_releaser: StrictBool = False


class Profile(_Input):
    legal_owner_id: Positive
    named_only_programs: list[Name] | None = Field(default=None, max_length=100)
    mode: Literal["standard", "restricted"] = "standard"
    region: Name | None = None
    incident_hold: StrictBool = False
    identity: Literal["local", "oidc_mfa"] = "local"
    recovery_admin_id: Positive | None = None
    max_key_days: Days | None = None
    versions: Versions | None = None
    inventory: list[Evidence] = Field(default_factory=list, max_length=64)
    review: ReviewPolicy = Field(default_factory=ReviewPolicy)


class PutProfile(Command):
    profile: Profile


class RetentionRule(_Input):
    data_class: Key
    days: Annotated[int, Field(strict=True, ge=1, le=36500)]
    origin: Literal["creation"] = "creation"
    method: Literal["delete", "provider_disposal"] = "delete"


class Retention(Command):
    rules: list[RetentionRule] = Field(min_length=1, max_length=32)


class Release(Command):
    reason: Name


class Hold(Release):
    resource: Digest | None = None


class Export(Command):
    acknowledge: Digest | None = None
    format: Literal["json", "csv"] = "json"


@router.get("")
@limiter.limit("120/hour")
async def overview(
    request: Request, response: Response,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.describe(session, await controls.admin(session, ctx))


@router.get("/administration")
@limiter.limit("120/hour")
async def administration(
    request: Request, response: Response,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    login = unsign_payload(request.cookies.get(COOKIE_NAME, ""))
    return await controls.administration(session, ctx, bool(
        login and login.user_id == ctx.user_id and login.proof == "oidc_mfa"))


@router.get("/access")
@limiter.limit("120/hour")
async def staff_access(
    request: Request, response: Response, offset: int = Query(0, ge=0),
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.staff_grants(session, ctx, offset)


@router.get("/objects")
@limiter.limit("120/hour")
async def list_objects(
    request: Request, response: Response, offset: int = Query(0, ge=0),
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await vault.receipts(session, await controls.admin(session, ctx), offset, ctx.user_id)


@router.put("/profile", dependencies=_WRITE)
@limiter.limit("60/hour")
async def profile(
    request: Request, response: Response, body: PutProfile,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    login = unsign_payload(request.cookies.get(COOKIE_NAME, ""))
    return await controls.change(session, ctx, "profile", body.model_dump(mode="json", by_alias=True),
                                 mfa_session=bool(login and login.user_id == ctx.user_id and login.proof == "oidc_mfa"))


@router.put("/retention", dependencies=_WRITE)
@limiter.limit("60/hour")
async def retention(
    request: Request, response: Response, body: Retention,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.change(session, ctx, "retention", body.model_dump(mode="json"))


@router.post("/holds", dependencies=_WRITE)
@limiter.limit("60/hour")
async def hold(
    request: Request, response: Response, body: Hold,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.change(session, ctx, "hold", body.model_dump(mode="json"))


@router.post("/holds/{hold_id}/release", dependencies=_WRITE)
@limiter.limit("60/hour")
async def release_hold(
    request: Request, response: Response, hold_id: str, body: Release,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await controls.change(session, ctx, "release_hold", body.model_dump(mode="json"), hold_id=hold_id)


@router.get("/audit")
@limiter.limit("120/hour")
async def audit_events(
    request: Request, response: Response, limit: int = Query(100, ge=1, le=500),
    event_id: str | None = Query(None, pattern=r"^[0-7][0-9A-HJKMNP-TV-Z]{25}$"),
    offset: int = Query(0, ge=0),
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    organization = await controls.admin(session, ctx, lock=True)
    return await audit.monitor(session, organization, limit, event_id, offset)


@router.post("/audit/export", dependencies=_WRITE)
@limiter.limit("120/hour")
async def export_audit(
    request: Request, response: Response, body: Export,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    batch = await audit.export(session, await controls.admin(session, ctx, lock=True), ctx.user_id, body.command_id,
                               body.expected_version, acknowledge=body.acknowledge)
    if body.format == "csv":
        content = audit.csv_bytes(batch["events"])
        return Response(content=content, media_type="text/csv",
                        headers={"Cache-Control": "private, no-store", "X-Audit-Digest": batch["digest"],
                                 "X-Audit-File-SHA256": sha256(content).hexdigest()})
    return batch


@router.post("/objects", dependencies=_WRITE, status_code=201)
@limiter.limit("60/hour")
async def protected_upload(
    request: Request, response: Response, command_id: Key, expected_version: int = Query(ge=1),
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await vault.upload(session, ctx, command_id, expected_version, request)


@router.get("/objects/{object_id}")
@limiter.limit("120/hour")
async def protected_download(
    request: Request, response: Response, object_id: Key,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    payload, digest = await vault.download(session, await controls.admin(session, ctx), ctx.user_id, object_id)
    return Response(content=payload, media_type="application/octet-stream",
                    headers={"Cache-Control": "private, no-store", "X-Content-SHA256": digest})


@router.put("/objects/{object_id}/encryption", dependencies=_WRITE)
@limiter.limit("60/hour")
async def renew_encryption(
    request: Request, response: Response, object_id: Key, body: Encryption,
    ctx: Annotated[OrgAuthContext, Depends(_ADMIN)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
):
    return await vault.reencrypt(session, ctx, request.cookies.get(COOKIE_NAME, ""), object_id,
                                 body.expected_version, body.target)


@router.get("/objects/{object_id}/disposal")
@limiter.limit("120/hour")
async def preview_disposal(
    request: Request, response: Response, object_id: Key,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await vault.disposal(session, await controls.admin(session, ctx), ctx.user_id, object_id)


@router.post("/objects/{object_id}/dispose", dependencies=_WRITE)
@limiter.limit("60/hour")
async def dispose(
    request: Request, response: Response, object_id: Key, body: Command,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    return await vault.disposal(session, await controls.admin(session, ctx), ctx.user_id,
                                object_id, version=body.expected_version)


async def _recovery_ticket(session: AsyncSession, request: Request, ctx: OrgAuthContext, organization: str):
    """Bind a single restore to one recent authenticator proof and one unchanged policy."""
    import hmac
    import time

    from src.auth import two_step
    from src.services.usage_access import lock_key

    org = await controls.admin(session, ctx)
    login = unsign_payload(request.cookies.get(COOKIE_NAME, ""))
    if (not login or login.proof != "local_mfa" or login.user_id != ctx.user_id or organization != org
            or not 0 <= time.time() - login.issued_at <= 900):
        raise HTTPException(403, "Sign in with a fresh local authenticator code for recovery")
    writing = request.method == "POST"
    if writing:
        # Match the policy writer's order before locking the administrator and MFA record.
        await lock_key(session, "controls", org)
        await controls.confirm_admin_session(session, ctx, request.cookies.get(COOKIE_NAME, ""))
    policy = await controls.policy_for(session, org)
    if (not policy or policy.profile.get("identity") != "oidc_mfa"
            or policy.profile.get("recovery_admin_id") != ctx.user_id):
        raise HTTPException(403, "Designated recovery administrator required")
    challenge = await two_step.load(session, ctx.user_id, for_update=writing)
    if (not challenge or not challenge.enabled
            or await two_step.signs_in_with_single_sign_on(session, ctx.user_id)):
        raise HTTPException(403, "Local multi-factor sign-in required")
    binding = f"recover:v1:{org}:{policy.version}:{ctx.user_id}:{login.session_version}:{login.issued_at}"
    return policy, hmac.digest(policy.audit_salt, binding.encode(), "sha256").hex()


def _recovery_page(response: Response, title: str, body: str) -> str:
    import secrets

    nonce = secrets.token_urlsafe(24)
    response.headers["Content-Security-Policy"] = (
        f"default-src 'none'; style-src 'nonce-{nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>{title} · ScaleCAD</title><style nonce="{nonce}">
    body {{margin:0;background:#f6f7f5;color:#18251e;font:1rem/1.5 system-ui}}
    main {{max-width:32rem;margin:8vh auto;padding:clamp(1rem,5vw,2rem);background:white;
      border:1px solid #d7ded9;border-radius:.75rem;overflow-wrap:anywhere}}
    h1 {{font-size:1.55rem;line-height:1.2}} b {{letter-spacing:.02em}}
    label {{display:flex;align-items:start;gap:.6rem;margin-block:1.5rem}}
    input {{flex:none;width:1.1rem;height:1.1rem;accent-color:#156649}}
    button {{padding:.75rem 1rem;font:inherit;background:#125a43;color:white;
      border:none;border-radius:.4rem;cursor:pointer}}</style></head>
    <body><main><b>ScaleCAD</b><h1>{title}</h1>{body}</main></body></html>"""


@router.get("/recovery", response_class=HTMLResponse)
@limiter.limit("20/hour")
async def recovery_form(
    request: Request, response: Response, organization: str,
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    from html import escape

    policy, ticket = await _recovery_ticket(session, request, ctx, organization)
    return _recovery_page(response, "Restore standard sign-in", f"""
    <p>Organization <code>{escape(organization)}</code> · policy {policy.version}</p>
    <p>This removes the organization's single sign-on requirement. Other settings stay unchanged.</p>
    <form method="post"><input type="hidden" name="ticket" value="{ticket}">
    <label><input type="checkbox" name="confirm" value="restore" required>
    I have approval to restore standard sign-in for this organization.</label>
    <p><button type="submit">Restore standard sign-in</button></p></form>""")


@router.post("/recovery", response_class=HTMLResponse, dependencies=_WRITE)
@limiter.limit("10/hour")
async def recover_identity(
    request: Request, response: Response, organization: str,
    ticket: str = Form(..., pattern=r"^[a-f0-9]{64}$"), confirm: str = Form(..., max_length=16),
    ctx: OrgAuthContext = Depends(_ADMIN),
    session: AsyncSession = Depends(get_db_session),
):
    import hmac

    policy, expected = await _recovery_ticket(session, request, ctx, organization)
    if confirm != "restore" or not hmac.compare_digest(ticket, expected):
        raise HTTPException(403, "Reopen the recovery form and confirm the organization")
    await controls.change(session, ctx, "recover_identity", {
        "expected_version": policy.version, "command_id": "recover-" + ticket[:32]}, mfa_session=True)
    await controls.control_event(session, policy, ctx.user_id, "identity.recovered", organization)
    return _recovery_page(response, "Standard sign-in restored",
                          "<p>The organization can use standard sign-in again. Other settings stayed the same.</p>")
