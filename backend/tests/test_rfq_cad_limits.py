"""RFQ and record links must never deliver a different part or bypass the CAD cap."""
from __future__ import annotations

import hashlib
import io
import json
import zipfile
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException
from sqlalchemy.dialects import postgresql

from src.db.models import CostDecision, RfqPackage
from src.services import batch_service, share_links, supplier_links
from src.services import rfq_package_service as rfq
from src.services import source_artifact_service as sources

pytestmark = pytest.mark.asyncio

CAD = b"STEPDATA"


class _Store:
    """Size, bytes and reads are independent so a changed object is observable."""

    def __init__(self, key, data):
        self.key, self.data, self.size, self.reads = key, data, len(data), []

    def list_keys(self, prefix):
        return [self.key] if self.key.startswith(prefix) else []

    def stat(self, key):
        assert key == self.key
        return SimpleNamespace(size_bytes=self.size)

    def get(self, key):
        assert key == self.key
        self.reads.append(-1)
        return self.data

    def open(self, key):
        assert key == self.key
        reads = self.reads

        class Body(io.BytesIO):
            def read(self, size=-1):
                reads.append(size)
                return super().read(size)

        return Body(self.data)


@pytest.fixture
def file_case(monkeypatch):
    d = CostDecision(id=13, ulid="decision", org_id="buyer", user_id=12,
                     mesh_hash=hashlib.sha256(CAD).hexdigest(), filename="panel.step",
                     file_type="step", approval_status="approved", quantities=[2], result_json={})
    kept = _Store(sources.artifact_key(d.org_id, d.mesh_hash, ".step"), CAD)
    batch = _Store("run/panel.step", CAD)
    row = (SimpleNamespace(filename="panel.step"), SimpleNamespace(ulid="run"))
    result = MagicMock()
    result.first.return_value = row
    result.scalar_one_or_none.return_value = d
    result.scalars.return_value.all.return_value = [d]
    session = SimpleNamespace(
        execute=AsyncMock(return_value=result), scalar=AsyncMock(return_value=None),
        scalars=AsyncMock(return_value=[]),
    )
    monkeypatch.setattr(sources, "_store", lambda: kept)
    monkeypatch.setattr(batch_service, "_batch_store", lambda: batch)
    monkeypatch.setattr(rfq, "_cad_max_bytes", lambda: len(CAD))
    return session, d, kept, batch


async def test_no_consent_does_not_probe_storage_or_batches(file_case):
    session, d, kept, batch = file_case
    assert not rfq.RfqPackageOptions().include_raw_cad
    assert await rfq._raw_cad_payload(session, d, False) == (None, None, {"included": False, "reason": "not_requested"})
    session.execute.assert_not_awaited()
    share_links.open_link(d, 12, 3, "record")
    with pytest.raises(HTTPException) as blocked:
        await supplier_links.record_cad(session, "record")
    assert blocked.value.status_code == 404
    assert not kept.reads and not batch.reads


@pytest.mark.parametrize(("data", "reason"), [
    (CAD, None), (CAD + b"!", "too_large"), (b"OTHERSTP", "mismatch"), (b"", "mismatch"),
])
async def test_batch_fallback_binds_both_orgs_and_checks_bytes_in_preview_and_delivery(file_case, data, reason):
    session, d, kept, batch = file_case
    kept.key = ""
    batch.data, batch.size = data, len(data)
    for read in (False, True):
        name, body, meta = await rfq._raw_cad_payload(session, d, True, read=read)
        if reason:
            assert (name, body, meta.get("reason"), meta["included"]) == (None, None, reason, False)
        else:
            assert (name, body) == (d.filename, CAD if read else None)
            assert meta["included"] and meta["bytes"] == len(CAD)
            assert meta["source"] == "same_org_batch_zip_blob"
    stmt = session.execute.await_args.args[0]
    where = str(stmt.whereclause.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    for term in ("batch_items.org_id = 'buyer'", "batches.org_id = 'buyer'", "batch_items.cost_decision_id = 13",
                 "batches.input_mode = 'zip'", "batch_items.status = 'completed'"):
        assert term in where
    assert all(0 < n <= len(CAD) + 1 for n in batch.reads)


@pytest.mark.parametrize(("data", "size", "reason"), [
    (CAD, len(CAD), None), (CAD + b"X", len(CAD), "too_large"),
    (b"OTHERSTP", len(CAD), "mismatch"), (CAD, len(CAD) - 1, "mismatch"),
    (b"", len(CAD), "mismatch"), (CAD, len(CAD) + 1, "too_large"),
])
async def test_kept_download_rechecks_size_and_hash_for_package_and_single_record(file_case, data, size, reason):
    session, d, kept, batch = file_case
    kept.data, kept.size = data, size
    share_links.open_link(d, 12, 3, "record", shows={"include_cad": True})
    name, body, meta = await rfq._raw_cad_payload(session, d, True)
    if reason:
        assert (name, body, meta.get("reason"), meta["included"]) == (None, None, reason, False)
        with pytest.raises(HTTPException) as blocked:
            await supplier_links.record_cad(session, "record")
        assert blocked.value.status_code == 404
    else:
        assert (name, body) == (d.filename, CAD)
        assert await supplier_links.record_cad(session, "record") == (d.filename, CAD)
    assert not batch.reads and -1 not in kept.reads


async def test_storage_failure_does_not_claim_absence_or_substitute_a_batch_file(file_case, monkeypatch):
    session, d, kept, batch = file_case

    def outage(_prefix):
        raise OSError("private provider error")

    monkeypatch.setattr(kept, "list_keys", outage)
    for read in (False, True):
        name, payload, meta = await rfq._raw_cad_payload(session, d, True, read=read)
        assert (name, payload, meta.get("reason")) == (None, None, "unreadable")
        assert "private" not in str(meta)
    assert not batch.reads


@pytest.mark.parametrize(("state", "reason"), [
    ("kept", None), ("zip", None), ("oversize", "too_large"), ("changed", "mismatch"),
    ("offline", "unreadable"), ("missing", "not_kept"),
])
async def test_buyer_preview_and_build_show_the_same_availability(file_case, monkeypatch, state, reason):
    session, d, kept, batch = file_case
    monkeypatch.setattr(rfq, "_manifest_match", AsyncMock(return_value=None))
    monkeypatch.setattr(rfq, "_part_context", AsyncMock(return_value=None))
    monkeypatch.setattr(rfq, "_run_facts", AsyncMock(return_value={}))
    if state in ("zip", "oversize", "changed", "missing"):
        kept.key = ""
    if state == "oversize":
        batch.size += 1
    elif state == "changed":
        batch.data = b"OTHERSTP"
    elif state == "offline":
        kept.stat = MagicMock(side_effect=OSError("private failure"))
    elif state == "missing":
        session.execute.return_value.first.return_value = None
    buyer = SimpleNamespace(user_id=d.user_id)
    light, = await rfq.preview_items(session, buyer, [d.ulid], cad=False)
    assert light["cad_kept"] is None and light["cad_unavailable_reason"] is None
    assert not kept.reads and not batch.reads
    preview, = await rfq.preview_items(session, buyer, [d.ulid])
    assert preview["cad_kept"] is (reason is None)
    assert preview["cad_package_only"] is (state == "zip")
    assert preview["cad_unavailable_reason"] == reason
    assert preview["cad_too_large"] is (state == "oversize")
    item, warnings, (_, payload) = await rfq._decision_item(session, d, include_raw_cad=True)
    assert payload is None and item["raw_cad"]["included"] is (reason is None)
    assert item["raw_cad"].get("reason") == reason
    unavailable = [w for w in warnings if w["code"] == "raw_cad_unavailable"]
    assert bool(unavailable) is bool(reason)
    assert "private failure" not in str(warnings)
    if state != "missing":
        assert "has no copy" not in str(warnings)
    assert not kept.reads
    if state == "zip":
        # Legacy ZIP support is package-only. A single link cannot acquire it.
        share_links.open_link(d, d.user_id, 3, "record", shows={"include_cad": True})
        assert await supplier_links._cad_info(d) is None
        with pytest.raises(HTTPException) as denied:
            await supplier_links.record_cad(session, "record")
        assert denied.value.status_code == 404


@pytest.mark.parametrize("metadata", [{}, {"reason": None}, {"reason": ["unavailable"]}])
async def test_missing_cad_reason_still_gives_the_buyer_a_readable_warning(file_case, monkeypatch, metadata):
    session, decision, *_ = file_case
    monkeypatch.setattr(rfq, "_manifest_match", AsyncMock(return_value=None))
    monkeypatch.setattr(rfq, "_part_context", AsyncMock(return_value=None))
    monkeypatch.setattr(rfq, "_run_facts", AsyncMock(return_value={}))
    meta = {"included": False, **metadata}
    monkeypatch.setattr(rfq, "_raw_cad_payload", AsyncMock(return_value=(None, None, meta)))
    _, warnings, payload = await rfq._decision_item(session, decision, include_raw_cad=True)
    warning, = [w for w in warnings if w["code"] == "raw_cad_unavailable"]
    assert "could not read the file" in warning["message"]
    assert payload == (None, None)


@pytest.mark.parametrize("fault", ["digest", "advertised_size", "over_limit", "unreadable"])
async def test_stale_package_does_not_advertise_a_missing_file_in_its_actual_zip(file_case, monkeypatch, fault):
    session, d, kept, _batch = file_case
    raw = {"included": True, "filename": d.filename, "bytes": len(CAD)}
    if fault == "digest":
        kept.data = b"OTHERSTP"
    if fault == "advertised_size":
        raw["bytes"] -= 1
    if fault == "over_limit":
        kept.size += 1
    if fault == "unreadable":
        kept.open = MagicMock(side_effect=OSError("private provider error"))
    item = {"decision": {"id": d.ulid, "filename": d.filename}, "raw_cad": raw}
    pkg = RfqPackage(org_id=d.org_id, title="Quote", raw_cad_included=True, items_json=[item], metadata_json={})
    monkeypatch.setattr(rfq, "_live_decision", AsyncMock(return_value=d))
    monkeypatch.setattr(rfq, "_supplier_unit", AsyncMock(return_value="mm"))
    monkeypatch.setattr(rfq, "_supplier_brief_pdf", AsyncMock(return_value=b"brief"))
    monkeypatch.setattr(rfq.outbound, "org_names", AsyncMock(return_value=()))
    assert await rfq.part_cad(session, pkg, item) is None
    with zipfile.ZipFile(io.BytesIO(await rfq.build_zip(session, pkg))) as archive:
        assert not any(path.endswith(".step") for path in archive.namelist())
        notice = next(path for path in archive.namelist() if path.endswith("cad-not-included.txt"))
        assert b"no longer holds" not in archive.read(notice)
        assert b"private" not in archive.read(notice)
        assert json.loads(archive.read("package_manifest.json"))["parts"][0]["cad_file"] is None
        assert b"CAD: not in this package" in archive.read("supplier-brief.md")
        assert b"/panel.step" not in archive.read("line-items.csv")
    assert raw["included"] is True


async def test_shared_package_refreshes_metadata_without_changing_consent_or_skipping_release(file_case, monkeypatch):
    session, d, kept, _ = file_case
    raw = {"included": True, "filename": d.filename, "bytes": len(CAD)}
    item = {"decision": {"id": d.ulid, "filename": d.filename}, "raw_cad": raw}
    pkg = RfqPackage(org_id=d.org_id, title="Quote", raw_cad_included=True, items_json=[item], metadata_json={})
    share_links.open_link(pkg, d.user_id, 3, "package", shows={"include_cad": True})
    session.execute.return_value.scalar_one_or_none.return_value = pkg
    gate = AsyncMock()
    monkeypatch.setattr(rfq, "require_release", gate)
    monkeypatch.setattr(rfq, "_live_decision", AsyncMock(return_value=d))
    monkeypatch.setattr(rfq, "_supplier_unit", AsyncMock(return_value="mm"))
    monkeypatch.setattr(rfq.outbound, "org_names", AsyncMock(return_value=()))
    view = await supplier_links.package_view(session, "package")
    assert view["parts"][0]["cad"]["url"] == "/s/pkg/package/cad/1"
    assert not kept.reads
    assert await supplier_links.package_cad(session, "package", 1) == (d.filename, CAD)
    kept.size += 1
    view = await supplier_links.package_view(session, "package")
    assert view["parts"][0]["cad"] is None
    with pytest.raises(HTTPException) as blocked:
        await supplier_links.package_cad(session, "package", 1)
    assert blocked.value.status_code == 404
    # Two page reads, two checks around the successful read and one before the blocked read.
    assert gate.await_count == 5 and raw["included"] is True
    kept.size = len(CAD)
    pkg.metadata_json = {"raw_cad_requested": False}
    assert await rfq.part_cad(session, pkg, item) is None
    pkg.metadata_json = {}
    gate.side_effect = HTTPException(status_code=404)
    kept.reads.clear()
    with pytest.raises(HTTPException) as held:
        await supplier_links.package_cad(session, "package", 1)
    assert held.value.status_code == 404 and not kept.reads


async def test_unknown_length_storage_does_not_scan_unbounded_bytes(file_case, monkeypatch):
    session, d, kept, _ = file_case
    monkeypatch.setattr(kept, "stat", None)
    name, data, meta = await rfq._raw_cad_payload(session, d, True)
    assert not kept.reads
    assert (name, data, meta.get("reason")) == (None, None, "unreadable")
