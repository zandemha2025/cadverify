#!/usr/bin/env python3
"""Enforce a pyright error-count ratchet so the typecheck gate can be blocking.

Context (F-ARCH-7 CI audit): `pyright src/ --pythonversion 3.12 --pythonpath
<active-ci-python>` reported a real, pre-existing 230 errors across
~55 files when this gate was added (the release branch typed them all away in
October 2026, so the baseline is now 0) (Trimesh's
`Geometry` vs `Trimesh` union typing, optional GPU deps like torch/pyrender
that are deliberately absent from requirements.txt, gmsh/OCP/cadquery
possibly-unbound patterns from optional-import guards, and None-safety gaps
in the costing module). Flipping the CI step straight to blocking would turn
every PR red for pre-existing debt unrelated to the change being reviewed —
that is worse than the `continue-on-error: true` it replaces, because a
gate nobody can pass gets bypassed or ignored.

Instead this makes the gate real without lying about the debt: fail CI only
when the error count *regresses* past the checked-in baseline. Fixing errors
and lowering PYRIGHT_BASELINE_FILE in the same PR is how the baseline ratchets
down toward zero over time; introducing new errors that push the count above
baseline fails the build.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

BASELINE_FILE = Path(__file__).parent / "pyright_baseline.txt"
BACKEND = Path(__file__).resolve().parents[2]
PRIVATE_TEXT = re.compile(
    r"::|secret|password|passwd|token|bearer|credential|api[_ -]?key|"
    r"authorization|private[_ -]?key|[a-z0-9_-]{40,}",
    re.IGNORECASE,
)


def load_baseline() -> int:
    text = BASELINE_FILE.read_text(encoding="utf-8").strip()
    return int(text)


def _read_report(path: Path) -> tuple[int, list[dict]]:
    report = json.loads(path.read_text(encoding="utf-8"))
    summary = report["summary"]
    count = summary["errorCount"]
    files = summary["filesAnalyzed"]
    if type(count) is not int or count < 0 or type(files) is not int or files < 1:
        raise ValueError
    rows = report.get("generalDiagnostics", [])
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError
    errors = [row for row in rows if row.get("severity") == "error"]
    if len(errors) > count:
        raise ValueError
    return count, errors


def _location(row: dict) -> str | None:
    name, span = row.get("file"), row.get("range")
    if not isinstance(name, str) or not isinstance(span, dict):
        return None
    try:
        relative = (BACKEND / name).relative_to(BACKEND).as_posix()
    except ValueError:
        return None
    if len(relative) > 240 or not re.fullmatch(r"src/(?:\w+/)*\w+\.pyi?", relative, re.ASCII):
        return None
    source = BACKEND / relative
    if not source.is_file() or source.resolve() != source:
        return None
    start = span.get("start")
    if not isinstance(start, dict):
        return None
    line, column = start.get("line"), start.get("character")
    if not all(type(n) is int and 0 <= n < 2**31 for n in (line, column)):
        return None
    return f"{relative}:{line + 1}:{column + 1}"


def _print_errors(errors: list[dict]) -> None:
    for row in errors[:20]:
        location = _location(row)
        if not location:
            continue
        rule = row.get("rule")
        if not isinstance(rule, str) or not re.fullmatch(r"report[A-Z][a-zA-Z0-9]{0,70}", rule):
            rule = "pyright"
        # Keep one bounded line. Pyright can quote source literals and workflow commands.
        text = row.get("message")
        line = text.partition("\n")[0].strip() if isinstance(text, str) else ""
        line = re.sub(r"Literal\[.*\]", "Literal[...]", line)
        if not re.fullmatch(r'[a-zA-Z0-9_ .,"():\[\]|<>?~*+-]{1,240}', line) or PRIVATE_TEXT.search(line):
            line = "Diagnostic withheld"
        print(f"{location} [{rule}] {line}")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: check_pyright_baseline.py <pyright-outputjson-file>")
        return 2

    try:
        error_count, errors = _read_report(Path(argv[1]))
    except (OSError, ValueError, KeyError, TypeError):
        print("FAIL: Missing or invalid Pyright report.")
        return 2
    baseline = load_baseline()

    print(f"pyright: {error_count} error(s) (baseline: {baseline})")

    if error_count > baseline:
        _print_errors(errors)
        print(
            f"FAIL: pyright error count regressed ({error_count} > {baseline}). "
            "Fix the new error(s) or, if intentional, explain why in the PR — "
            "do not bump the baseline just to silence this."
        )
        return 1

    if error_count < baseline:
        print(
            f"NOTE: pyright error count improved ({error_count} < {baseline}). "
            f"Consider lowering {BASELINE_FILE.name} to {error_count} in this PR "
            "to lock in the fix."
        )

    print("pyright-baseline-check OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
