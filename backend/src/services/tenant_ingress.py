"""Apply the issuing tenant's boundary before any API body parser runs."""
from __future__ import annotations

import os
import re
from typing import Literal

from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from src.auth.dashboard_session import COOKIE_NAME, unsign_payload
from src.auth.org_binding import bind_gate_org, release_gate_org
from src.auth.require_api_key import require_api_key
from src.auth.workspace_binding import changed
from src.db.engine import get_session_factory
from src.services.tenant_controls import control_event, external_blocked, policy_for
from src.services.tenant_processors import restricted as dedicated


def upload_mode(restricted: bool, incident: bool) -> Literal["standard", "controlled", "paused"]:
    if incident:
        return "paused"
    return "controlled" if restricted or dedicated() else "standard"


async def workspace_upload_mode(request: Request, session: AsyncSession, active: str | None) -> str:
    """Describe the policy used by ingress for this workspace, without granting access."""
    boundary = getattr(request.state, "tenant_boundary", None)
    if boundary is not None:
        org, restricted, incident = boundary
        if org != active:
            raise changed()
        return upload_mode(restricted, incident)
    policy = await policy_for(session, active) if active else None
    profile = policy.profile if policy else {}
    return upload_mode(profile.get("mode") == "restricted", bool(profile.get("incident_hold")))


async def check_ingress(session: AsyncSession, org_id: str) -> None:
    if await external_blocked(session, org_id):
        raise HTTPException(409, "Use the tenant's approved controlled upload route")


# Admin recovery and containment only. Withdrawal is checked by review() under
# the same policy lock as the decision. All handlers still enforce their roles.
_RECOVERY = re.compile(
    r"GET (?:orgs|tenant-controls(?:/(?:administration|access|audit|recovery|objects(?:/[^/]+/disposal)?))?"
    r"|supplier-evidence/invitations(?:/[^/]+/transfers)?)"
    r"|POST (?:orgs/switch|tenant-controls/(?:recovery|holds|audit/export)"
    r"|usages/[^/]+/(?:grants/[^/]+/revoke|decisions/[^/]+/reviews))"
    r"|PUT tenant-controls/profile"
    r"|DELETE supplier-evidence/(?:invitations|contacts)/[^/]+"
)
# No import, raw file, preview, unspecialized search, calculation, connector,
# share, or download from the legacy store. Only the vault accepts opaque bytes.
_RESTRICTED = re.compile(
    r"GET (?:usages(?:/[A-Z0-9]{26}(?:/history|/members)?)?|engineering/[A-Z0-9]{26}"
    r"|tenant-controls/objects/[^/]+)"
    r"|PATCH usages/[A-Z0-9]{26}"
    r"|POST (?:usages/[A-Z0-9]{26}/grants|tenant-controls/(?:objects|objects/[^/]+/dispose|holds/[^/]+/release))"
    r"|PUT tenant-controls/(?:retention|objects/[A-Za-z0-9_-]{1,128}/encryption)"
)


def permitted(method: str, path: str, incident: bool) -> bool:
    route = method + " " + path.removeprefix("/api/v1/").rstrip("/")
    return bool(_RECOVERY.fullmatch(route) or (not incident and _RESTRICTED.fullmatch(route)))


class TenantIngress:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (scope["type"] != "http" or scope["method"] == "OPTIONS" or not os.getenv("DATABASE_URL")
                or not scope["path"].startswith("/api/v1/") or scope["path"] == "/api/v1/deployment"):
            return await self.app(scope, receive, send)
        request = Request(scope)
        authorization = request.headers.get("authorization")
        if not (request.cookies.get(COOKIE_NAME) or (authorization or "").startswith("Bearer cv_live_")):
            return await self.app(scope, receive, send)
        try:
            user = await require_api_key(request, authorization)
            # A key cannot authorize a dashboard-only route for a different cookie owner.
            if user.api_key_id and (cookie := request.cookies.get(COOKIE_NAME)):
                login = unsign_payload(cookie)
                if login and login.user_id != user.user_id:
                    raise HTTPException(403, "Use one identity per request")
            org, restricted, incident = request.state.tenant_boundary
            if upload_mode(restricted, incident) != "standard" and not permitted(scope["method"], scope["path"], incident):
                async with get_session_factory()() as db:
                    policy = await policy_for(db, org)
                    if policy:
                        await control_event(db, policy, user.user_id, "access.denied", org, outcome="denied",
                                            reason="incident_hold" if incident else "restricted_ingress")
                        await db.commit()
                raise HTTPException(409, "Incident hold active" if incident else "Use controlled workspace operations")
        except HTTPException as exc:
            await JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)(scope, receive, send)
            return
        # Do not let a concurrent workspace switch move a pre-authorized body
        # into a different organization. Downstream role checks still run.
        if scope["method"] == "GET":
            request.state.admitted_reader = user
        token = bind_gate_org(user.user_id, org)
        try:
            await self.app(scope, receive, send)
        finally:
            release_gate_org(token)
