"""Prepare two historical receipts through the upload API in the disposable browser lab."""
from __future__ import annotations

import asyncio
import base64
import json
import os
from pathlib import Path
from urllib.parse import urlsplit


def fixture() -> dict:
    if not all(urlsplit(os.getenv(key, "")).hostname == "127.0.0.1"
               for key in ("APP_URL", "API_URL", "DATABASE_URL")):
        raise SystemExit("Use a disposable loopback lab.")
    if os.getenv("CONTROLS_VAULT_FIXTURE") != "1" or not os.getenv("E2E_ARTIFACT_DIR"):
        raise SystemExit("Start the location journey with workspace_lab.py.")
    path = Path(os.environ["LOCATION_FIXTURE_FILE"])
    if path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o077:
        raise SystemExit("Use the private temporary file from the lab.")
    old = json.loads(path.read_text())
    if (old["org"] != os.environ["CONTROLS_FIXTURE_ORG"] or old["region"] != "fixture-east"
            or old["version"] != "v1" or len(base64.b64decode(old["key"], validate=True)) != 32):
        raise SystemExit("The lab fixture and requested workspace differ.")
    return old


def token() -> str:
    return base64.b64encode(os.urandom(32)).decode()


async def seed() -> None:
    previous = fixture()
    os.environ.update(DEPLOYMENT_DATA_REGION=previous["region"], RATE_LIMIT_DISABLED="1",
                      DASHBOARD_SESSION_SECRET=token(), API_KEY_PEPPER=token())
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import select
    from src.api import tenant_controls
    from src.auth.dashboard_session import COOKIE_NAME, sign
    from src.auth.rate_limit import limiter
    from src.db.engine import dispose_engine, get_session_factory
    from src.db.models import User
    from src.db.tenant_controls import ControlledObject, TenantPolicy
    from src.services.tenant_ingress import TenantIngress

    org = previous["org"]
    root = "/api/v1/tenant-controls"
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(tenant_controls.router, prefix=root)
    app.add_middleware(TenantIngress)
    try:
        async with get_session_factory()() as db:
            policy = await db.get(TenantPolicy, org)
            if not policy or policy.version != 2 or policy.profile["mode"] != "restricted":
                raise SystemExit("Set up the isolated lab policy first.")
            owner = await db.get(User, policy.profile["legal_owner_id"])
            if not owner or owner.current_org_id != org or not owner.email_lower.endswith("@example.test"):
                raise SystemExit("Use the synthetic workshop owner.")
            if await db.scalar(select(ControlledObject.id).where(ControlledObject.org_id == org).limit(1)):
                raise SystemExit("Start with an empty lab.")
            cookie = sign(owner.id, session_version=owner.session_version)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                               cookies={COOKIE_NAME: cookie}) as client:
            for name, version, key, data in (
                ("offline", "retired", token(), b"Offline demo shelf"),
                ("stand", previous["version"], previous["key"], "Workshop stand · 台座".encode()),
            ):
                os.environ["TENANT_KEYRING_JSON"] = json.dumps({org: {
                    "region": previous["region"], "current": version, "keys": {version: key},
                }})
                result = await client.post(root + "/objects", content=data,
                                           params={"expected_version": 2, "command_id": name})
                if result.status_code != 201:
                    raise SystemExit(f"Local receipt setup failed with HTTP {result.status_code}.")
    finally:
        await dispose_engine()


if __name__ == "__main__":
    asyncio.run(seed())
