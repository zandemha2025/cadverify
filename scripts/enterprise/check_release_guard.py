"""Disable one release check at a time in a fresh copy and require the expected HTTP failure."""

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

DRAFT = "tests/test_rfq_release_pg.py::test_draft_and_live_review_gate_every_supplier_download"
TERMS = "tests/test_rfq_release_pg.py::test_only_the_signed_supplier_order_can_leave_the_workspace"
FILES = "tests/test_rfq_packages_api.py::test_create_list_detail_and_download_rfq_package[held_during_build]"


def rejected(control: Path, source: Path, guard: str, bypass: str, test: str, assertion: str) -> None:
    original = source.read_text()
    if original.count(guard) != 1:
        raise SystemExit(f"Locate the release check in {source.name} before running {test}")
    source.write_text(original.replace(guard, bypass))
    try:
        result = subprocess.run(
            [sys.executable, "-B", "-m", "pytest", "-q", "--tb=short", "-p", "no:cacheprovider", "--color=no", test],
            cwd=control, capture_output=True, text=True, timeout=120,
        )
    finally:
        source.write_text(original)
    if result.returncode != 1 or not all(fragment in result.stdout for fragment in (
        "200 == 409", "1 failed", "FAILED " + test, assertion,
    )):
        raise SystemExit(f"{test} missed the incorrect release (pytest exit {result.returncode})")
    print(f"{test} rejected 200 instead of 409 with the check removed.")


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
    rejected(control, source, guard, "", DRAFT, 'draft + "/share"')
    rejected(control, control / "src/services/rfq_package_service.py",
             'return outcome != "supplier" or supplier_basis_matches(basis, quantity, price)',
             "return True", TERMS, 'wrong + "/share"')
    render = "    zip_bytes = await svc.build_zip(session, package)\n"
    rejected(control, control / "src/api/rfq_packages.py",
             render + "    package = await svc.get_package(session, package_id, user.user_id)\n"
                      "    await svc.require_release(session, package)\n",
             render, FILES, "download.status_code == 409")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
