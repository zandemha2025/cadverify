"""A repeated isolated parser exit must stay distinct from queue pressure."""

import multiprocessing
import os
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path

import pytest
from src.parsers import parse_pool

CUBE = Path(__file__).parents[1] / "src" / "parsers" / "fixtures" / "prewarm-cube.step"
pytestmark = pytest.mark.asyncio


async def test_repeated_exit_cannot_be_hidden_by_a_later_busy_rung(monkeypatch):
    async def broken(*args, **kwargs):
        raise BrokenProcessPool("test exit")

    async def retry(_, suffix, idx, *args, **kwargs):
        if idx < 2:
            raise BrokenProcessPool("test exit")
        raise parse_pool._RungStarved(idx, started=False)

    monkeypatch.setattr(parse_pool, "_rung0_via_pool", broken)
    monkeypatch.setattr(parse_pool, "_run_rung_killable", retry)
    with pytest.raises(ValueError) as failure:
        await parse_pool.submit_async(b"fixture", ".step")
    assert type(failure.value).__name__ == "ParseWorkerFailure"
    assert "worker" in str(failure.value).lower()


def _exit_worker(data, suffix, idx, report):
    if multiprocessing.current_process().name == "MainProcess":
        raise AssertionError("Only an isolated worker can be stopped")
    from src.parsers import parse_trace

    parse_pool._report_start(report)
    with parse_trace.worker(report):
        parse_trace.stage("tessellation")
        os._exit(23)


async def test_real_worker_exit_then_known_good_submission(monkeypatch):
    from src.parsers import parse_trace, step_mesher

    parse_pool.shutdown()
    parse_pool.startup()
    try:
        with monkeypatch.context() as changed:
            changed.setattr(parse_pool, "_rung_worker", _exit_worker)
            changed.setattr(step_mesher, "_MESH_RUNGS", step_mesher._MESH_RUNGS[:2])
            with parse_trace.capture() as broken, pytest.raises(parse_pool.ParseWorkerFailure):
                await parse_pool.submit_async(b"fault", ".step")
        assert len(broken) == 3 and all(row["outcome"] == "native_exit" for row in broken)
        assert all(row["stages"][-1]["stage"] == "tessellation" for row in broken)
        with parse_trace.capture() as recovered:
            mesh = await parse_pool.submit_async(CUBE.read_bytes(), ".step")
        assert mesh.is_watertight and list(mesh.extents) == pytest.approx([20, 15, 10])
        assert recovered[-1]["outcome"] == "ok"
        stages = [row["stage"] for row in recovered[-1]["stages"]]
        assert stages.index("native_read") < stages.index("tessellation") < stages.index("finalization")
    finally:
        parse_pool.shutdown()
