"""Pause and resume a synthetic upload's local worker while its signed browser tab stays open."""

import asyncio
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

from sqlalchemy import select


async def exercise(actor: int, mesh: str, action: str) -> dict:
    if (
        not os.getenv("E2E_ARTIFACT_DIR")
        or not all(
            urlsplit(os.getenv(key, "")).hostname in ("localhost", "127.0.0.1", "::1")
            for key in ("APP_URL", "API_URL", "DATABASE_URL")
        )
        or os.getenv("OBJECT_STORE_BACKEND", "local") != "local"
        or not re.fullmatch("[a-f0-9]{64}", mesh)
        or action not in {"interrupt", "resume"}
    ):
        raise SystemExit("Expected an isolated loopback lab and synthetic upload")
    base = Path(os.environ["TMPDIR"]).resolve(strict=True)
    if (
        Path(os.environ["OBJECT_STORE_LOCAL_ROOT"]).resolve(strict=True)
        != base / "objects"
    ):
        raise SystemExit("Use the workspace lab's private object directory")

    from src.db.engine import dispose_engine, get_session_factory
    from src.db.models import DataDeletion, Membership, User
    from src.services import data_deletion_service as deletion
    from src.services.source_artifact_service import read_source_artifact

    store = deletion._store("meshes")
    key = f"{mesh}.bin"
    try:
        async with get_session_factory()() as db:
            owner = await db.get(User, actor)
            if not owner or not re.fullmatch(
                r"owner-[0-9a-f]{12}@example\.test", owner.email
            ):
                raise ValueError("Expected a fresh synthetic owner")
            org = owner.current_org_id
            role = await db.scalar(
                select(Membership.org_role).filter_by(user_id=actor, org_id=org)
            )
            if role != "admin":
                raise ValueError("Synthetic owner is no longer an administrator")
            if action == "interrupt":
                data, _ = await read_source_artifact(org, mesh)
                if (
                    not data.startswith(b"ScaleCAD retention fixture ")
                    or hashlib.sha256(data).hexdigest() != mesh
                ):
                    raise ValueError("Expected the trial's unique synthetic STL")
                store.put(key, data)
                receipt = await deletion.delete_part(
                    db, org_id=org, mesh_hash=mesh, user_id=actor, org_role=role
                )
            else:
                receipt = (
                    await db.scalars(
                        select(DataDeletion).filter_by(
                            scope="part",
                            target=mesh,
                            org_id=org,
                            requested_by=actor,
                            status="removing_files",
                        )
                    )
                ).one()
                if not store.get(key).startswith(b"ScaleCAD retention fixture "):
                    raise ValueError("Unexpected cached mesh")
            receipt_id = receipt.ulid

        run_step = deletion._run_step_sync

        def fail_mesh_once(tenant, step):
            if action == "interrupt" and step.get("store") == "meshes":
                raise OSError("Synthetic storage interruption")
            return run_step(tenant, step)

        with patch.object(deletion, "_run_step_sync", fail_mesh_once):
            row = await deletion.process(receipt_id, force=True)
        if row is None:
            raise ValueError("Fixture worker did not own the receipt")
        return {
            "receipt": row.ulid,
            "state": deletion.serialize_receipt(row)["files"]["state"],
            "mesh": hashlib.sha256(store.get(key)).hexdigest()
            if store.exists(key)
            else None,
        }
    finally:
        await dispose_engine()


if __name__ == "__main__":
    print(json.dumps(asyncio.run(exercise(int(sys.argv[1]), sys.argv[2], sys.argv[3]))))
