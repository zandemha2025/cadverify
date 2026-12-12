"""Resolve inspection holds at their original scope. File authority text grants no permission."""

from fastapi import HTTPException

from src.services.usage_access import permitted, principal

from .contracts import effective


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
    if row["kind"] == "deviation":
        return "Deviation needs independent review"
    if row["kind"] == "nonconformance":
        return "Nonconformance"
    if row["disposition"] != "pass":
        return "Inspection did not pass"
    if row.get("first_article") != "pass":
        return "First article did not pass"
    return None


def required_reviews(records, previous, as_of, issues):
    """A passing sibling lot, renamed row or removal cannot resolve this inspection."""
    reviews = set()
    changed = {entry["source_key"] for entry in records if entry["status"] == "accepted"}
    deviations = set()
    for entry in records:
        row = entry["normalized"]
        if (
            row.get("kind") == "deviation"
            and not entry["tombstone"]
            and entry["status"] in ("accepted", "unchanged")
        ):
            parent = row["parent_key"]
            if parent in deviations:
                issues.append("Only one deviation per inspection can be active.")
            deviations.add(parent)
            if parent in changed:
                reviews.add(row.get("usage_id"))
        if entry["status"] != "accepted":
            continue
        previous_entry = previous.get(row["source_key"])
        previous_row = previous_entry["normalized"] if previous_entry else None
        if previous_row and previous_row["kind"] == "deviation" and entry["tombstone"]:
            reviews.add(previous_row.get("usage_id"))
            continue
        if previous_row and inspection_reason(previous_row, as_of):
            if entry["tombstone"] or identity(row) != identity(previous_row):
                issues.append("A held inspection cannot move to another scope or disappear.")
                continue
            if not inspection_reason(row, as_of):
                reviews.add(row.get("usage_id"))
        if row["kind"] == "deviation" and not entry["tombstone"]:
            reviews.add(row.get("usage_id"))
    if None in reviews:
        issues.append("Closing a lot hold requires a scoped quality authority.")
        reviews.remove(None)
    return sorted(reviews)


async def authorization(session, ctx, usage_id):
    member, role, writable = await principal(session, ctx.org_id, ctx.user_id)
    if member.org_role != "admin" or role == "superadmin" or not writable:
        raise HTTPException(403, "A current organization administrator is required")
    grants = (await permitted(session, ctx, usage_id=usage_id)).get(usage_id, {})
    need = ("read", "write", "quality")
    if not all(action in grants for action in need):
        raise HTTPException(403, "Quality authority required to close a hold")
    return {"reviewer": ctx.user_id, "grants": [grants[action].id for action in need]}


async def review_current(session, ctx, usage_id, review):
    if not review:
        return True
    actor = ctx.model_copy(update={"user_id": review["reviewer"], "api_key_id": 0, "is_superadmin": False})
    try:
        return review == await authorization(session, actor, usage_id)
    except HTTPException as exc:
        if exc.status_code not in (403, 404):
            raise
        return False


def quality_holds(rows, instant, *, authorized):
    """A reviewed exception covers just one parent, only inside its effective window."""
    covered = set()
    if authorized:
        covered = {r["parent_key"] for r in rows if r["kind"] == "deviation" and effective(r, instant)}
    held = []
    for row in rows:
        reason = inspection_reason(row, instant)
        if reason is None:
            continue
        if effective(row, instant) and (
            row["source_key"] in covered or row["kind"] == "deviation" and row["parent_key"] in covered
        ):
            continue
        held.append({**identity(row), "reason": reason})
    return held
