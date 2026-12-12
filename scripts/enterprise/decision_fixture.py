"""Make roles for an isolated local browser run. Keep credentials in the parent process."""
import asyncio
import base64
import json
import os
import secrets
import sys
from urllib.parse import urlsplit

from sqlalchemy import text
from ulid import ULID


async def seed(second_organization=False):
    if not all(urlsplit(os.getenv(key, "")).hostname in ("127.0.0.1", "localhost", "::1")
               for key in ("APP_URL", "API_URL", "DATABASE_URL")) or not os.getenv("E2E_ARTIFACT_DIR"):
        raise SystemExit("Use a disposable loopback stack and set E2E_ARTIFACT_DIR.")
    from src.auth.hashing import hash_password
    from src.db.engine import dispose_engine, get_session_factory
    from tests.part_type_cases import welded_frame
    from tests.test_pressure_screen import _tube_mesh

    users = {}
    # Only the vault exercise needs a tenant-specific key provisioned before
    # the API process starts. Other journeys keep their own random company.
    company = (
        str(ULID.from_str(os.environ["CONTROLS_FIXTURE_ORG"]))
        if os.getenv("CONTROLS_VAULT_FIXTURE") == "1"
        else str(ULID())
    )
    label = "Practice" if os.getenv("LOCAL_PRACTICE") == "1" else "Workshop"
    roles = {
        "owner": "admin", "engineering": "member", "quality": "member", "purchasing": "member",
        "editor": "member", "deputy": "admin", "viewer": "viewer",
        "supplier": "admin", "another": "admin", "outside": "admin",
    }
    try:
        async with get_session_factory()() as db, db.begin():
            for name, role in roles.items():
                external = name in ("supplier", "another", "outside")
                org = str(ULID()) if external else company
                if name == "owner" or external:
                    await db.execute(text("INSERT INTO organizations (id,name,slug,created_at) "
                                          "VALUES (:org,:name,:slug,now())"),
                                     dict(org=org, name=f"{label} · {name}", slug="sc-"+org.lower()))
                email = f"{name}-{secrets.token_hex(6)}@example.test"
                password = secrets.token_urlsafe(24)
                uid = await db.scalar(text(
                    "INSERT INTO users (email,email_lower,full_name,role,auth_provider,password_hash,"
                    "current_org_id,is_active,session_version,plan) "
                    "VALUES (:email,:email,:label,'analyst','password',:password_hash,:org,true,0,'pilot') "
                    "RETURNING id"), dict(email=email, label="Proof "+name,
                                          password_hash=hash_password(password), org=org))
                await db.execute(text("INSERT INTO memberships (id,org_id,user_id,org_role,created_at) "
                                      "VALUES (:id,:org,:user,:role,now())"),
                                 dict(id=str(ULID()),org=org,user=uid,role=role))
                users[name] = dict(email=email,password=password,id=uid)
            if second_organization:
                alternate = str(ULID())
                await db.execute(
                    text("INSERT INTO organizations (id,name,slug,created_at) "
                         "VALUES (:org,'Other workshop',:slug,now())"),
                    dict(org=alternate, slug="sc-" + alternate.lower()),
                )
                await db.execute(
                    text("INSERT INTO memberships (id,org_id,user_id,org_role,created_at) "
                         "VALUES (:id,:org,:user,'admin',now())"),
                    dict(id=str(ULID()), org=alternate, user=users["owner"]["id"]),
                )
        tube = _tube_mesh(100, 80, 40).export(file_type="stl")
        return {"users": users, "tube": base64.b64encode(tube).decode(),
                "frame": base64.b64encode(welded_frame()).decode()}
    finally:
        await dispose_engine()


if __name__ == "__main__":
    if sys.stdout.isatty():
        raise SystemExit("Run decision-browser.mjs to consume the disposable credentials in memory.")
    print(json.dumps(asyncio.run(seed(second_organization="--second-organization" in sys.argv))))
