"""Restore a stopped synthetic S11 workload into a second database_lab cluster."""
from __future__ import annotations

import hashlib
import re
import secrets
import shutil
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path

import release_quiescence as quiescence
from release_identity import WORKER_SCHEMA

_TREES = ("objects", "sources")
_HASHES = ("marker_sha256", "dump_sha256", "files_sha256")


def confirmed_drained(summary) -> bool:
    return (
        type(summary) is dict and summary.keys() == set(quiescence.COUNTS)
        and all(type(value) is int and value == 0 for value in summary.values())
    )


def assert_drained(sql, queue) -> dict[str, int]:
    """Sample the stopped lab. The caller keeps intake and writers paused."""
    settings = "\n".join(f"SET LOCAL {key} = '{value}';" for key, value in quiescence.DB_SETTINGS.items())
    statement = f"BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY;\n{settings}\n{quiescence.SQL};\nCOMMIT;"
    try:
        role = queue.info("replication").get("role")
        before = queue.zcard(quiescence.QUEUE)
        row = sql(statement)
        after = queue.zcard(quiescence.QUEUE)
    except Exception:
        raise ValueError("Private workload sample unavailable") from None

    # The private psql callback returns one unaligned row in the shared query's column order.
    fields = row.split("|") if isinstance(row, str) else []
    if (role != "master" or len(fields) != len(quiescence.PENDING) + 2 or fields[0] != WORKER_SCHEMA
            or not all(re.fullmatch(r"0|[1-9][0-9]{0,18}", value) for value in fields[1:])
            or not 0 <= time.time_ns() // 1_000_000 - int(fields[1]) <= 30_000):
        raise ValueError("Incomplete or stale workload sample")
    counts = dict(zip(quiescence.PENDING, map(int, fields[2:]), strict=True),
                  queue_before=before, queue_after=after)
    if not confirmed_drained(counts):
        raise ValueError("Release workload has not drained")
    return counts


@dataclass(frozen=True, repr=False)
class _Checkpoint:
    directory: Path
    cluster: str
    marker: str
    dump_sha256: str
    inventory: tuple[int, frozenset[str], str]


def _run(root, env, name, *args, statement=""):
    # Never pass ambient connection settings, credentials or subprocess output to CI.
    result = subprocess.run([name, "-h", str(root), "-U", "drill", "-d", "pilot", *args],
                            env={"PATH": env["PATH"], "LC_ALL": "C"}, input=statement, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=120)
    if result.returncode:
        raise ValueError(f"{name} failed in the private release drill")
    return result.stdout.strip()


def _sql(root, env, statement):
    return _run(root, env, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", statement=statement)


def _cluster(root, env):
    if (not re.fullmatch(r"/tmp/sc-recovery-[A-Za-z0-9_-]+", str(root))
            or root.is_symlink() or (root / "pg").is_symlink() or (root / "pg/PG_VERSION").is_symlink()
            or not (root / "pg/PG_VERSION").is_file() or (root / ".s.PGSQL.5432").is_symlink()
            or env.get("TENANT_RECOVERY_LAB") != str(root)
            or env.get("DATABASE_URL") != f"postgresql://drill@localhost/pilot?host={root}"
            or env.get("OBJECT_STORE_BACKEND") != "local"
            or env.get("OBJECT_STORE_LOCAL_ROOT") != str(root / "objects")
            or env.get("SOURCE_ARTIFACT_BLOB_DIR") != str(root / "sources")):
        raise ValueError("Expected the private release lab and its local stores")
    identifier = _sql(root, env, f"""
        SELECT system_identifier FROM pg_control_system()
        WHERE current_database() = 'pilot' AND current_user = 'drill' AND inet_server_addr() IS NULL
          AND current_setting('data_directory') = '{root}/pg'
    """)
    if not identifier.isdecimal():
        raise ValueError("Unexpected PostgreSQL cluster or connection")
    return identifier


def _digest(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError("Expected a regular checkpoint file")
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def _inventory(root):
    files = 0
    sources = set()
    digest = hashlib.sha256()
    originals = root / "objects/source-artifacts"
    for name in _TREES:
        base = root / name
        if base.is_symlink() or (base.exists() and not base.is_dir()):
            raise ValueError("Expected a local object directory")
        for path in sorted(base.rglob("*")):
            if path.is_symlink():
                raise ValueError("Unexpected link in checkpoint")
            if path.is_dir():
                continue
            relative = path.relative_to(root)
            content = _digest(path)
            digest.update(relative.as_posix().encode() + b"\0" + bytes.fromhex(content))
            files += 1
            if path.is_relative_to(originals) and path.stem == "source":
                if len(path.relative_to(originals).parts) != 3 or path.parent.name != content:
                    raise ValueError("Source artifact differs from its original digest")
                sources.add(f"{path.parent.parent.name}|{content}|{path.suffix}")
    if not sources:
        raise ValueError("Missing original source artifacts")
    return files, frozenset(sources), digest.hexdigest()


def require_originals(root: Path, org: str, reopened):
    """Rehash both stores after the writers stop. Only the configured store supplies originals."""
    _, sources, _ = _inventory(root)
    if sources != {f"{org}|{mesh}|.stl" for mesh in reopened}:
        raise ValueError("Stored originals differ from the reopened files")


def _copy(source, destination, expected):
    for name in _TREES:
        if (source / name).exists():
            shutil.copytree(source / name, destination / name, symlinks=True)
    if _inventory(destination) != expected:
        raise ValueError("Restored files differ from the checkpoint")


def _check_database(root, env, sources):
    if _sql(root, env, "SELECT version_num FROM public.alembic_version") != WORKER_SCHEMA:
        raise ValueError("Unexpected checkpoint schema")
    rows = _sql(root, env, """
        SELECT DISTINCT org_id, mesh_hash, lower(substring(filename FROM '[.][^.]+$'))
        FROM public.analyses
    """)
    if set(rows.splitlines()) != sources:
        raise ValueError("The saved sources differ from the persisted analyses")


def _check_marker(root, env, marker):
    if _sql(root, env, "SELECT count(*), min(marker) FROM public.s11_checkpoint") != "1|" + marker:
        raise ValueError("Missing or ambiguous database checkpoint")


def checkpoint(root: Path, env: dict) -> _Checkpoint:
    cluster = _cluster(root, env)
    inventory = _inventory(root)
    _check_database(root, env, inventory[1])
    folder = root / "checkpoint"
    folder.mkdir(mode=0o700)
    marker = secrets.token_hex(32)
    _sql(root, env, f"""
        CREATE TABLE public.s11_checkpoint (marker text PRIMARY KEY);
        INSERT INTO public.s11_checkpoint VALUES ('{marker}');
    """)
    _check_marker(root, env, marker)
    dump = folder / "pilot.dump"
    _run(root, env, "pg_dump", "--format=custom", "--no-owner", "--file", str(dump))
    _check_database(root, env, inventory[1])
    _copy(root, folder, inventory)
    return _Checkpoint(folder, cluster, marker, _digest(dump), inventory)


def restore(checkpoint: _Checkpoint, root: Path, env: dict) -> dict:
    cluster = _cluster(root, env)
    folder = checkpoint.directory
    if (root == folder.parent or cluster == checkpoint.cluster or folder.is_symlink()
            or any((root / t).exists() or (root / t).is_symlink() for t in _TREES)
            or _sql(root, env, "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace") != "0"):
        raise ValueError("Expected a distinct fresh release lab")
    dump = folder / "pilot.dump"
    if _digest(dump) != checkpoint.dump_sha256 or _inventory(folder) != checkpoint.inventory:
        raise ValueError("Private checkpoint changed before restore")
    _run(root, env, "pg_restore", "--exit-on-error", "--single-transaction", "--no-owner", str(dump))
    _check_marker(root, env, checkpoint.marker)
    _check_database(root, env, checkpoint.inventory[1])
    _copy(folder, root, checkpoint.inventory)
    files, sources, files_sha256 = checkpoint.inventory
    return dict(schema=WORKER_SCHEMA, marker_sha256=hashlib.sha256(checkpoint.marker.encode()).hexdigest(),
                dump_sha256=checkpoint.dump_sha256, files_sha256=files_sha256, files=files, sources=len(sources))


def verified(summary) -> bool:
    return (
        type(summary) is dict and summary.keys() == {"schema", "files", "sources", *_HASHES}
        and summary["schema"] == WORKER_SCHEMA
        and type(summary["files"]) is type(summary["sources"]) is int
        and 0 < summary["sources"] <= summary["files"]
        and all(isinstance(summary[k], str) and re.fullmatch("[0-9a-f]{64}", summary[k]) for k in _HASHES)
    )
