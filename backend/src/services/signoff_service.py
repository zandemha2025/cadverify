"""Who may sign off a recorded make-or-buy decision, and the signer's name.

An organization chooses the role allowed to sign off (``organizations.
signoff_role``, migration 0056): ``member`` (anyone who can record an outcome,
the default) or ``admin`` (organization admins only). A sign-off reuses the
decision's ``approved_by_user_id / approved_at / approval_note``; staleness is the
decision's ``stale_at / stale_reason`` (rates, machines, specs, conditions or a
calibration changed after it was computed).

Pure rules first (unit-tested without a DB), thin adapters below.
"""
from __future__ import annotations

from math import isfinite
from typing import Iterable, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.models import Membership, Organization, User

SIGNOFF_ROLES = ("member", "admin")
DEFAULT_SIGNOFF_ROLE = "member"
_RANK = {"viewer": 1, "member": 2, "admin": 3}
ROLE_WORDS = {"member": "Members and admins", "admin": "Admins only"}


def effective_role(stored: Optional[str]) -> str:
    return stored if stored in SIGNOFF_ROLES else DEFAULT_SIGNOFF_ROLE


def may_sign_off(org_role: Optional[str], signoff_role: Optional[str], *, is_superadmin: bool = False) -> bool:
    """True when an organization role clears the organization's sign-off rule."""
    if is_superadmin:
        return True
    need = _RANK[effective_role(signoff_role)]
    return _RANK.get(org_role or "", 0) >= need


def refusal(signoff_role: Optional[str]) -> str:
    if effective_role(signoff_role) == "admin":
        return "Only organization admins can sign off decisions in this organization."
    return "Members and admins can sign off decisions; viewers can't."


async def get_role(session: AsyncSession, org_id: str) -> str:
    row = (await session.execute(select(Organization.signoff_role).where(Organization.id == org_id))).first()
    return effective_role(row[0] if row else None)


async def set_role(session: AsyncSession, org_id: str, role: Optional[str]) -> str:
    if role is not None and role not in SIGNOFF_ROLES:
        raise ValueError("signoff_role must be 'member' or 'admin'")
    org = await session.get(Organization, org_id)
    if org is None:
        raise ValueError("organization not found")
    org.signoff_role = role
    await session.flush()
    return effective_role(role)


async def org_role_of(session: AsyncSession, org_id: str, user_id: int) -> Optional[str]:
    row = (await session.execute(
        select(Membership.org_role).where(Membership.org_id == org_id, Membership.user_id == user_id)
    )).first()
    return row[0] if row else None


async def names_for(session: AsyncSession, user_ids: Iterable[Optional[int]]) -> dict:
    """``{user_id: name}``: the person's full name, else their email; a deleted
    account reads "Deleted account" (``person_label``)."""
    from src.services.person_label import person_label

    ids = sorted({int(u) for u in user_ids if isinstance(u, int)})
    if not ids:
        return {}
    rows = (await session.execute(select(User.id, User.full_name, User.email).where(User.id.in_(ids)))).all()
    return {r[0]: person_label(r[1], r[2]) for r in rows}


_STALE_WORDS = {
    "supplier_basis_changed": "the supplier price, source or quantity does not match the signed decision",
    "machine_inventory_changed": "your machines changed",
    "rate_library_published": "new rates were published",
    "material_library_published": "new material prices were published",
    "shop_profile_published": "a shop profile was updated",
    "part_specs_changed": "the part's specs changed",
    "conditions_changed": "the part's service conditions changed",
    "calibration_changed": "a calibration was applied or undone",
}


def stale_words(reason: Optional[str]) -> str:
    """Why a record went out of date, in words ("part_specs_changed" → "the part's specs changed")."""
    if not reason:
        return "something it used changed"
    return _STALE_WORDS.get(reason.split(":", 1)[0], reason.replace("_", " ").replace(":", " "))


def signoff_view(gov: dict, names: dict) -> Optional[dict]:
    """The sign-off as shown on a part, the catalog board and the pilot report.

    ``None`` when the decision isn't signed off. ``stale`` says plainly that
    what was signed off has changed since (the reason travels with it).
    """
    if (gov or {}).get("approval_status") != "approved":
        return None
    uid = gov.get("approved_by_user_id")
    changed = gov.get("supplier_basis_changed")
    reason = gov.get("stale_reason") if gov.get("is_stale") else "supplier_basis_changed" if changed else None
    return {
        "by_user_id": uid,
        "by": names.get(uid) if uid is not None else None,
        "at": gov.get("approved_at"),
        "note": gov.get("approval_note"),
        "stale": bool(gov.get("is_stale") or changed),
        "stale_reason": reason,
        "stale_at": gov.get("stale_at") if gov.get("is_stale") else None,
    }


def supplier_basis_matches(basis: object, quantity: int | None, current_price: Optional[dict]) -> bool:
    """An unpriced choice can still match, but a missing basis cannot prove a match."""
    if not isinstance(basis, dict) or basis.get("supplier") is not True:
        return False
    if (type(quantity) is not int or quantity <= 0 or type(basis.get("quantity")) is not int
            or basis["quantity"] != quantity):
        return False
    amount, source = basis.get("usd_each"), basis.get("price_source")
    if current_price is None:
        return amount is None and source is None and "usd_each" in basis and "price_source" in basis
    if not isinstance(current_price, dict):
        return False
    for value in (amount, current_price.get("usd_each")):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not isfinite(value) or value <= 0:
            return False
    return (amount == current_price["usd_each"] and source in ("you", "parts_list")
            and source == current_price.get("source"))


def signoff_for_rows(gov: dict, names: dict, lines: list[dict]) -> Optional[dict]:
    """The signature must cover every displayed line for this record."""
    if gov.get("user_disposition") == "supplier":
        basis = gov.get("disposition_basis")
        covered = lines and all(supplier_basis_matches(basis, r.get("quantity", 0), r.get("current_price")) for r in lines)
        gov = {**gov, "supplier_basis_changed": not covered}
    return signoff_view(gov, names)
