"""Refuse stale browser intent after a different tab changes the active account or organization."""
from fastapi import HTTPException, Request


def changed() -> HTTPException:
    return HTTPException(
        409,
        detail={"code": "workspace_changed",
                "message": "Your workspace changed. Reopen Home and check your account before continuing."},
        headers={"Cache-Control": "no-store", "X-ScaleCAD-Workspace-Changed": "1"},
    )


def require_expected(request: Request | None, name: str, actual: str | None) -> None:
    # Older clients may omit a hint. A supplied value can only reject an
    # otherwise authorized request. Never resolve a user or tenant from it.
    if request is None:
        return
    headers = getattr(request, "headers", None)
    if headers is not None and name in headers:
        if actual is None or headers.getlist(name) != [actual]:
            raise changed()


def check_account(request: Request, user_id: int, cookie_name: str) -> None:
    require_expected(request, "x-scalecad-account-id", str(user_id))
    headers = getattr(request, "headers", None)
    if headers is None or "cookie" not in headers:
        return
    # A host-only login and a shared-domain login can arrive in either order.
    sessions = {
        value.strip()
        for header in headers.getlist("cookie")
        for field in header.split(";")
        for name, sep, value in [field.partition("=")]
        if sep and name.strip() == cookie_name
    }
    if len(sessions) > 1:
        raise changed()
