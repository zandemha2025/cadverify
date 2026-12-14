"""Require the HTTP test to catch a missing draft guard in a throwaway copy."""

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

TEST = "tests/test_rfq_release_pg.py::test_draft_and_live_review_gate_every_supplier_download"


def check(scratch: Path) -> None:
    if not (
        re.fullmatch(r"/tmp/scalecad-verify\.[A-Za-z0-9]+", str(scratch))
        and (scratch / "db/postmaster.pid").is_file()
        and os.environ.get("DATABASE_URL") == f"postgresql+asyncpg://proof@/postgres?host={scratch}"
        and os.environ.get("SOURCE_ARTIFACT_BLOB_DIR") == str(scratch / "blobs")
    ):
        raise SystemExit("The draft control requires the disposable database from verify.sh")
    control = scratch / "control"
    control.mkdir()
    for name in ("src", "tests", "data"):
        shutil.copytree(name, control / name, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    shutil.copy("pyproject.toml", control)
    source = control / "src/services/supplier_links.py"
    text = source.read_text()
    guard = "    await rfq.require_release(session, pkg)\n"
    if text.count(guard) != 1 or guard not in text.split("async def create_package_link(", 1)[1].split("\nasync def ", 1)[0]:
        raise SystemExit("Locate the draft link guard before running this control")
    source.write_text(text.replace(guard, ""))
    result = subprocess.run(
        [sys.executable, "-B", "-m", "pytest", "-q", "--tb=short", "-p", "no:cacheprovider", "--color=no", TEST],
        cwd=control, capture_output=True, text=True, timeout=120,
    )
    if result.returncode != 1 or not all(fragment in result.stdout for fragment in (
        "200 == 409", "1 failed", "FAILED " + TEST, 'draft + "/share"',
    )):
        raise SystemExit(f"The control did not reproduce an unapproved link (pytest exit {result.returncode})")
    print("Draft link guard removed in a copy. The HTTP test rejected 200 instead of 409.")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
