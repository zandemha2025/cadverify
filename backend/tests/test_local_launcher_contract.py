"""Contracts for a writable, production-shaped local launcher."""
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_mac_launcher_reports_missing_worker_clock_before_local_setup(tmp_path):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    launcher = scripts / "run-local-app.sh"
    shutil.copyfile(ROOT / "scripts/run-local-app.sh", launcher)
    tools = tmp_path / "backend" / ".venv" / "bin"
    tools.mkdir(parents=True)
    for name, body in {
        "uname": "echo Darwin",
        "python": 'case "$*" in *parse_pool*) echo "CPU counter unavailable" >&2; exit 1;; esac',
        "lsof": "exit 1",
        "npm": "exit 1",
    }.items():
        command = tools / name
        command.write_text("#!/bin/sh\n" + body + "\n")
        command.chmod(0o700)

    run = subprocess.run(
        ["bash", str(launcher)],
        env={"PATH": f"{tools}:/bin:/usr/bin"},
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    assert run.returncode != 0
    assert "CPU counter unavailable" in run.stderr
    assert not (tmp_path / ".env.local-auth").exists()
    assert not (tmp_path / "data").exists()


def test_local_launcher_overrides_container_only_blob_path() -> None:
    launcher = (ROOT / "scripts/run-local-app.sh").read_text(encoding="utf-8")

    assert (
        'export OBJECT_STORE_LOCAL_ROOT="${OBJECT_STORE_LOCAL_ROOT:-$REPO_ROOT/data/local-blobs}"'
        in launcher
    )
    assert 'mkdir -p "$OBJECT_STORE_LOCAL_ROOT"' in launcher
    assert '[ -w "$OBJECT_STORE_LOCAL_ROOT" ]' in launcher
    assert (
        'export PDF_CACHE_DIR="${PDF_CACHE_DIR:-$REPO_ROOT/data/pdf-cache}"'
        in launcher
    )
    assert 'mkdir -p "$PDF_CACHE_DIR"' in launcher
    assert '[ -w "$PDF_CACHE_DIR" ]' in launcher


def test_local_launcher_gives_services_durable_log_sinks() -> None:
    launcher = (ROOT / "scripts/run-local-app.sh").read_text(encoding="utf-8")

    assert 'LOCAL_LOG_DIR="${LOCAL_LOG_DIR:-$REPO_ROOT/data/local-logs}"' in launcher
    assert 'mkdir -p "$LOCAL_LOG_DIR"' in launcher
    assert '>>"$BACKEND_LOG" 2>&1' in launcher
    assert '>>"$WORKER_LOG" 2>&1' in launcher
    assert '>>"$FRONTEND_LOG" 2>&1' in launcher
