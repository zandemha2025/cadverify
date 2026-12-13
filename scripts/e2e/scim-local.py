"""Run the directory simulator and Chromium against a private PostgreSQL and Uvicorn fixture."""
from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[2]
HERE = ROOT / "scripts" / "e2e"


def token():
    return base64.b64encode(os.urandom(32)).decode()


async def run_fixture(out, env):
    import httpx
    import uvicorn
    from fastapi import FastAPI, Response
    from sqlalchemy import select
    from src.api import org_routes, scim
    from src.auth import dashboard_session, keys_api
    from src.auth.models import get_user_session_version
    from src.auth.rate_limit import limiter
    from src.db.engine import dispose_engine, get_session_factory
    from src.db.models import ApiKey, Membership, Organization, ScimIdentity, User
    from src.services.tenant_ingress import TenantIngress
    from ulid import ULID

    org = str(ULID())
    os.environ.update(SCIM_ENABLED="1", SSO_ORG_ID=org)
    app = FastAPI()
    app.state.limiter = limiter
    app.add_middleware(TenantIngress)
    app.include_router(org_routes.router, prefix="/api/v1/orgs")
    scim.mount_scim(app)
    async with get_session_factory()() as db:
        db.add(Organization(id=org, name="Workshop", slug="workshop"))
        await db.flush()
        email = "administrator@example.test"
        owner = User(email=email, email_lower=email, auth_provider="password", current_org_id=org)
        db.add(owner)
        await db.flush()
        uid = owner.id
        db.add(Membership(user_id=uid, org_id=org, org_role="admin"))
        await db.commit()

    async def issue(user, scope):
        issued = await keys_api.create_key(
            keys_api.CreateIn(name="Local directory", scope=scope, expires_in_days=30), Response(), user_id=user)
        return issued["secret"]

    admin_key = await issue(uid, "read_write")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        base = f"http://127.0.0.1:{sock.getsockname()[1]}"
        config = uvicorn.Config(app, lifespan="off", access_log=False, log_level="error", proxy_headers=False)
        server = uvicorn.Server(config)
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            async with asyncio.timeout(15):
                while not server.started:
                    if task.done():
                        await task
                        raise RuntimeError("Local directory fixture could not start")
                    await asyncio.sleep(0.02)

            await asyncio.to_thread(
                subprocess.run, ["node", HERE / "scim-idp-lifecycle.mjs"], check=True, timeout=60,
                env={**env, "CADVERIFY_API_URL": base, "CADVERIFY_SCIM_TOKEN": admin_key, "E2E_RUN_ID": "local"})
            protocol = json.loads((out / "scim-idp-lifecycle-local.json").read_text())
            providers = [row["provider"] for row in protocol["providers"]
                         if row["status"] == "PASS" and len(row["steps"]) == 5
                         and all(step["status"] == "PASS" for step in row["steps"])]
            if (protocol["status"] != "PASS" or providers != ["Okta-sim", "Entra-sim"]
                    or protocol.get("mode") != "simulated-directory" or protocol.get("vendorCertified") is not False):
                raise RuntimeError("Both local directory simulations must pass all five steps")
            simulated = {int(row["userId"]) for row in protocol["providers"]}
            async with get_session_factory()() as db:
                inactive = await db.scalars(select(ScimIdentity.user_id).where(
                    ScimIdentity.org_id == org, ScimIdentity.active.is_(False)))
                members = await db.scalars(select(Membership.user_id).where(Membership.org_id == org))
                if len(simulated) != 2 or set(inactive) != simulated or set(members) != {uid}:
                    raise RuntimeError("Expected two inactive directory accounts and only the administrator left")

            async with httpx.AsyncClient(base_url=base, trust_env=False) as client:
                created = await client.post("/scim/v2/Users", headers={"Authorization": "Bearer " + admin_key},
                                            json={"userName": "workshop@example.test", "active": True})
                created.raise_for_status()
                employee = int(created.json()["id"])
                key = await issue(employee, "read")
                now = int(time.time())
                name = dashboard_session.COOKIE_NAME
                cookies = [{"name": name, "value": dashboard_session.sign(employee, now - delta)} for delta in (1, 2)]
                await asyncio.to_thread(
                    subprocess.run, ["node", HERE / "scim-local-browser.mjs"], check=True, timeout=90, env=env,
                    input=json.dumps({"base": base, "cookies": cookies, "employee": employee,
                                      "adminKey": admin_key, "employeeKey": key, "org": org}).encode())
                sessions = json.loads((out / "sessions.json").read_text())
                results = [step["statuses"] for step in sessions["steps"]]
                if sessions["status"] != "PASS" or results != [[200] * 3] + [[401] * 3] * 3:
                    raise RuntimeError("Expected two browsers and a key to stay signed out after suspension")
                version = await get_user_session_version(employee)
                fresh = await client.get("/api/v1/orgs", cookies={
                    name: dashboard_session.sign(employee, session_version=version)})
                fresh.raise_for_status()
                async with get_session_factory()() as db:
                    revoked = await db.scalar(select(ApiKey.revoked_at).where(ApiKey.user_id == employee))
                if version != 1 or not revoked or fresh.json()["active_org_id"] != org:
                    raise RuntimeError("Expected one suspension, a revoked key and a fresh active session")
        finally:
            server.should_exit = True
            await task
            await dispose_engine()
    return {"providers": providers, "inactiveAccounts": len(simulated), "newSession": fresh.status_code,
            "oldKeyRevoked": True, "sessionVersion": version}


def run_service_tests(temp, out):
    report = Path(temp, "tests.xml")
    with (out / "services.log").open("w") as log:
        subprocess.run(
            [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "-q", "-s", "--tb=short",
             "--junitxml", report, "tests/test_identity_lifecycle_pg.py"],
            cwd=ROOT / "backend", check=True, timeout=180, stdout=log, stderr=subprocess.STDOUT)
    cases = ElementTree.parse(report).findall(".//testcase")
    if not cases or any(case.find("skipped") is not None for case in cases):
        raise RuntimeError("Expected a complete identity service run without skips")
    return len(cases)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--service-tests", action="store_true", help="Also run the targeted PostgreSQL tests")
    args = parser.parse_args()
    out = args.output.resolve()
    os.umask(0o077)
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        raise SystemExit("Choose a new evidence directory.")
    cache = "Library/Caches" if sys.platform == "darwin" else ".cache"
    browsers = os.getenv("PLAYWRIGHT_BROWSERS_PATH", str(Path.home() / cache / "ms-playwright"))
    sys.path.insert(0, str(ROOT / "backend"))
    with tempfile.TemporaryDirectory(prefix="scim-", dir="/tmp") as temp:
        pg = Path(temp, "db")
        env = {
            "PATH": os.environ["PATH"], "HOME": temp, "TMPDIR": temp, "PYTHONNOUSERSITE": "1",
            "LANG": "en_US.UTF-8" if sys.platform == "darwin" else "C.UTF-8",
            "E2E_ARTIFACT_DIR": str(out), "PLAYWRIGHT_BROWSERS_PATH": browsers,
        }
        os.environ.clear()
        os.environ.update(env, DATABASE_URL=f"postgresql://fixture@/postgres?host={temp}", DB_POOL="null",
                          DASHBOARD_SESSION_SECRET=token(), API_KEY_PEPPER=token(),
                          RATE_LIMIT_DISABLED="1", OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1")
        subprocess.run(["initdb", "-D", pg, "-U", "fixture", "-E", "UTF8", "-A", "trust", "--locale=C"],
                       env=env, check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["pg_ctl", "-D", pg, "-o", f"-k {temp} -h '' -c shared_buffers=32MB",
                        "-l", Path(temp, "server.log"), "-w", "start"], check=True, env=env)
        try:
            subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=ROOT / "backend", check=True)
            count = run_service_tests(temp, out) if args.service_tests else None
            result = asyncio.run(run_fixture(out, env))
            if count is not None:
                result["serviceTests"] = count
        finally:
            subprocess.run(["pg_ctl", "-D", pg, "-m", "fast", "-w", "stop"], env=env, check=True)
    (out / "result.json").write_text(json.dumps({"status": "PASS", **result}, indent=2) + "\n")


if __name__ == "__main__":
    main()
