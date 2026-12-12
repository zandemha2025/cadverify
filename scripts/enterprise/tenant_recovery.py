#!/usr/bin/env python3
"""Run the restore and incident drills against a new private PostgreSQL cluster.

Run with the backend Python and local PostgreSQL tools on PATH. The runner
never inherits application credentials, remote URLs, or a database target.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


@contextmanager
def database_lab(output: Path):
    output.mkdir(parents=True, exist_ok=True)
    for binary in ("initdb", "pg_ctl", "createdb", "pg_dump", "pg_restore", "psql", "shasum"):
        if not shutil.which(binary):
            raise SystemExit(f"Missing {binary}")
    with tempfile.TemporaryDirectory(prefix="sc-recovery-", dir="/tmp") as scratch:
        data = Path(scratch) / "pg"
        url = f"postgresql://drill@localhost/pilot?host={scratch}"
        env = dict(PATH=os.environ["PATH"], HOME=scratch, TMPDIR=scratch, LANG="en_US.UTF-8",
                   PYTHONPATH=os.pathsep.join([str(ROOT / "backend"), str(ROOT / "scripts/enterprise")]),
                   PYTHONDONTWRITEBYTECODE="1", DB_POOL="null", DATABASE_URL=url, ENTERPRISE_PROCESSORS="off",
                   API_KEY_PEPPER=secrets.token_hex(32), DASHBOARD_SESSION_SECRET=secrets.token_hex(32),
                   RATE_LIMIT_DISABLED="1", TENANT_RECOVERY_LAB=scratch,
                   E2E_ARTIFACT_DIR=str(output.resolve()), E2E_RUN_ID=secrets.token_hex(6),
                   OBJECT_STORE_BACKEND="local", OBJECT_STORE_LOCAL_ROOT=scratch + "/objects",
                   SOURCE_ARTIFACT_BLOB_DIR=scratch + "/sources", PDF_CACHE_DIR=scratch + "/pdf")
        if sys.platform == "darwin":
            env["DYLD_FALLBACK_LIBRARY_PATH"] = "/opt/homebrew/lib"
        if os.getenv("RECOVERY_PYTHON_LIBS"):
            env["PYTHONPATH"] += os.pathsep + os.environ["RECOVERY_PYTHON_LIBS"]

        def command(*args: str) -> None:
            subprocess.run(args, cwd=ROOT / "backend", env=env, check=True)

        command("initdb", "-U", "drill", "-A", "trust", "-E", "UTF8", "--locale=C", "-D", str(data))
        command("pg_ctl", "-D", str(data), "-l", scratch + "/pg.log", "-o", f"-k {scratch} -h ''", "-w", "start")
        try:
            command("createdb", "-U", "drill", "-h", scratch, "pilot")
            yield Path(scratch), env, command
        finally:
            command("pg_ctl", "-D", str(data), "-m", "fast", "-w", "stop")


def run(output: Path) -> None:
    with database_lab(output) as (_, _, command):
        command(sys.executable, "-m", "alembic", "upgrade", "head")
        command(sys.executable, "-m", "pytest", "-q", "--tb=short", "-p", "no:cacheprovider",
                str(ROOT / "scripts/enterprise/recovery_cases.py"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args().output)
