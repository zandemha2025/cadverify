"""Independent HTTP and ARQ observations for the disposable release drill."""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import tarfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

PRIOR = "4a9ef22f54f3896e19dbc58ef4d6eb426bfcfab7"
PRIOR_WEB = "d2ba15496561051f390067171130d95a9e110e5b"
# Rehearsal only. Neither this pin nor a matching schema authorizes serving traffic.
RECOVERY = "78d2235c910d85576da65b3930016f536c946e05"
MIGRATIONS = "407523d2ffd5b2a85b5305c12a790672abc13412"
PRIOR_SCHEMA = "0065_draft_editor"
INTERMEDIATE_SCHEMA = "0071_workload"
WORKER_SCHEMA = "0076_release_monitor"


def rehearsal_web(release: str) -> str:
    return PRIOR_WEB if release == PRIOR else release


def worker_allowed(schema: str | None) -> bool:
    """The 0071 tenant tables alone cannot serve the candidate worker's startup schedule."""
    return schema == WORKER_SCHEMA


def sweep_ok(result, expected: int) -> bool:
    return (
        isinstance(result, dict)
        and result == {"checked": expected, "alerted": 0, "failed": 0}
        and all(type(value) is int for value in result.values())
    )


def archive_revision(path: Path) -> str:
    """Git supplies the commit in its tar header, independently of process environment."""
    with tarfile.open(path) as archive:
        revision = archive.pax_headers.get("comment", "")
    if not re.fullmatch("[a-f0-9]{40}", revision):
        raise ValueError("Archive lacks a complete Git commit")
    return revision


def _fingerprint(files):
    result = hashlib.sha256()
    for name, data in files:
        result.update(name.encode() + b"\0" + hashlib.sha256(data).digest())
    return result.hexdigest()


def worker_sources(backend: Path) -> str:
    files = sorted((backend / "src").rglob("*.py"))
    if backend / "src/jobs/worker.py" not in files:
        raise ValueError("Missing worker source")
    return _fingerprint((p.relative_to(backend).as_posix(), p.read_bytes()) for p in files)


async def release_probe(ctx, challenge):
    """Only registered for the rehearsal. This executes in the ARQ worker that handles the batch."""
    from src.jobs import worker

    backend = Path(worker.__file__).resolve().parents[2]
    return {
        "challenge": challenge,
        "pid": os.getpid(),
        "release": archive_revision(backend.parent / "backend.tar"),
        "source_sha256": await asyncio.to_thread(worker_sources, backend),
    }


def worker_receipt(answer, challenge, pid, manifest):
    if (
        not isinstance(answer, dict)
        or answer.get("challenge") != challenge
        or answer.get("pid") != pid
        or answer.get("release") != manifest["release"]
        or answer.get("source_sha256") != manifest["worker_source_sha256"]
    ):
        raise ValueError("Worker process, challenge or archived sources disagree")
    # No PID, Redis address, raw challenge or connection material in the retained evidence.
    return {
        "release": answer["release"],
        "source_sha256": answer["source_sha256"],
        "challenge_sha256": hashlib.sha256(challenge.encode()).hexdigest(),
        "process_matched": True,
    }


class _Scripts(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = set()

    def handle_starttag(self, tag, attrs):
        if tag != "script":
            return
        src = urlsplit(dict(attrs).get("src") or "")
        if not src.path.startswith("/_next/static/"):
            return
        path = unquote(src.path)
        if (
            src.scheme
            or src.netloc
            or any(part in (".", "..") for part in path.split("/"))
            or not re.fullmatch(r"/_next/static/[-A-Za-z0-9_./~\[\]()+]+\.js", path)
        ):
            raise ValueError("Unexpected Next asset location")
        self.paths.add(src.path)


def web_receipt(client, frontend: Path, release: str):
    page = client.get("/login")
    commit = page.headers.get("X-ProofShape-Build")
    if page.status_code != 200 or commit != release:
        raise ValueError("Web release header missing or incorrect")
    scripts = _Scripts()
    scripts.feed(page.text)
    scripts.close()
    if not scripts.paths:
        raise ValueError("Login page referenced no Next scripts")

    def verify(path):
        local = frontend / ".next" / unquote(path).removeprefix("/_next/")
        if not local.resolve().is_relative_to((frontend / ".next/static").resolve()):
            raise ValueError("Next asset outside build directory")
        response = client.get(path)
        if response.status_code != 200 or not response.content or local.read_bytes() != response.content:
            raise ValueError("Served JavaScript differs from the production build")
        return path, response.content

    return {
        "release": commit,
        "http": 200,
        "scripts": len(scripts.paths),
        "scripts_sha256": _fingerprint(verify(path) for path in sorted(scripts.paths)),
    }
