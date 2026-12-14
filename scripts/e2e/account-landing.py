"""Prepare an unsent link or read its account in the disposable conversion job.

The normal auth route owns consumption, account creation, auditing and sessions.
Only the Node parent receives fixture data, on a private pipe separate from logs.
"""
from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import socket
import sys
from pathlib import Path
from urllib.parse import urlsplit


def allowed(env, email: str) -> bool:
    run = f"ci-{env.get('GITHUB_RUN_ID')}-{env.get('GITHUB_RUN_ATTEMPT')}"
    db = urlsplit(env.get("DATABASE_URL", ""))
    return bool(
        env.get("GITHUB_ACTIONS") == "true"
        and env.get("NEXT_PUBLIC_UI_V4") == "1"
        and env.get("E2E_RUN_ID") == run
        and re.fullmatch(r"ci-[0-9]+-[0-9]+", run)
        and re.fullmatch(r"[0-9a-f]{40}", env.get("GITHUB_SHA", ""))
        and not any(env.get(k) for k in ("RENDER", "RELEASE", "RESEND_API_KEY"))
        and db.scheme == "postgresql" and db.hostname == "localhost"
        and db.port == 5432 and db.username == "cadverify" and db.password
        and db.path == "/cadverify" and not db.query and not db.fragment
        and env.get("REDIS_URL") == "redis://localhost:6379"
        and re.fullmatch(r"landing-[0-9a-f]{32}@example\.com", email)
        and len(base64.b64decode(env.get("MAGIC_LINK_SECRET", ""), validate=True)) == 32
    )


async def account(email: str):
    import asyncpg

    db = await asyncpg.connect(
        os.environ["DATABASE_URL"], timeout=5, command_timeout=5,
        server_settings={"default_transaction_read_only": "on"},
    )
    try:
        row = await db.fetchrow(
            """
            SELECT u.id::text AS "user",
                   u.is_active AND u.auth_provider = 'magic_link'
                       AND u.password_hash IS NULL AS passwordless,
                   (SELECT count(*) FROM api_keys WHERE user_id = u.id) AS keys,
                   count(*) FILTER (WHERE a.action = 'api_key.created') AS "keyEvents",
                   count(*) FILTER (WHERE a.action = 'user.provisioned') AS provisions,
                   count(*) FILTER (WHERE a.action = 'auth.login'
                     AND a.detail_json->>'auth_provider' = 'magic_link') AS logins
            FROM users u LEFT JOIN audit_log a ON a.user_id = u.id
            WHERE u.email_lower = $1 GROUP BY u.id
            """,
            email,
        )
        return dict(row) if row else None
    finally:
        await db.close()


async def fixture(request):
    email = request["email"]
    if not allowed(os.environ, email):
        raise ValueError
    before = await account(email)
    if request["action"] == "inspect":
        return before
    if request["action"] != "issue" or (before and not before["passwordless"]):
        raise ValueError
    if (before and before["user"]) != request["expectedUser"]:
        raise ValueError

    # Use the same signing and one-use rotation as /auth/magic/start. Never send.
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
    from src.auth import magic_link

    token = magic_link._mint(email)
    redis = magic_link._r()
    try:
        await magic_link._rotate_magic_token(
            redis, magic_link._active_token_key(email),
            magic_link._token_key(token, email), magic_link.magic_generation_key(email),
        )
    finally:
        await redis.aclose()
    return token


if __name__ == "__main__":
    try:
        # Node's extra stdio pipe is a Unix socket on the Linux runner. Refuse
        # standalone terminal or file output before touching Redis or Postgres.
        with socket.socket(fileno=3) as private:
            if private.family != socket.AF_UNIX or sys.stdin.isatty():
                raise ValueError
            result = asyncio.run(fixture(json.loads(sys.stdin.buffer.read(512))))
            private.sendall(json.dumps(result).encode())
    except Exception:
        sys.exit(1)
