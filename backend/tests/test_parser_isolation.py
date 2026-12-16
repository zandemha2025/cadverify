"""Check a real spawned reader with synthetic input and a local socket probe."""
from __future__ import annotations

import asyncio
import os
from pathlib import Path
import socket
import time

import pytest

from src.parsers import parse_pool


def _observe(data, suffix, idx, report):
    import resource
    import tempfile

    parse_pool._report_start(report)
    folder = tempfile.gettempdir()
    if Path(folder).name.startswith("cad-reader-"):
        marker = Path(folder, "untrusted-" + data.decode())
        marker.write_bytes(b"synthetic")
    try:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
        blocked = False
    except PermissionError:
        blocked = True
    if idx:
        time.sleep(30)
    return {"blocked": blocked, "clean": "PARSER_CANARY" not in os.environ and "DATABASE_URL" not in os.environ,
            "scratch": folder, "cap": resource.getrlimit(resource.RLIMIT_FSIZE)[0],
            "uid": os.geteuid(), "pid": os.getpid()}


@pytest.mark.asyncio
async def test_private_reader_denies_network_and_cleans_after_stop(monkeypatch, tmp_path):
    monkeypatch.setenv("PARSER_CANARY", "synthetic credential")
    monkeypatch.setenv("ENTERPRISE_RESTRICTED", "1")
    monkeypatch.setattr("tempfile.tempdir", str(tmp_path))
    result = await parse_pool._run_rung_killable(b"fixture", ".stl", 0, 5, worker=_observe)
    assert result["pid"] != os.getpid() and result["uid"] != 0
    assert result["blocked"] and result["clean"]
    assert 0 < result["cap"] <= 512 * 1024 * 1024
    assert not Path(result["scratch"]).exists()
    pending = asyncio.create_task(parse_pool._run_rung_killable(b"abort", ".stl", 1, 30, worker=_observe))
    try:
        for _ in range(240):
            if list(tmp_path.rglob("untrusted-abort")):
                break
            await asyncio.sleep(.05)
        else:
            pytest.fail("worker did not reach the cancellation point")
    finally:
        pending.cancel()
        with pytest.raises(asyncio.CancelledError):
            await pending
    assert not list(tmp_path.rglob("untrusted-abort"))


@pytest.mark.asyncio
@pytest.mark.skipif(not os.environ.get("DATABASE_URL", "").startswith("postgresql"), reason="requires PostgreSQL")
async def test_restricted_stl_and_step_parse_real_mesh(monkeypatch):
    import trimesh
    from src.api import routes
    from src.services.tenant_workload import tenant_scope

    monkeypatch.setenv("ENTERPRISE_RESTRICTED", "1")
    monkeypatch.setenv("PARSE_PROCESS_POOL_DISABLED", "1")
    monkeypatch.setenv("MESH_PARSE_CACHE_DISABLED", "1")
    monkeypatch.setattr(routes, "parse_stl_from_bytes", lambda *args: pytest.fail("STL entered API process"))
    monkeypatch.setattr(routes, "step_to_trimesh_from_bytes", lambda *args: pytest.fail("STEP entered API process"))
    stl = trimesh.creation.box(extents=[10, 10, 10]).export(file_type="stl")
    with tenant_scope(os.urandom(16).hex()):
        mesh, _ = await routes._parse_mesh_async(stl, "part.stl")
        assert mesh.is_watertight and len(mesh.faces) == 12
        path = Path(__file__).parent / "assets/cube.step"
        mesh, _ = await routes._parse_mesh_async(path.read_bytes(), "part.step")
        assert mesh.is_watertight and len(mesh.faces) > 0
