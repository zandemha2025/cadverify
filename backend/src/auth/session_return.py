"""Check callback cookie scope before issuing a new session or two-step challenge."""
from __future__ import annotations

import re
from urllib.parse import urlsplit

from fastapi import Request
from fastapi.responses import PlainTextResponse

from src.auth.dashboard_session import session_cookie_domain
from src.config.public_urls import dashboard_origin


def reaches_workspace(request: Request) -> bool:
    """A callback may only use the operator's configured session boundary.

    A host-only cookie on a separate API host would leave the previous
    dashboard identity in place. Do not infer a shared parent from a URL.
    """
    try:
        target = urlsplit(dashboard_origin())
        source = request.url.hostname
        destination = target.hostname
    except ValueError:
        return False
    if not source or not destination or target.username is not None or target.password is not None:
        return False
    if target.scheme != "https" and not (target.scheme == "http" and destination in {"localhost", "127.0.0.1", "::1"}):
        return False
    scope = session_cookie_domain()
    if scope is None:
        return source == destination
    domain = scope.lower().removeprefix(".")
    if not re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}", domain):
        return False
    return all(host == domain or host.endswith("." + domain) for host in (source, destination))


def unavailable() -> PlainTextResponse:
    return PlainTextResponse(
        "Sign-in couldn’t open your workspace. The sign-in address and workspace address "
        "aren’t configured to share this session. Close this tab and contact your administrator. "
        "Check which account is open before uploading any files.",
        status_code=503,
        headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
    )
