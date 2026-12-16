"""Retryable account-to-Notion sync; committed user rows are the durable queue."""
from __future__ import annotations

import logging
import asyncio
import os
import re
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from sqlalchemy import text

from src.db.engine import get_session_factory
from src.services.tenant_processors import UNRESTRICTED_ACCOUNT, destination_allowed

logger = logging.getLogger("cadverify.customer_sync")

_CAMPAIGN = ("utm_source", "utm_medium", "utm_campaign")
_LOCATION = ("country", "region", "city")
_PRIVATE_LABEL = re.compile(
    r"(?:^|[ _-])(?:bearer|password|secret|token|session|api[-_ ]?key|cv_live|phc|phx|sk|pk|ghp)(?:[ _-]|$)"
    r"|[a-z0-9]{24}|^[0-9a-f-]{32,}$",
    re.I | re.ASCII,
)


def profile_timezone(value: object) -> str:
    if not isinstance(value, str) or not value or len(value) > 80:
        return ""
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return ""
    return value


def attribution_label(value: object, *, location: bool = False) -> str:
    # Match campaign-attribution.ts, including the browser's UTF-16 length limit.
    if not isinstance(value, str) or len(value) > 100 or len(value) + sum(ord(c) > 0xFFFF for c in value) > 100:
        return ""
    label = value.strip()
    if not label or not label[0].isalnum() or _PRIVATE_LABEL.search(label):
        return ""
    # Place names may contain apostrophes and abbreviations such as St. John's.
    checked = label.replace(". ", " ") if location else label
    punctuation = " -'’" if location else " _-"
    return label if all(c.isalnum() or c in punctuation for c in checked) else ""


def _optional_fields(metadata: dict) -> dict:
    if metadata.get("analytics_consent") is not True:
        return {}
    return {
        key: clean for key in (*_CAMPAIGN, *_LOCATION)
        if (clean := attribution_label(metadata.get(key), location=key in _LOCATION))
    }


def profile_metadata(body) -> dict:
    if not destination_allowed("crm"):
        return {}
    fields = {"timezone": body.timezone} if body.timezone else {}
    if body.analytics_consent is True:
        fields.update(analytics_consent=True)
        fields.update({key: clean for key in _CAMPAIGN if (clean := attribution_label(getattr(body, key)))})
    return fields


def merge_profile(previous: object, body) -> dict:
    """Keep the first campaign together and erase optional fields on withdrawal."""
    previous = previous if isinstance(previous, dict) else {}
    independent = {k: v for k, v in previous.items() if k not in _LOCATION and not k.startswith("utm_")}
    incoming = profile_metadata(body)
    consent = incoming.get("analytics_consent") is True
    retained = _optional_fields(previous) if consent else {}
    # Only the first profile (including passwordless signup) may attach a
    # campaign. Replaying an old form after a new opt-in cannot bring it back.
    if "analytics_consent" in previous or any(key in previous for key in (*_CAMPAIGN, *_LOCATION)):
        for key in _CAMPAIGN:
            incoming.pop(key, None)
    return {**incoming, **independent, **retained, "analytics_consent": consent}


def notion_properties(user: dict) -> dict:
    metadata = user["signup_metadata"] if isinstance(user["signup_metadata"], dict) else {}
    # Old rows can predate consent checks. Empty rich_text also clears a previous CRM value.
    optional = _optional_fields(metadata)
    properties = {}
    for name, value in {
        "Account ID": f"scalecad-user-{user['id']}", "Auth provider": user["auth_provider"],
        "Timezone": profile_timezone(metadata.get("timezone")), "Source": optional.get("utm_source"),
        "Campaign": optional.get("utm_campaign"), "Country": optional.get("country"),
        "Region": optional.get("region"), "City": optional.get("city"),
    }.items():
        properties[name] = {"rich_text": [{"text": {"content": str(value)[:200]}}] if value else []}
    properties["Company"] = {"title": [{"text": {"content": user["full_name"] or user["email"]}}]}
    properties["Contact Person"] = {"rich_text": [{"text": {"content": user["full_name"]}}] if user["full_name"] else []}
    properties["Email"] = {"email": user["email"]}
    properties["Phone"] = {"phone_number": user["phone"] or None}
    for name, column in (("Joined at", "created_at"), ("Last seen", "last_seen_at")):
        value = user[column]
        properties[name] = {"date": {"start": value.isoformat()} if value else None}
    return properties


async def sync_notion_user(client: httpx.AsyncClient, user: dict, data_source: str) -> str:
    if not destination_allowed("crm"):
        raise PermissionError("Customer sync disabled")
    properties = notion_properties(user)
    page_id = user.get("notion_page_id")
    if not page_id:
        # An accepted create can lose its response. Recover by account ID before retrying.
        response = await client.post(f"/v1/data_sources/{data_source}/query", json={
            "filter": {"property": "Account ID", "rich_text": {"equals": f"scalecad-user-{user['id']}"}}, "page_size": 1,
        })
        response.raise_for_status()
        await asyncio.sleep(0.4)
        results = response.json().get("results", [])
        page_id = results[0]["id"] if results else None
    if page_id:
        page_id = str(UUID(page_id))
        # Keep a company name entered by sales after the individual lead was created.
        properties.pop("Company")
        response = await client.patch(f"/v1/pages/{page_id}", json={"properties": properties})
    else:
        response = await client.post("/v1/pages", json={
            "parent": {"type": "data_source_id", "data_source_id": data_source},
            "properties": {**properties, "Status": {"status": {"name": "New Lead"}}},
        })
    response.raise_for_status()
    await asyncio.sleep(0.4)
    return str(UUID(response.json()["id"]))


def _notion_client(token: str) -> httpx.AsyncClient:
    return httpx.AsyncClient(base_url="https://api.notion.com", timeout=10, headers={
        "Authorization": f"Bearer {token}", "Notion-Version": "2025-09-03",
    })


# What a deleted account's customer-list page keeps: its pseudonymous Account ID
# (so a retried deletion can find it again) and nothing that names the person.
def erased_properties() -> dict:
    blank = {"rich_text": []}
    return {
        "Company": {"title": [{"text": {"content": "Deleted account"}}]},
        "Contact Person": blank, "Email": {"email": None}, "Phone": {"phone_number": None},
        "Auth provider": blank, "Timezone": blank, "Source": blank, "Campaign": blank,
        "Country": blank, "Region": blank, "City": blank,
        "Joined at": {"date": None}, "Last seen": {"date": None},
    }


async def archive_notion_user(user_id: int, page_id: str | None) -> bool:
    """Erase a deleted account's customer-list page, then move it to Notion's trash.

    Notion's API can't delete a page outright, only move it to the trash
    (Notion keeps trashed pages 30 days by default before deleting them, and
    a workspace member can remove one from the trash sooner). So the page's
    personal fields are blanked first: the trashed copy keeps only the
    pseudonymous Account ID. Called by account deletion (a resumable step,
    retried until it succeeds). False when the CRM isn't configured here; True
    when the page is erased and in the trash, or there was none. Finds the page
    by its Account ID when the account never stored one (a lost create
    response).
    """
    token = os.getenv("NOTION_INTEGRATION_TOKEN", "").strip()
    data_source = os.getenv("NOTION_CRM_DATA_SOURCE_ID", "").strip()
    if not destination_allowed("crm") or not token or not data_source:
        return False
    data_source = str(UUID(data_source))
    async with _notion_client(token) as client:
        if not page_id:
            response = await client.post(f"/v1/data_sources/{data_source}/query", json={
                "filter": {"property": "Account ID", "rich_text": {"equals": f"scalecad-user-{int(user_id)}"}},
                "page_size": 1,
            })
            response.raise_for_status()
            results = response.json().get("results", [])
            if not results:
                return True
            page_id = results[0]["id"]
        path = f"/v1/pages/{UUID(str(page_id))}"
        response = await client.patch(path, json={"properties": erased_properties()})
        if response.status_code == 404:
            return True
        if response.status_code == 400 and "archived" in response.text.lower():
            # Already in the trash from an earlier attempt that couldn't erase it:
            # restore, erase, and trash it again below.
            restored = await client.patch(path, json={"in_trash": False})
            restored.raise_for_status()
            response = await client.patch(path, json={"properties": erased_properties()})
        response.raise_for_status()
        response = await client.patch(path, json={"in_trash": True})
        if response.status_code == 404:
            return True
        response.raise_for_status()
    return True


async def sync_customer_accounts(ctx: dict) -> None:
    token = os.getenv("NOTION_INTEGRATION_TOKEN", "").strip()
    data_source = os.getenv("NOTION_CRM_DATA_SOURCE_ID", "").strip()
    if not destination_allowed("crm") or not token or not data_source:
        return
    try:
        data_source = str(UUID(data_source))
    except ValueError:
        logger.error("Notion CRM data source configuration is invalid")
        return
    async with httpx.AsyncClient(base_url="https://api.notion.com", timeout=10, headers={
        "Authorization": f"Bearer {token}", "Notion-Version": "2025-09-03",
    }) as client:
        # One row per transaction: an HTTP timeout cannot roll back another lead's sync.
        for _ in range(10):
            async with get_session_factory()() as session:
                row = (await session.execute(text(
                    "SELECT id, email, full_name, phone, auth_provider, created_at, last_seen_at, "
                    "signup_metadata, notion_page_id FROM users "
                    "WHERE is_active AND crm_sync_after <= now() AND " + UNRESTRICTED_ACCOUNT +
                    "ORDER BY crm_sync_after, id LIMIT 1 FOR UPDATE SKIP LOCKED"
                ))).mappings().first()
                if row is None:
                    return
                try:
                    page_id = await sync_notion_user(client, dict(row), data_source)
                except (httpx.HTTPError, ValueError, KeyError, TypeError):
                    # Do not log provider bodies, headers, email, phone or tokens.
                    logger.warning("Notion CRM sync failed; retry scheduled")
                    await session.execute(text("UPDATE users SET crm_sync_after = now() + interval '5 minutes' WHERE id = :id"), {"id": row["id"]})
                    await session.commit()
                    return
                await session.execute(text(
                    "UPDATE users SET notion_page_id = :page, crm_sync_after = 'infinity'::timestamptz WHERE id = :id"
                ), {"id": row["id"], "page": page_id})
                await session.commit()
