"""Unit tests for scripts/ci/check_pyright_baseline.py.

The pyright typecheck CI step is a regression ratchet (see that script's
docstring for why): it must fail when the error count exceeds the checked-in
baseline, pass (with a note) when the count improves, and pass silently when
unchanged. These tests exercise `main()` directly against synthetic
`pyright --outputjson`-shaped reports so the ratchet logic is covered without
needing pyright installed.
"""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

_SCRIPT_PATH = (
    Path(__file__).parent.parent / "scripts" / "ci" / "check_pyright_baseline.py"
)


def _load_module():
    assert _SCRIPT_PATH.exists(), f"script not found: {_SCRIPT_PATH}"
    spec = importlib.util.spec_from_file_location("check_pyright_baseline", _SCRIPT_PATH)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture
def mod():
    return _load_module()


def _write_report(tmp_path: Path, error_count: object, diagnostics=()) -> Path:
    report = tmp_path / "pyright-report.json"
    report.write_text(
        json.dumps(
            {
                "generalDiagnostics": diagnostics,
                "summary": {
                    "filesAnalyzed": 167,
                    "errorCount": error_count,
                    "warningCount": 3,
                    "informationCount": 0,
                    "timeInSec": 1.0,
                }
            }
        ),
        encoding="utf-8",
    )
    return report


def test_load_baseline_reads_real_baseline_file(mod):
    # The checked-in baseline must parse as a plain int (no trailing prose).
    baseline = mod.load_baseline()
    assert isinstance(baseline, int)
    assert baseline >= 0


def test_pass_when_count_equals_baseline(mod, tmp_path, monkeypatch):
    monkeypatch.setattr(mod, "load_baseline", lambda: 127)
    report = _write_report(tmp_path, 127)
    assert mod.main(["check_pyright_baseline.py", str(report)]) == 0


def test_pass_when_count_improves(mod, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(mod, "load_baseline", lambda: 127)
    report = _write_report(tmp_path, 100)
    rc = mod.main(["check_pyright_baseline.py", str(report)])
    assert rc == 0
    assert "improved" in capsys.readouterr().out


def test_fail_when_count_regresses(mod, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(mod, "load_baseline", lambda: 127)
    report = _write_report(tmp_path, 128)
    rc = mod.main(["check_pyright_baseline.py", str(report)])
    assert rc == 1
    assert "regressed" in capsys.readouterr().out


def test_usage_error_on_missing_arg(mod):
    assert mod.main(["check_pyright_baseline.py"]) == 2


def _error(**overrides):
    return {
        "severity": "error",
        "file": str(_SCRIPT_PATH.parents[2] / "src" / "__init__.py"),
        "range": {"start": {"line": 8, "character": 3}},
        "rule": "reportArgumentType",
        "message": 'Argument of type "str" cannot be assigned to parameter "count" of type "int"',
        **overrides,
    }


def test_regression_shows_one_based_source_locations_and_error_details(mod, tmp_path, capsys):
    diagnostics = [
        _error(),
        _error(file="src/__init__.py", rule=None, message="Expected expression"),
        _error(severity="warning", message="A warning"),
    ]
    report = _write_report(tmp_path, 2, diagnostics)
    assert mod.main(["check_pyright_baseline.py", str(report)]) == 1
    output = capsys.readouterr().out
    assert 'src/__init__.py:9:4 [reportArgumentType] Argument of type "str"' in output
    assert "src/__init__.py:9:4 [pyright] Expected expression" in output
    assert "A warning" not in output
    assert str(_SCRIPT_PATH.parents[2]) not in output


def test_regression_keeps_unsafe_input_out_of_ci_logs(mod, tmp_path, capsys):
    diagnostics = [
        _error(file="/elsewhere/src/hidden.py", message="hidden"),
        _error(file="src/../hidden.py", message="hidden"),
        _error(file="src/::error::hidden.py"),
        _error(file="src/hidden_file_that_does_not_exist.py"),
        _error(rule="##[warning]hidden", message="::add-mask::hidden"),
        _error(message="Expected expression\n::error::hidden"),
        _error(message="Cannot open /private/hidden"),
        _error(message='Type "Literal[\'hidden\']" is incompatible with "str"'),
        _error(message="API_KEY=hidden"),
        _error(message="Bearer hidden"),
        _error(message="\x1b[31mhidden"),
        _error(range={"start": {"line": -1, "character": "hidden"}}),
    ]
    report = _write_report(tmp_path, len(diagnostics), diagnostics)
    assert mod.main(["check_pyright_baseline.py", str(report)]) == 1
    output = capsys.readouterr().out
    assert "src/__init__.py:9:4 [reportArgumentType] Expected expression" in output
    assert 'Type "Literal[...]" is incompatible with "str"' in output
    assert all(word not in output for word in ("hidden", "##[", "::", "/private", "API_KEY"))


@pytest.mark.parametrize("count", [None, False, -1, 0.5, "0"])
def test_invalid_summary_fails_closed(mod, tmp_path, capsys, count):
    report = _write_report(tmp_path, count)
    assert mod.main(["check_pyright_baseline.py", str(report)]) == 2
    assert "OK" not in capsys.readouterr().out


@pytest.mark.parametrize(
    "raw",
    [
        "hidden",
        "{}",
        '{"summary":{"errorCount":0}}',
        '{"summary":{"errorCount":0,"filesAnalyzed":0}}',
        '{"summary":{"errorCount":0,"filesAnalyzed":1},"generalDiagnostics":[{"severity":"error"}]}',
    ],
)
def test_incomplete_or_inconsistent_report_cannot_pass(mod, tmp_path, capsys, raw):
    report = tmp_path / "hidden.json"
    report.write_text(raw)
    assert mod.main(["check_pyright_baseline.py", str(report)]) == 2
    output = capsys.readouterr().out
    assert "OK" not in output and "hidden" not in output
