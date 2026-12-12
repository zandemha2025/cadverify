"""Opt-in parser telemetry. Worker sidecars contain stage names and resource counters only."""

import json
import sys
import time
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

_events: ContextVar[list | None] = ContextVar("parse_events", default=None)
_path: ContextVar[str | None] = ContextVar("parse_stages", default=None)


@contextmanager
def capture():
    events = []
    token = _events.set(events)
    try:
        yield events
    finally:
        _events.reset(token)


def report_name(name):
    return name + ".trace" if _events.get() is not None else name


@contextmanager
def worker(report):
    enabled = report and report.endswith(".trace")
    token = _path.set(report + ".stages" if enabled else None)
    try:
        stage("representation")
        yield
        stage("return")
    finally:
        _path.reset(token)


def stage(name):
    path = _path.get()
    if not path:
        return
    import resource

    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    record = {
        "stage": name,
        "clock": time.monotonic(),
        "peak_bytes": peak if sys.platform == "darwin" else peak * 1024,
    }
    try:
        with open(path, "a", encoding="ascii") as output:
            output.write(json.dumps(record) + "\n")
    except OSError:
        return


def record(report, idx, started, outcome, processes):
    events = _events.get()
    if events is None:
        return
    path = Path(report + ".stages")
    stages = []
    try:
        for line in path.read_text(encoding="ascii").splitlines():
            item = json.loads(line)
            item["elapsed_s"] = round(item.pop("clock") - started, 5)
            stages.append(item)
    except (OSError, ValueError, KeyError):
        pass
    finally:
        path.unlink(missing_ok=True)
    events.append(
        {
            "rung": idx,
            "outcome": outcome,
            "stages": stages,
            "exit_codes": [p.exitcode for p in processes if p.exitcode is not None],
            "elapsed_s": round(time.monotonic() - started, 5),
        }
    )
