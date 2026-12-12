"""Named supplier and private buyer workflows. No bearer links or token forwarding."""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.rbac import OrgAuthContext, OrgRole, require_org_role
from src.auth.require_api_key import AuthedUser, require_api_key
from src.db.engine import get_db_session
from src.services import supplier_inbox as inbox

DB = Annotated[AsyncSession, Depends(get_db_session)]
HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"}


def privacy(response: Response):
    response.headers.update(HEADERS)


def signed_in(user: AuthedUser):
    if user.api_key_id or user.role == "superadmin":
        raise HTTPException(403, "An individual customer session is required.")
    return user.user_id


def buyer(ctx: OrgAuthContext):
    if ctx.api_key_id or ctx.is_superadmin or not ctx.org_id or ctx.role not in ("analyst", "admin"):
        raise HTTPException(403, "An individual buyer session is required.")
    return ctx


router = APIRouter(tags=["Supplier evidence"], dependencies=[Depends(privacy)])


@router.get("/identity")
async def identity(db: DB,
    user: AuthedUser = Depends(require_api_key),
):
    uid = signed_in(user)
    return await inbox.identity(db, uid)


@router.get("/contacts")
async def contacts(db: DB,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
):
    buyer(ctx)
    return await inbox.contacts(db, ctx)


@router.post("/contacts")
async def approve_contact(db: DB, body: inbox.Contact,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.admin)),
):
    buyer(ctx)
    return await inbox.approve_contact(db, ctx, body)


@router.delete("/contacts/{contact_id}")
async def revoke_contact(db: DB, contact_id: str,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.admin)),
):
    buyer(ctx)
    return await inbox.revoke_contact(db, ctx, contact_id)


@router.get("/invitations")
async def invitations(db: DB,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
):
    buyer(ctx)
    return await inbox.invitations(db, ctx=ctx)


@router.post("/invitations")
async def issue(db: DB, body: inbox.Invitation,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
):
    buyer(ctx)
    return await inbox.issue(db, ctx, body)


@router.get("/invitations/{invitation_id}")
async def buyer_request(db: DB, invitation_id: str,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
):
    buyer(ctx)
    return await inbox.detail(db, await inbox.buyer_row(db, ctx, invitation_id), buyer=True)


@router.delete("/invitations/{invitation_id}")
async def revoke(db: DB, invitation_id: str,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
):
    buyer(ctx)
    return await inbox.revoke(db, ctx, invitation_id)


@router.get("/invitations/{invitation_id}/transfers")
async def transfers(db: DB, invitation_id: str,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
):
    buyer(ctx)
    return await inbox.transfers(db, ctx, invitation_id)


@router.post("/invitations/{invitation_id}/actions")
async def buyer_action(db: DB, invitation_id: str, body: inbox.Action,
    ctx: OrgAuthContext = Depends(require_org_role(OrgRole.member)),
):
    buyer(ctx)
    row = await inbox.buyer_row(db, ctx, invitation_id)
    return await inbox.respond(db, ctx.user_id, row, body, buyer=True)


@router.get("/inbox")
async def list_inbox(db: DB,
    user: AuthedUser = Depends(require_api_key),
):
    uid = signed_in(user)
    return await inbox.invitations(db, uid=uid)


@router.get("/inbox/{invitation_id}")
async def view(db: DB, invitation_id: str,
    user: AuthedUser = Depends(require_api_key),
):
    uid = signed_in(user)
    row, _ = await inbox.authorize(db, uid, invitation_id, "preview")
    return await inbox.detail(db, row)


@router.get("/inbox/{invitation_id}/download.zip")
async def download(db: DB, invitation_id: str,
    user: AuthedUser = Depends(require_api_key),
):
    uid = signed_in(user)
    body, name = await inbox.download(db, uid, invitation_id)
    return Response(body, media_type="application/zip",
                    headers={**HEADERS, "Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/inbox/{invitation_id}/cad/{line}")
async def cad(db: DB, invitation_id: str, line: int,
    user: AuthedUser = Depends(require_api_key),
):
    uid = signed_in(user)
    if line != 1:
        raise inbox.unavailable()
    body, name = await inbox.download(db, uid, invitation_id, cad_only=True)
    return Response(body, media_type="application/octet-stream",
                    headers={**HEADERS, "Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/inbox/{invitation_id}/offers")
async def offer(db: DB, invitation_id: str, body: inbox.Offer,
    user: AuthedUser = Depends(require_api_key),
):
    uid = signed_in(user)
    row, _ = await inbox.authorize(db, uid, invitation_id, "reply")
    return await inbox.respond(db, uid, row, body)


@router.post("/inbox/{invitation_id}/actions")
async def supplier_action(db: DB, invitation_id: str, body: inbox.Action,
    user: AuthedUser = Depends(require_api_key),
):
    uid = signed_in(user)
    row, _ = await inbox.authorize(db, uid, invitation_id, "reply")
    return await inbox.respond(db, uid, row, body)
