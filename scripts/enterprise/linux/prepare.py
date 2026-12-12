"""Derive the reviewed, test-only ARM lock without changing the production lock."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parents[2] / "backend"
LOCK_SHA256 = "9a7caf05aacd9cd4e85993794eab0b65c7d0f1d92c4355acae351f2aafa9cef1"
GMSH = "gmsh-4.15.2-source.tgz"
GMSH_SHA256 = "be3f66f225d27ba9fa014f07e83169285da8a051b0e8ab7103d88066b39bdd3e"


def arm_lock(locked: str, wheels: list[dict[str, str]]) -> bytes:
    """Allow only reviewed wheel digests and the two documented platform exceptions."""
    additional = {row["name"]: row["sha256"] for row in wheels}
    if len(additional) != len(wheels):
        raise ValueError("Duplicate ARM wheel")
    result = []
    for line in locked.replace("\\\n", "").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        requirement = line.split(" ", 1)[0]
        if requirement in ("embreex==4.4.0", "gmsh==4.15.2"):
            line = line.replace(requirement, requirement + ' ; platform_machine != "aarch64"', 1)
        if requirement in additional:
            line += " --hash=sha256:" + additional.pop(requirement)
        result.append(line)
    payload = ("\n".join(result) + "\n").encode()
    if additional or hashlib.sha256(payload).hexdigest() != LOCK_SHA256:
        raise ValueError("Review the ARM wheel set and resulting digest against the current production lock")
    return payload


def reviewed() -> bytes:
    return arm_lock(
        (BACKEND / "requirements-prod.lock").read_text(),
        json.loads((HERE / "arm64-wheels.json").read_bytes()),
    )


def prepare(folder: Path, archive: Path):
    if folder.exists():
        raise ValueError("Choose a new build directory")
    payload = reviewed()
    source = archive.read_bytes()
    if hashlib.sha256(source).hexdigest() != GMSH_SHA256:
        raise ValueError("Gmsh source checksum mismatch")
    folder.mkdir(mode=0o700)
    (folder / GMSH).write_bytes(source)
    (folder / (GMSH + ".sha256")).write_text(f"{GMSH_SHA256}  {GMSH}\n")
    (folder / "native.lock").write_bytes(payload)
    (folder / "requirements-test.txt").write_bytes((BACKEND / "requirements-test.txt").read_bytes())
    (folder / "Dockerfile").write_bytes((HERE / "Dockerfile").read_bytes())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", type=Path)
    parser.add_argument("folder", type=Path, nargs="?")
    parser.add_argument("archive", type=Path, nargs="?")
    args = parser.parse_args()
    os.umask(0o077)
    if args.verify and not (args.folder or args.archive):
        if args.verify.read_bytes() != reviewed():
            parser.error("Rebuild the QA image for this revision")
    elif args.folder and args.archive and not args.verify:
        prepare(args.folder, args.archive)
    else:
        parser.error("Supply a new folder and the Gmsh source archive, or --verify LOCK")
