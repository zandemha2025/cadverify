"""Offline controls for part ownership, worker completion and upload cleanup."""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy import select
from sqlalchemy.dialects import postgresql
from ulid import ULID

from src.db.models import DirectUpload, Job
from src.services import data_deletion_service as deletion
from src.services import direct_upload_service as uploads


def test_selected_checks_include_worker_result_and_repaired_destination_only_in_this_org():
    # Exercise the actual PostgreSQL predicate on synthetic rows. SQLite 3.38+
    # supports the same ->> extraction for these JSON strings and nulls.
    part = "a" * 64
    sibling = "b" * 64
    rows = deletion.PartRows(
        "A", part, [part], [], kept_copies=[], lineage_steps=[], analyses=[SimpleNamespace(id=12)]
    )
    stmt = select(Job.id).where(deletion._stored_checks_stmt(rows).whereclause).order_by(Job.id)
    query = str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE TABLE jobs(id,org_id,job_type,analysis_id,params_json,result_json)")
        for number, (org, kind, analysis, params, result) in enumerate([
            ("A", "stored_check", None, {"filename": "private.step"}, {"mesh_hash": part}),
            ("A", "stored_check", None, {"source": "link"}, {"mesh_hash": part}),
            ("A", "stored_check", None, {"mesh_hash": part}, None),
            ("A", "stored_check", None, {"mesh_hash": sibling}, {"open_hash": part}),
            ("A", "stored_check", 12, {}, {}),
            ("B", "stored_check", None, {}, {"mesh_hash": part}),
            ("A", "stored_check", None, {}, {"mesh_hash": sibling}),
            ("A", "reconstruction", None, {}, {"mesh_hash": part}),
            ("A", "stored_check", None, {"filename": "private.step"}, {}),
        ]):
            db.execute("INSERT INTO jobs VALUES (?,?,?,?,?,?)",
                       (number, org, kind, analysis, json.dumps(params), json.dumps(result)))
        assert db.execute(query).fetchall() == [(0,), (1,), (2,), (3,), (4,)]


def test_only_live_checks_hold_the_delete():
    now = datetime.now(timezone.utc)
    old = now - timedelta(hours=1)
    row = Job(user_id=1, status="running", started_at=old, result_json={"heartbeat_at": now.isoformat()})
    rows = deletion.PartRows("A", "a" * 64, ["a" * 64], [], kept_copies=[], lineage_steps=[], checks=[row])
    assert rows.has_records()
    assert not deletion._deletable_by(rows, 2, "member")[0]
    assert deletion._has_running_check(rows)
    row.result_json = {"heartbeat_at": old.isoformat()}
    assert not deletion._has_running_check(rows)
    row.started_at = now
    row.result_json = {}
    for status in ("failed", "done", "queued"):
        row.status = status
        assert not deletion._has_running_check(rows)


@pytest.mark.asyncio
async def test_retirement_requires_the_exact_org_upload_and_purpose_after_attachment():
    rows = deletion.PartRows("A", "a" * 64, ["a" * 64], [], kept_copies=[], lineage_steps=[])
    rows.checks = [
        SimpleNamespace(upload_id="file", source=None), SimpleNamespace(upload_id="link", source="link"),
        SimpleNamespace(upload_id="wrong", source="kept"), SimpleNamespace(upload_id="batch", source="upload"),
        SimpleNamespace(upload_id="new", source="upload"),
    ]
    session = SimpleNamespace(execute=AsyncMock(return_value=MagicMock()))
    await deletion._retire_check_uploads(session, rows)
    stmt = select(DirectUpload.ulid).where(session.execute.call_args.args[0].whereclause).order_by(DirectUpload.ulid)
    query = str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE TABLE direct_uploads(ulid,org_id,purpose,batch_id,status)")
        db.executemany("INSERT INTO direct_uploads VALUES (?,?,?,?,?)", [
            ("file", "A", "part", None, "consumed"), ("link", "A", "link", None, "failed"),
            ("file", "B", "part", None, "consumed"), ("link", "A", "part", None, "consumed"),
            ("wrong", "A", "part", None, "consumed"), ("file", "A", "part", 1, "consumed"),
            ("batch", "A", "batch_zip", None, "consumed"), ("new", "A", "part", None, "completed"),
            ("sibling", "A", "part", None, "consumed"),
        ])
        assert db.execute(query).fetchall() == [("file",), ("link",)]


@pytest.mark.asyncio
@pytest.mark.parametrize(("purpose", "status"), [
    ("part", "consumed"), ("part", "preparing"), ("link", "failed"),
])
async def test_deleting_a_check_retires_its_upload_even_after_cleanup_retry(purpose, status, monkeypatch):
    uid = str(ULID())
    filename = "private.STL.GZ"
    key = uploads._object_key("A", uid, purpose, filename)
    row = DirectUpload(
        ulid=uid, org_id="A", purpose=purpose, status=status, filename=filename,
        expected_size_bytes=777, expected_checksum_sha256="f" * 64, request_fingerprint="a" * 64,
        idempotency_key_hash="b" * 64, object_key=key, object_etag="old", multipart_upload_id="provider",
        error_message=filename,
    )
    uploads.redact_checked_part(row)
    assert row.filename != filename and row.expected_checksum_sha256 != "f" * 64
    assert row.error_message is None and row.object_etag is None
    assert row.status in ("consumed", "failed")
    assert row.storage_cleaned_at is None and row.expected_size_bytes == 777
    assert row.object_key == key and row.multipart_upload_id == "provider"
    assert row.idempotency_key_hash == "b" * 64
    uploads.validate_owned_object_key(row)

    # Neither a failed cleanup nor the original check's final status update
    # may make a retired upload discoverable or replayable.
    row.error_code = "DIRECT_UPLOAD_CLEANUP_PENDING"
    result = MagicMock()
    result.scalars.return_value.first.return_value = row
    session = SimpleNamespace(execute=AsyncMock(return_value=result))
    with pytest.raises(uploads.DirectUploadError) as missing:
        await uploads.get_status(session, user_id=1, upload_ulid=uid)
    assert missing.value.status_code == 404
    with pytest.raises(uploads.DirectUploadError) as replay:
        await uploads._idempotent_upload(session, org_id="A", idempotency_key_hash="b" * 64)
    assert replay.value.status_code == 410
    assert filename not in str(replay.value)

    store = MagicMock()
    monkeypatch.setattr(uploads, "_require_s3_store", lambda: store)
    monkeypatch.setattr("src.services.audit_service.emit_event", AsyncMock())
    candidates = MagicMock()
    candidates.scalars.return_value.all.return_value = [1]
    sweep = AsyncMock()
    sweep.execute.side_effect = [candidates, result]
    assert await uploads.sweep_expired_and_unclean_uploads(sweep) == 1
    assert row.storage_cleaned_at is not None
    if purpose == "link":
        store.delete.assert_not_called()
    else:
        store.delete.assert_called_once_with(key)
