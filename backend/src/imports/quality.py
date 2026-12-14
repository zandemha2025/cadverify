"""Resolve inspection holds at their original scope. File authority text grants no permission."""

from collections.abc import Set
from typing import NamedTuple

from fastapi import HTTPException

from src.services.usage_access import permitted, principal

from .contracts import effective


class InspectionRow(NamedTuple):
    normalized: dict
    digest: str
    approval: dict | None


def identity(row):
    return {
        key: row.get(key)
        for key in (
            "source_key",
            "site_id",
            "part_id",
            "drawing",
            "usage_id",
            "usage_version",
            "lot",
            "kind",
            "inspection_plan",
            "characteristic",
            "unit",
            "parent_key",
        )
    }


def inspection_reason(row, instant):
    if not effective(row, instant):
        return "Outside effective dates"
    return _finding(row)


def _finding(row):
    if row["kind"] == "deviation":
        return "Deviation needs independent review"
    if row["kind"] == "nonconformance":
        return "Nonconformance"
    if row["disposition"] != "pass":
        return "Inspection did not pass"
    if row.get("first_article") != "pass":
        return "First article did not pass"
    return None


def required_reviews(records, previous, as_of, issues, prior_rows):
    """Carry exact reviews forward, requesting independent checks only for affected rows."""
    scopes = {}
    bindings = {}
    active = {
        e["source_key"]: e["digest"] for e in records
        if e["status"] in ("accepted", "unchanged") and not e["tombstone"]
    }
    deviations = set()
    for entry in records:
        if entry["status"] not in ("accepted", "unchanged"):
            continue
        row = entry["normalized"]
        key = row["source_key"]
        prior = previous.get(key)
        old = prior["normalized"] if prior else None
        usage = row.get("usage_id")
        saved = prior_rows.get(key)
        # Older usage-wide approvals cannot identify the reviewer for any one inspection.
        reviewed = bool(prior and usage and saved != {"sha256": prior["digest"]})
        held = bool(old and inspection_reason(old, as_of))
        if entry["tombstone"]:
            if old and old["kind"] == "deviation":
                scopes.setdefault(old.get("usage_id"), [])
            elif held:
                issues.append("A held inspection cannot move to another scope or disappear.")
            elif reviewed:
                scopes.setdefault(usage, [])
            continue
        if old and (held or reviewed) and identity(row) != identity(old):
            issues.append("A held inspection cannot move to another scope or disappear.")
            continue
        binding = {"sha256": entry["digest"]}
        if row["kind"] == "deviation":
            parent = row["parent_key"]
            if parent in deviations:
                issues.append("Only one deviation per inspection can be active.")
            deviations.add(parent)
            binding["parent_sha256"] = active.get(parent)
            needs_review = True
        else:
            # A correction scheduled to take effect later still needs a reviewer today.
            needs_review = (reviewed or (held and entry["status"] == "accepted")) and not _finding(row)
        if needs_review:
            if (
                entry["status"] == "unchanged"
                and isinstance(saved, dict)
                and "reviewer" in saved
                and binding.items() <= saved.items()
            ):
                binding = saved
            else:
                scopes.setdefault(usage, []).append(key)
        if usage:
            bindings[key] = binding
    if None in scopes:
        issues.append("Closing a lot hold requires a scoped quality authority.")
        scopes.pop(None)
    return scopes, bindings


async def authorization(session, ctx, usage_id):
    member, role, writable = await principal(session, ctx.org_id, ctx.user_id)
    if member.org_role != "admin" or role == "superadmin" or not writable:
        raise HTTPException(403, "A current organization administrator is required")
    grants = (await permitted(session, ctx, usage_id=usage_id)).get(usage_id, {})
    need = ("read", "write", "quality")
    if not all(action in grants for action in need):
        raise HTTPException(403, "Quality authority required to close a hold")
    return {"reviewer": ctx.user_id, "grants": [grants[action].id for action in need]}


async def approve_rows(session, ctx, scopes, bindings):
    """Authorize each use once, applying the result only to its pending inspection keys."""
    signed = bindings.copy()
    for usage, keys in scopes.items():
        approval = await authorization(session, ctx, usage)
        for key in keys:
            signed[key] = {**bindings[key], **approval}
    return signed


def quality_holds(rows, instant, *, authorized: Set[str] = frozenset()):
    """A reviewed exception covers just one parent, only inside its effective window."""
    covered = {
        r["parent_key"] for r in rows
        if r["kind"] == "deviation" and r["source_key"] in authorized and effective(r, instant)
    }
    held = []
    for row in rows:
        reason = inspection_reason(row, instant)
        if reason is None:
            continue
        if effective(row, instant) and (
            row["source_key"] in covered or row["kind"] == "deviation" and row["source_key"] in authorized
        ):
            continue
        held.append({**identity(row), "reason": reason})
    return held
