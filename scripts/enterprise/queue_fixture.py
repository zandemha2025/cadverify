"""Grow one newly registered synthetic use to a fixed queue. No service credentials are needed."""

import asyncio
import os
import sys
from urllib.parse import urlsplit

from sqlalchemy import insert, select
from ulid import ULID


async def populate(actor, usage):
    if not os.environ.get("E2E_ARTIFACT_DIR") or not all(
        urlsplit(os.environ[k]).hostname in ("localhost", "127.0.0.1", "::1")
        for k in ("APP_URL", "API_URL", "DATABASE_URL")
    ):
        raise SystemExit("Only a disposable loopback stack is supported")
    from src.db.engine import dispose_engine, get_session_factory
    from src.db.models import User
    from src.db.usages import PartUsage, UsageGrant, UsageRequirements

    try:
        async with get_session_factory()() as db, db.begin():
            owner = await db.get(User, actor)
            if not owner or not owner.email.startswith("owner-") or not owner.email.endswith("@example.test"):
                raise ValueError("Expected a new synthetic owner")
            org = owner.current_org_id
            first = (await db.scalars(select(PartUsage).filter_by(org_id=org))).one()
            if first.id != usage or first.owner != actor or first.version != 1 or first.occurrence != "007A":
                raise ValueError("Unexpected source use")
            start = {"org_id": org, "usage_id": usage}
            req = (await db.scalars(select(UsageRequirements).filter_by(**start))).one()
            source = (
                await db.scalars(select(UsageGrant).filter_by(**start, user_id=actor, action="read"))
            ).one()
            ids = [str(ULID()) for _ in range(999)]
            await db.execute(
                insert(PartUsage),
                [
                    {
                        "org_id": org,
                        "id": uid,
                        "mesh_hash": first.mesh_hash,
                        "design_id": first.design_id,
                        "representation": first.representation,
                        "program": first.program,
                        "site": first.site,
                        "occurrence": f"Gauge {i:04d}",
                        "duty": first.duty,
                        "variant": ("Größenanpassung", "測定具", "وحدة القياس")[i % 3],
                        "owner": actor,
                        "version": 1,
                        "active": True,
                    }
                    for i, uid in enumerate(ids, 1)
                ],
            )
            await db.execute(
                insert(UsageRequirements),
                [
                    {
                        "org_id": org,
                        "usage_id": uid,
                        "version": 1,
                        "document": req.document,
                        "digest": req.digest,
                        "author": actor,
                    }
                    for uid in ids
                ],
            )
            await db.execute(
                insert(UsageGrant),
                [
                    {
                        "org_id": org,
                        "usage_id": uid,
                        "user_id": actor,
                        "membership_id": source.membership_id,
                        "api_key_id": 0,
                        "action": action,
                        "grantor": actor,
                        "policy_version": source.policy_version,
                        "reason": "Queue timing fixture",
                        "valid_from": source.valid_from,
                    }
                    for uid in ids
                    for action in ("read", "write", "admin")
                ],
            )
    finally:
        await dispose_engine()


if __name__ == "__main__":
    asyncio.run(populate(int(sys.argv[1]), sys.argv[2]))
