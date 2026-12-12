"""Reject restricted uploads before the multipart parser or a provider sees bytes."""
from __future__ import annotations

import os

from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from src.auth.dashboard_session import COOKIE_NAME
from src.auth.org_context import resolve_org
from src.auth.require_api_key import require_api_key
from src.db.engine import get_session_factory
from src.services.tenant_controls import control_event, policy_for


async def check_ingress(session: AsyncSession, org_id: str) -> None:
    policy = await policy_for(session, org_id)
    if policy and (policy.profile["mode"] == "restricted" or policy.profile["incident_hold"]):
        raise HTTPException(409, "Use the tenant's approved controlled upload route")


class TenantIngress:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["method"] in ("POST", "PUT", "PATCH") and os.getenv("DATABASE_URL"):
            request = Request(scope)
            content = request.headers.get("content-type", "").lower()
            if (not scope["path"].startswith("/api/v1/tenant-controls/") and
                    (content.startswith(("multipart/", "application/octet-stream", "model/"))
                     or scope["path"].startswith(("/api/v1/uploads", "/api/v1/checks/link"))) and
                    (request.headers.get("authorization") or request.cookies.get(COOKIE_NAME))):
                try:
                    user = await require_api_key(request, request.headers.get("authorization"))
                    async with get_session_factory()() as db:
                        org = user.org_id or await resolve_org(db, user.user_id)
                        if org:
                            policy = await policy_for(db, org)
                            if policy and (policy.profile["mode"] == "restricted" or policy.profile["incident_hold"]):
                                await control_event(db, policy, user.user_id, "upload.denied", org, outcome="denied",
                                                    reason="restricted_ingress")
                                await db.commit()
                                raise HTTPException(409, "Use the tenant's approved controlled upload route")
                except HTTPException as exc:
                    await JSONResponse({"detail": exc.detail}, status_code=exc.status_code)(scope, receive, send)
                    return
        await self.app(scope, receive, send)
