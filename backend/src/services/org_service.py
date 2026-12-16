"""Org membership-lifecycle service (§32 + §39).

The service layer for the membership seam that sits on top of 0009's tenancy
ISOLATION: create named orgs, invite/accept members (single-use hashed expiring
tokens), list/role-change/remove members (with last-admin protection), leave, and
switch the active org. Org resolution (``resolve_org`` / ``caller_org_subquery``)
already validates ``users.current_org_id`` against a live membership, so a switch
takes effect immediately and a removed member loses access on the very next read.

HONESTY / SECURITY rails:
  * Invite tokens are generated with ``secrets``, stored ONLY as a SHA-256 hash
    (the raw token is returned once and never persisted/logged), single-use, and
    expiring (default 7 days). A DB leak cannot be replayed into a membership.
  * An invite's role may never exceed the inviter's own org role; accepting an
    invite may never ESCALATE an existing member's role.
  * An invite is bound to a RESOLVED account row: at creation the invited email
    is matched EXACTLY against ``users.email_lower`` (the unique key) and stored
    as ``invited_user_id``; acceptance requires ``accepting.id == invited_user_id``.
    That defeats BOTH directions of the ``normalize_email`` collision (legacy-SAML
    rows kept a non-normalised ``email_lower``, so two distinct accounts can
    dot/+tag-collide) — a leaked/forwarded token or a colliding sibling account
    cannot be claimed by a different logged-in user (no cross-account grant, incl.
    admin seats). When no account exists yet (invite-then-signup) the binding is
    NULL and acceptance falls back to a collision-safe, ambiguity-refusing check.
  * An org can never lose its last admin (demote/remove/leave all guard it).

Single-org invariant: none of this changes behaviour for a user with exactly one
(personal) org — the whole existing isolation matrix passes unchanged.
"""
from __future__ import annotations

import hashlib
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from ulid import ULID

from src.auth.disposable import normalize_email
from src.auth.org_context import personal_org_slug, revoke_org_api_keys
from src.db.models import Membership, OrgInvite, Organization, ScimIdentity, User

# admin(3) > member(2) > viewer(1) — mirrors rbac.OrgRole ranks.
ORG_ROLE_RANK = {"viewer": 1, "member": 2, "admin": 3}
VALID_ORG_ROLES = frozenset(ORG_ROLE_RANK)

_DEFAULT_INVITE_TTL_DAYS = 7
_MAX_INVITE_TTL_DAYS = 30


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _invite_ttl_days() -> int:
    try:
        d = int(os.getenv("ORG_INVITE_TTL_DAYS", str(_DEFAULT_INVITE_TTL_DAYS)))
    except ValueError:
        d = _DEFAULT_INVITE_TTL_DAYS
    return max(1, min(d, _MAX_INVITE_TTL_DAYS))


# ---------------------------------------------------------------------------
# Token helpers (secrets-generated, stored hashed, never logged)
# ---------------------------------------------------------------------------


def generate_invite_token() -> tuple[str, str]:
    """Return ``(raw_token, token_hash)``. Only the hash is ever persisted."""
    raw = secrets.token_urlsafe(32)
    return raw, hash_invite_token(raw)


def hash_invite_token(raw: str) -> str:
    """SHA-256 hex of the raw token — the accept-path lookup/compare key."""
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _403(msg: str) -> HTTPException:
    return HTTPException(status_code=403, detail=msg)


def _404(msg: str) -> HTTPException:
    return HTTPException(status_code=404, detail=msg)


def _409(msg: str) -> HTTPException:
    return HTTPException(status_code=409, detail=msg)


def _400(msg: str) -> HTTPException:
    return HTTPException(status_code=400, detail=msg)


# ---------------------------------------------------------------------------
# Membership reads
# ---------------------------------------------------------------------------


async def _get_membership(
    session: AsyncSession, org_id: str, user_id: int
) -> Optional[Membership]:
    return (
        await session.execute(
            select(Membership).where(
                Membership.org_id == org_id,
                Membership.user_id == user_id,
            )
        )
    ).scalars().first()


async def _admin_count(session: AsyncSession, org_id: str) -> int:
    return (
        await session.execute(
            select(func.count())
            .select_from(Membership)
            .where(Membership.org_id == org_id, Membership.org_role == "admin")
        )
    ).scalar_one()


# ---------------------------------------------------------------------------
# Create org
# ---------------------------------------------------------------------------


async def create_org(
    session: AsyncSession, user_id: int, name: str
) -> Organization:
    """Create a named org; the creator becomes its ``admin``.

    Does NOT switch the caller into the new org (``current_org_id`` is
    unchanged), so personal orgs and the caller's active org are unaffected —
    the caller opts in explicitly via ``switch_org``. Returns the new org.
    """
    clean = (name or "").strip()
    if not clean:
        raise _400("Organization name is required.")
    if len(clean) > 200:
        raise _400("Organization name is too long (max 200).")

    org_id = str(ULID())
    slug = f"{personal_org_slug(clean.replace(' ', '-'))}"
    org = Organization(id=org_id, name=clean, slug=slug)
    session.add(org)
    session.add(
        Membership(
            id=str(ULID()), org_id=org_id, user_id=user_id, org_role="admin"
        )
    )
    await session.flush()
    return org


async def rename_org(session: AsyncSession, org_id: str, name: str) -> tuple[Organization, str]:
    """Rename an org; return ``(org, previous name)``. Whitespace is collapsed.

    Only the name changes: the slug, members and the personal marker
    (``is_personal``) stay, so a renamed personal org is still refused by SAML
    group mappings and SCIM.
    """
    from src.auth.org_context import ORG_NAME_MAX

    clean = " ".join((name or "").split())
    if not clean:
        raise _400("Organization name is required.")
    if len(clean) > ORG_NAME_MAX:
        raise _400(f"Organization name is too long (max {ORG_NAME_MAX} characters).")
    if any(ord(c) < 32 or ord(c) == 127 for c in clean):
        raise _400("Organization name can't contain control characters.")
    org = await session.get(Organization, org_id)
    if org is None:
        raise HTTPException(status_code=404, detail="Organization not found.")
    previous = org.name
    org.name = clean
    await session.flush()
    return org, previous


# ---------------------------------------------------------------------------
# Invites
# ---------------------------------------------------------------------------


async def create_invite(
    session: AsyncSession,
    org_id: str,
    inviter_role: str,
    email: str,
    role: str,
    created_by: int,
) -> tuple[OrgInvite, str]:
    """Issue a single-use, hashed, expiring invite; return ``(invite, raw_token)``.

    ``role`` must be a valid org role and may NOT exceed the inviter's own org
    role (a member cannot mint an admin invite). The raw token is returned once
    (emailed / handed to the admin) and NEVER persisted.
    """
    email_norm = (email or "").strip().lower()
    if not email_norm or "@" not in email_norm:
        raise _400("A valid invitee email is required.")
    if role not in VALID_ORG_ROLES:
        raise _400(
            f"Invalid role '{role}'. Must be one of {sorted(VALID_ORG_ROLES)}."
        )
    # A superadmin acting without an org membership resolves inviter_role None —
    # they are platform staff and may issue any role. Otherwise cap at the
    # inviter's rank so authority is never escalated through an invite.
    if inviter_role is not None:
        if ORG_ROLE_RANK.get(role, 99) > ORG_ROLE_RANK.get(inviter_role, 0):
            raise _403(
                "An invite's role may not exceed your own org role "
                f"({inviter_role})."
            )

    # Recipient binding (§39), part 1 — resolve the invited email to a SPECIFIC
    # account row NOW, by an EXACT ``email_lower`` match. ``email_lower`` is the
    # unique key, so this is the real row identity (never a normalise-collision):
    # in a collision pair (``a.b@gmail.com`` legacy-SAML vs ``ab@gmail.com``) the
    # exact match picks exactly the intended row. Acceptance then requires the
    # redeemer's id to equal this — which defeats BOTH directions of the
    # collision. NULL means no account exists yet (invite-then-signup); acceptance
    # falls back to a collision-safe email check for that case.
    invited_user_id = await _resolve_invited_user_id(session, email_norm)

    raw, token_hash = generate_invite_token()
    invite = OrgInvite(
        org_id=org_id,
        email=email_norm,
        role=role,
        token_hash=token_hash,
        expires_at=_now() + timedelta(days=_invite_ttl_days()),
        created_by=created_by,
        invited_user_id=invited_user_id,
    )
    session.add(invite)
    await session.flush()
    return invite, raw


async def _resolve_invited_user_id(
    session: AsyncSession, email_lower: str
) -> Optional[int]:
    """Resolve an invited email to a user id by an EXACT ``email_lower`` match.

    ``email_lower`` carries a UNIQUE index, so this returns at most one row — the
    real, unambiguous account identity. It deliberately does NOT fall back to a
    ``normalize_email`` match: a mere normalise-collision (a distinct legacy row
    that dots/tags-collide) must NOT bind the invite, or an attacker holding the
    colliding form could be resolved as the recipient. Returns ``None`` when no
    account exactly owns the email yet (the invite-then-signup case).
    """
    if not email_lower:
        return None
    row = (
        await session.execute(
            select(User.id).where(User.email_lower == email_lower)
        )
    ).scalars().first()
    return int(row) if row is not None else None


async def _other_account_normalize_collides(
    session: AsyncSession, invite_email: str, accepting_user_id: int
) -> bool:
    """True iff a DIFFERENT account (id != ``accepting_user_id``) normalise-
    collides with ``invite_email`` — i.e. the collision is AMBIGUOUS.

    Used only on the unbound (``invited_user_id IS NULL``) acceptance fallback to
    forbid a variant-form redemption whenever more than one account maps to the
    invited address. ``normalize_email`` is Python-only, so candidates are pulled
    by (lower-cased) domain — which normalisation always preserves — and matched
    in Python. The domain filter can only OVER-select (the ``.`` in a LIKE is a
    wildcard), so it never misses a colliding row → the guard never fails open.
    """
    inv_norm = normalize_email(invite_email or "")
    domain = inv_norm.rsplit("@", 1)[-1]
    if not domain:
        return False
    rows = (
        await session.execute(
            select(User.id, User.email_lower, User.email).where(
                func.lower(User.email_lower).like("%@" + domain)
            )
        )
    ).all()
    for uid, email_lower, email in rows:
        if uid == accepting_user_id:
            continue
        key = email_lower or email or ""
        if normalize_email(key) == inv_norm:
            return True
    return False


def _invite_status(inv: OrgInvite) -> str:
    if inv.accepted_at is not None:
        return "accepted"
    if inv.revoked_at is not None:
        return "revoked"
    if inv.expires_at is not None and _as_aware(inv.expires_at) < _now():
        return "expired"
    return "pending"


def _as_aware(dt: datetime) -> datetime:
    """Treat a naive timestamp (defensive) as UTC for comparison."""
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def serialize_invite(inv: OrgInvite) -> dict:
    """Public invite view — NEVER includes the token or its hash."""
    return {
        "id": inv.id,
        "org_id": inv.org_id,
        "email": inv.email,
        "role": inv.role,
        "status": _invite_status(inv),
        "created_by": inv.created_by,
        "accepted_by": inv.accepted_by,
        "expires_at": inv.expires_at.isoformat() if inv.expires_at else None,
        "accepted_at": inv.accepted_at.isoformat() if inv.accepted_at else None,
        "revoked_at": inv.revoked_at.isoformat() if inv.revoked_at else None,
        "created_at": inv.created_at.isoformat() if inv.created_at else None,
    }


async def list_invites(session: AsyncSession, org_id: str) -> list[dict]:
    rows = (
        await session.execute(
            select(OrgInvite)
            .where(OrgInvite.org_id == org_id)
            .order_by(OrgInvite.id.desc())
        )
    ).scalars().all()
    return [serialize_invite(r) for r in rows]


async def revoke_invite(
    session: AsyncSession, org_id: str, invite_id: int
) -> OrgInvite:
    """Revoke a pending invite (org-scoped). 404 if absent; 409 if not pending."""
    inv = (
        await session.execute(
            select(OrgInvite).where(
                OrgInvite.id == invite_id, OrgInvite.org_id == org_id
            )
        )
    ).scalars().first()
    if inv is None:
        raise _404("Invite not found.")
    if inv.accepted_at is not None:
        raise _409("Invite has already been accepted.")
    if inv.revoked_at is not None:
        return inv  # idempotent
    inv.revoked_at = _now()
    await session.flush()
    return inv


async def directory_suspended(session: AsyncSession, org_id: str, user_id: int) -> bool:
    """Serialize membership creation with directory writes, including first enrollment."""
    await session.scalar(select(User.id).where(User.id == user_id).with_for_update(key_share=True))
    enabled = await session.scalar(select(ScimIdentity.active).where(
        ScimIdentity.org_id == org_id, ScimIdentity.user_id == user_id))
    return enabled is False


async def _redeemable_invite(
    session: AsyncSession, user_id: int, raw_token: str
) -> OrgInvite:
    """The invite ``raw_token`` names, if ``user_id`` may redeem it right now.

    Shared by accept and preview so both refuse exactly the same cases: a
    missing token (400), an unknown token (404), a revoked / used / expired
    invite (409), and any account other than the invited one (403). Nothing is
    written here.
    """
    if not raw_token or not raw_token.strip():
        raise _400("An invite token is required.")
    token_hash = hash_invite_token(raw_token.strip())
    inv = (
        await session.execute(
            select(OrgInvite).where(OrgInvite.token_hash == token_hash)
        )
    ).scalars().first()
    if inv is None:
        raise _404("Invite not found or already used.")
    if inv.revoked_at is not None:
        raise _409("This invite has been revoked.")
    if inv.accepted_at is not None:
        raise _409("This invite has already been used.")
    if _as_aware(inv.expires_at) < _now():
        raise _409("This invite has expired.")

    # Recipient binding (§39): an invite is bound to EXACTLY the invited account
    # and may be redeemed by no other — a leaked/forwarded token, a shared inbox,
    # an admin no-email paste, or a normalise-collision sibling must all be
    # refused (no cross-account grant, incl. an admin seat in another tenant).
    #
    # PRIMARY: the invite was resolved to a SPECIFIC account row at creation
    # (``invited_user_id``, an EXACT ``email_lower`` match — the real unique row
    # identity, never a normalise-collision). Requiring ``accepting.id`` to equal
    # it defeats BOTH directions of the collision, because the exact match at
    # creation already picked the intended row out of any colliding pair
    # (``a.b@gmail.com`` legacy-SAML vs ``ab@gmail.com``). A distinct colliding
    # account simply has a different id and is refused.
    #
    # The prior guard compared ``accepting.email_lower`` against
    # ``normalize_email(inv.email)``. That was UNSOUND in the MIRROR direction:
    # when the invitee is a legacy-SAML row whose ``email_lower`` is NON-normalised
    # (dots/+tags retained) and a DISTINCT account holds the normalised form, the
    # normalised account matched the invite and redeemed it — up to admin — into
    # an org it was never invited to. Binding to a resolved id removes the whole
    # normalise-collision surface.
    accepting = (
        await session.execute(select(User).where(User.id == user_id))
    ).scalars().first()
    if accepting is None:
        raise _404("Accepting user not found.")

    if inv.invited_user_id is not None:
        # Bound to a concrete row — the ONLY sound identity check.
        if accepting.id != inv.invited_user_id:
            raise _403("This invite was issued to a different account.")
    else:
        # FALLBACK: no account existed at creation (invite-then-signup). Bind
        # collision-safely now. An EXACT ``email_lower`` == ``inv.email`` match is
        # the unique-key identity and always safe. A variant (dot/+tag) match is
        # allowed ONLY when it is UNAMBIGUOUS — i.e. no OTHER account also
        # normalise-collides with the invited address; otherwise redemption is
        # refused rather than silently granting one of several collision siblings.
        account_key = accepting.email_lower or normalize_email(
            accepting.email or ""
        )
        inv_email = (inv.email or "").strip().lower()
        exact = account_key == inv_email
        variant = normalize_email(account_key) == normalize_email(inv_email)
        if not exact and not (
            variant
            and not await _other_account_normalize_collides(
                session, inv_email, accepting.id
            )
        ):
            raise _403("This invite was issued to a different email address.")
    if await directory_suspended(session, inv.org_id, user_id):
        raise _409("Your directory administrator must reactivate this membership before you can join.")
    return inv


async def invite_summary(session: AsyncSession, raw_token: str) -> dict:
    """What an invite link is for, shown to its holder before they sign in.

    The organization, the role, the inviter's name, the invited address and
    when it expires: what the landing page names so the person can tell the
    invite is genuine, and what sign-up prefills (and binds the account to).
    No member's address, the inviter's included: anyone the link was forwarded
    to reads this without signing in. Only a pending invite answers; an
    unknown one is 404 and a used, revoked or expired one 409, with no details.
    Read-only. Who may redeem it is still decided at accept (the invited
    account only).
    """
    if not raw_token or not raw_token.strip():
        raise _400("An invite token is required.")
    inv = (
        await session.execute(
            select(OrgInvite).where(OrgInvite.token_hash == hash_invite_token(raw_token.strip()))
        )
    ).scalars().first()
    if inv is None:
        raise _404("Invite not found or already used.")
    if inv.revoked_at is not None:
        raise _409("This invite has been revoked.")
    if inv.accepted_at is not None:
        raise _409("This invite has already been used.")
    if _as_aware(inv.expires_at) < _now():
        raise _409("This invite has expired.")
    org_name = (
        await session.execute(select(Organization.name).where(Organization.id == inv.org_id))
    ).scalar_one_or_none()
    inviter_name = None
    if inv.created_by is not None:
        inviter_name = (
            await session.execute(select(User.full_name).where(User.id == inv.created_by))
        ).scalar_one_or_none()
    return {
        "org_name": org_name,
        "role": inv.role,
        "email": inv.email,
        "invited_by_name": (inviter_name or "").strip() or None,
        "expires_at": inv.expires_at.isoformat() if inv.expires_at else None,
    }


def workspace_name(email: str, full_name: str | None) -> str:
    """A person's own workspace: "<First name>'s workspace", never a company name."""
    from src.auth.org_context import ORG_NAME_MAX

    first = (full_name or "").split()
    who = first[0] if first else (email.split("@", 1)[0] or "Your")
    return f"{who}'s workspace"[:ORG_NAME_MAX]


async def _settle_personal_workspace(session: AsyncSession, user: User, joined_org_id: str) -> None:
    """Joining someone's organization: the person's own workspace reads as theirs.

    Sign-up gives every account a personal org, named after a work email's
    company. Someone who joins their company's organization by invite would
    then also "own" a second, company-named org. Their personal org (only
    them in it, still under the name sign-up gave it) is renamed
    "<First name>'s workspace"; one they renamed or share is left alone.
    """
    from src.auth.org_context import personal_org_display_name, same_org_name

    email = user.email or ""
    auto_name = personal_org_display_name(email, user.full_name)
    rows = (
        await session.execute(
            select(Organization)
            .join(Membership, Membership.org_id == Organization.id)
            .where(
                Membership.user_id == user.id,
                Organization.is_personal.is_(True),
                Organization.id != joined_org_id,
            )
        )
    ).scalars().all()
    for org in rows:
        members = (
            await session.execute(
                select(func.count()).select_from(Membership).where(Membership.org_id == org.id)
            )
        ).scalar_one()
        if members == 1 and same_org_name(org.name, auto_name):
            org.name = workspace_name(email, user.full_name)


async def share_org_if_team(session: AsyncSession, org_id: str, actor_id: Optional[int]) -> bool:
    """A personal org with a second member is a team's org: it becomes shared.

    Sign-up gives every account a personal org. A company that starts in one
    person's account and invites the team never makes another org, so a flag
    that stayed true would keep that team from SSO group mappings and SCIM,
    which refuse a personal org. Once the org has two or more members,
    ``is_personal`` turns false and an ``org.became_shared`` audit row says so,
    in the caller's transaction. A solo org is left alone; shared is one-way.
    Returns whether it changed.
    """
    org = await session.get(Organization, org_id)
    if org is None or org.is_personal is not True:
        return False
    members = int((
        await session.execute(
            select(func.count()).select_from(Membership).where(Membership.org_id == org_id)
        )
    ).scalar_one() or 0)
    if members < 2:
        return False
    org.is_personal = False
    from src.services.audit_service import emit_event

    await emit_event(
        session, actor_id, "org.became_shared", "org", org_id,
        {"org_id": org_id, "members": members, "via": "invite"},
        org_id=org_id,
    )
    await session.flush()
    return True


async def preview_invite(
    session: AsyncSession, user_id: int, raw_token: str
) -> dict:
    """What accepting ``raw_token`` would do, without accepting it.

    Read-only: the invite stays pending and single-use. Applies the same
    refusals as ``accept_invite`` (so a forwarded token shows nothing about the
    org to another account) and returns the facts the invitee confirms:
    the org, the role, who invited them, when the invite expires, and whether
    they are already a member (whose role accepting would not change).
    """
    inv = await _redeemable_invite(session, user_id, raw_token)
    org_name = (
        await session.execute(
            select(Organization.name).where(Organization.id == inv.org_id)
        )
    ).scalar_one_or_none()
    invited_by = None
    if inv.created_by is not None:
        invited_by = (
            await session.execute(select(User.email).where(User.id == inv.created_by))
        ).scalar_one_or_none()
    existing = await _get_membership(session, inv.org_id, user_id)
    return {
        "org_id": inv.org_id,
        "org_name": org_name,
        "role": inv.role,
        "email": inv.email,
        "invited_by": invited_by,
        "expires_at": inv.expires_at.isoformat() if inv.expires_at else None,
        "already_member": existing is not None,
        "current_role": existing.org_role if existing is not None else None,
    }


async def end_codeless_session_on_join(session: AsyncSession, user_id: int, org_id: str) -> bool:
    """Joining an org that requires two-step ends a session that never saw a code.

    The session the person accepts in was made before the org's rule applied to
    them. When the account has no two-step yet (it now owes "setup"), every one
    of its sessions ends, as turning the rule on does for existing members
    (``set_org_policy``): the next sign-in asks them to set it up before the
    org's data. An account with two-step on signed in with a code and keeps its
    session; so does one that signs in through single sign-on
    (``two_step.signs_in_with_single_sign_on``), whose identity provider owns
    that step. Returns whether the sessions ended. Caller commits.
    """
    from src.auth import two_step as ts

    required = (
        await session.execute(
            text("SELECT require_two_step FROM organizations WHERE id = :o"), {"o": org_id}
        )
    ).scalar_one_or_none()
    if not required:
        return False
    if await ts.sign_in_requirement(session, user_id) != "setup":
        return False
    if await ts.signs_in_with_single_sign_on(session, user_id):
        return False
    await session.execute(
        text("UPDATE users SET session_version = session_version + 1 WHERE id = :u"),
        {"u": int(user_id)},
    )
    return True


async def accept_invite(
    session: AsyncSession, user_id: int, raw_token: str
) -> tuple[Membership, OrgInvite, bool, bool]:
    """Redeem a raw token → a membership for ``user_id``. Returns
    ``(membership, invite, created, signed_out)`` where ``created`` is False
    when the user was already a member (in which case the role is NOT
    escalated) and ``signed_out`` is True when joining ended the caller's
    sessions because the org requires two-step and the account has none
    (:func:`end_codeless_session_on_join`).

    Accepting never switches the active organization: a link opened by
    accident must not move the person's next upload into the inviting org.
    The caller switches only when the person chose to (``switch_org``).

    Enforces single-use (``accepted_at``/``revoked_at`` NULL), expiry, the hash
    compare (the raw token is never stored), AND recipient binding: only the
    account whose email matches the invite's may redeem it. A leaked/forwarded
    token cannot be claimed by another logged-in user, and an invite can never
    escalate a *different* account into the org (including at admin). Consumes
    the invite atomically with the membership write.
    """
    inv = await _redeemable_invite(session, user_id, raw_token)

    existing = await _get_membership(session, inv.org_id, user_id)
    if existing is not None:
        # Already a member — consume the invite but DO NOT escalate the role.
        created = False
        membership = existing
    else:
        membership = Membership(
            id=str(ULID()),
            org_id=inv.org_id,
            user_id=user_id,
            org_role=inv.role,
        )
        session.add(membership)
        created = True
        accepting = await session.get(User, user_id)
        if accepting is not None:
            await _settle_personal_workspace(session, accepting, inv.org_id)

    inv.accepted_by = user_id
    inv.accepted_at = _now()
    await session.flush()
    if created:
        # The second member makes a personal org the team's (shared, audited).
        await share_org_if_team(session, inv.org_id, user_id)
    signed_out = await end_codeless_session_on_join(session, user_id, inv.org_id)
    await session.flush()
    return membership, inv, created, signed_out


# ---------------------------------------------------------------------------
# Members
# ---------------------------------------------------------------------------


async def list_members(session: AsyncSession, org_id: str) -> list[dict]:
    rows = (
        await session.execute(
            select(
                User.id,
                User.email,
                User.is_active,
                Membership.org_role,
                Membership.created_at,
            )
            .join(Membership, Membership.user_id == User.id)
            .where(Membership.org_id == org_id)
            .order_by(Membership.created_at.asc(), Membership.id.asc())
        )
    ).all()
    return [
        {
            "user_id": uid,
            "email": email,
            "is_active": bool(is_active),
            "org_role": org_role,
            "joined_at": created_at.isoformat() if created_at else None,
        }
        for (uid, email, is_active, org_role, created_at) in rows
    ]


async def change_member_role(
    session: AsyncSession, org_id: str, target_user_id: int, new_role: str
) -> Membership:
    """Change a member's org role. Last-admin protected: the final admin may not
    be demoted (an org can never lose its last admin)."""
    if new_role not in VALID_ORG_ROLES:
        raise _400(
            f"Invalid role '{new_role}'. Must be one of {sorted(VALID_ORG_ROLES)}."
        )
    m = await _get_membership(session, org_id, target_user_id)
    if m is None:
        raise _404("User is not a member of this organization.")
    if m.org_role == "admin" and new_role != "admin":
        if await _admin_count(session, org_id) <= 1:
            raise _409(
                "Cannot demote the last admin — an org must keep at least one."
            )
        from src.services.tenant_controls import check_departure

        await check_departure(session, org_id, target_user_id)
    m.org_role = new_role
    await session.flush()
    return m


async def remove_member(
    session: AsyncSession,
    org_id: str,
    target_user_id: int,
    actor_user_id: int,
) -> bool:
    """Remove a member from an org (self-leave when target == actor).

    Last-admin protected: the final admin can neither be removed nor leave.
    Returns True on removal. The removed member loses access IMMEDIATELY because
    org resolution re-validates membership on every request.
    """
    m = await _get_membership(session, org_id, target_user_id)
    if m is None:
        raise _404("User is not a member of this organization.")
    if m.org_role == "admin" and await _admin_count(session, org_id) <= 1:
        raise _409(
            "Cannot remove the last admin — an org must keep at least one."
        )
    if m.org_role == "admin":
        from src.services.tenant_controls import check_departure

        await session.scalar(select(User.id).where(User.id == target_user_id).with_for_update(key_share=True))
        await check_departure(session, org_id, target_user_id)
    # Offboarding and key invalidation are one transaction. A key issued by the
    # removed org must not survive and authenticate against another membership.
    await revoke_org_api_keys(session, target_user_id, org_id)
    await session.delete(m)
    # If the removed member's active org pointed here, clear it so resolution
    # falls back to a real membership (never leaks the removed org).
    await session.execute(
        User.__table__.update()
        .where(User.id == target_user_id, User.current_org_id == org_id)
        .values(current_org_id=None)
    )
    await session.flush()
    return True


# ---------------------------------------------------------------------------
# Switch active org
# ---------------------------------------------------------------------------


async def switch_org(
    session: AsyncSession, user_id: int, target_org_id: str
) -> dict:
    """Set ``users.current_org_id`` to ``target_org_id`` after validating it is a
    LIVE membership. A non-membership target 403s (never silently switches)."""
    m = await _get_membership(session, target_org_id, user_id)
    if m is None:
        raise _403("You are not a member of that organization.")
    await session.execute(
        User.__table__.update()
        .where(User.id == user_id)
        .values(current_org_id=target_org_id)
    )
    await session.flush()
    org = (
        await session.execute(
            select(Organization).where(Organization.id == target_org_id)
        )
    ).scalars().first()
    return {
        "org_id": target_org_id,
        "name": org.name if org is not None else None,
        "org_role": m.org_role,
    }


async def list_my_orgs(session: AsyncSession, user_id: int) -> dict:
    """Every org the caller belongs to + which one is active (resolved)."""
    from src.auth.org_context import resolve_org

    rows = (
        await session.execute(
            select(
                Organization.id,
                Organization.name,
                Membership.org_role,
                Membership.created_at,
            )
            .join(Membership, Membership.org_id == Organization.id)
            .where(Membership.user_id == user_id)
            .order_by(Membership.created_at.asc(), Membership.id.asc())
        )
    ).all()
    active = await resolve_org(session, user_id)
    return {
        "active_org_id": active,
        "organizations": [
            {
                "org_id": oid,
                "name": name,
                "org_role": org_role,
                "joined_at": created_at.isoformat() if created_at else None,
                "is_active": oid == active,
            }
            for (oid, name, org_role, created_at) in rows
        ],
    }


# ---------------------------------------------------------------------------
# Account-level deactivation (superadmin; enforced at the router)
# ---------------------------------------------------------------------------


async def set_user_active(
    session: AsyncSession, target_user_id: int, active: bool
) -> dict:
    """Flip a user's ``is_active`` flag (True = reactivate, False = deactivate).

    Deactivation is account-level (blocks every auth path via the is_active
    gate); org admins only REMOVE members from their org. Idempotent.
    """
    user = (
        await session.execute(select(User).where(User.id == target_user_id))
    ).scalars().first()
    if user is None:
        raise _404("User not found.")
    if bool(user.is_active) != active:
        user.session_version = int(user.session_version or 0) + 1
    user.is_active = active
    user.deactivated_at = None if active else _now()
    await session.flush()
    deactivated_at = user.deactivated_at
    return {
        "user_id": user.id,
        "email": user.email,
        "is_active": user.is_active,
        "session_version": user.session_version,
        "deactivated_at": (
            deactivated_at.isoformat() if deactivated_at else None
        ),
    }


async def revoke_user_sessions(session: AsyncSession, target_user_id: int) -> dict:
    """Bump ``session_version`` to invalidate every dashboard cookie."""
    user = (
        await session.execute(select(User).where(User.id == target_user_id))
    ).scalars().first()
    if user is None:
        raise _404("User not found.")
    user.session_version = int(user.session_version or 0) + 1
    await session.flush()
    return {
        "user_id": user.id,
        "email": user.email,
        "session_version": user.session_version,
    }
