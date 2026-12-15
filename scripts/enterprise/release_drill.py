"""Rehearse an additive upgrade, a stopped worker, and a code rollback on disposable local services."""
from __future__ import annotations

import argparse
import asyncio
import csv
import json
import os
import secrets
import shutil
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from copy import copy
from functools import partial
from datetime import UTC, datetime, timedelta
from io import BytesIO, StringIO
from pathlib import Path
from typing import NamedTuple
from zipfile import ZipFile

import httpx
import redis
import release_checkpoint
import release_shares
from operations_drill import release_checks
from release_identity import (
    INTERMEDIATE_SCHEMA,
    MIGRATIONS,
    RECOVERY,
    PRIOR,
    PRIOR_SCHEMA,
    WORKER_SCHEMA,
    archive_revision,
    rehearsal_web,
    sweep_ok,
    web_receipt,
    worker_allowed,
    worker_receipt,
    worker_sources,
)
from release_policy import REQUIRED, ROLES, digest, load, release_ready, window
from tenant_recovery import ROOT, database_lab

BATCH = "/api/v1/batch"
CHECKPOINT_BOXES = {"prior_result": 14, "expanded_write": 18, "compatible_result": 15, "candidate_result": 16}
BOX_WIDTH = {**CHECKPOINT_BOXES, "rollback_write": 17, "restored_write": 19}
ORG = "01J00000000000000000000001"
# Keep the real startup hook and job handlers. Add a probe on this private queue only.
WORKER = """
import os
from arq.worker import run_worker
from src.jobs.worker import WorkerSettings
from release_identity import release_probe

WorkerSettings.functions = [*WorkerSettings.functions, release_probe]
if os.environ.get("RENDER_GIT_COMMIT"):
    from src.jobs.release_tasks import sweep_release_alerts

    # Preserve ARQ's actual schedule and retain the first result for inspection.
    task, = [job for job in WorkerSettings.cron_jobs if job.coroutine is sweep_release_alerts]
    if not task.run_at_startup:
        raise RuntimeError("Release sweep missing from startup")
    task.keep_result_s = 180
    WorkerSettings.functions.append(sweep_release_alerts)
WorkerSettings.health_check_interval = 1
WorkerSettings.poll_delay = 0.1
run_worker(WorkerSettings)
"""


def check(condition, issue):
    if not condition:
        raise RuntimeError(issue)


def wait(probe, issue, seconds=120):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        try:
            result = probe()
            if result:
                return result
        except (httpx.ConnectError, redis.ConnectionError):
            pass
        time.sleep(.15)
    raise RuntimeError(issue)


def wait_until_empty(queue, phase):
    """Let workers finish their scheduled jobs before a clean handoff.

    A single sample can precede the startup jobs scheduled by the first
    worker poll. Require continuous quiet over several polls. Never discard
    queued work to advance a rehearsal.
    """
    empty_since = None
    remaining = None

    def observe():
        nonlocal empty_since, remaining
        try:
            remaining = queue.zcard("arq:queue")
        except redis.ConnectionError:
            empty_since = None
            raise
        now = time.monotonic()
        if remaining != 0:
            empty_since = None
        elif empty_since is None:
            empty_since = now
        return empty_since is not None and now - empty_since >= 0.5

    try:
        wait(observe, "Queue did not drain")
    except RuntimeError as exc:
        raise RuntimeError(f"Queue did not drain before {phase} ({remaining} jobs remaining)") from exc


def port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


@contextmanager
def process(command, cwd, env):
    with (cwd / "process.log").open("ab") as log:
        proc = subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=log, start_new_session=True)
        try:
            yield proc
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(10)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


async def queued(url, name, *args):
    from arq.connections import RedisSettings, create_pool

    queue = await create_pool(RedisSettings.from_dsn(url), job_serializer=lambda v: json.dumps(v).encode(),
                              job_deserializer=json.loads)
    try:
        job = await queue.enqueue_job(name, *args)
        check(job is not None, "Worker probe was not queued")
        return await job.result(timeout=120, poll_delay=.15)
    finally:
        await queue.aclose()


def web_environment(env, sha, *, building):
    clean = {**{name: env[name] for name in ("PATH", "LANG", "HOME", "TMPDIR")},
             "NEXT_TELEMETRY_DISABLED": "1", "NEXT_PUBLIC_UI_V4": "1", "NEXT_PUBLIC_VERIFY_UI": "1",
             "API_BASE": "http://127.0.0.1:1", "ENTERPRISE_PROCESSORS": "off"}
    if building:
        clean["RENDER_GIT_COMMIT"] = sha
    else:
        # Challenge both web builds even when all prior service pins coincide.
        for key in ("PROOFSHAPE_BUILD_ID", "RENDER_GIT_COMMIT", "GITHUB_SHA", "NEXT_PUBLIC_BUILD_SHA"):
            clean[key] = PRIOR if sha != PRIOR else "0" * 40
    return clean


def source_trees(revision, web):
    return {
        "api_source_tree": git("rev-parse", revision + ":backend/src"),
        "migrations": git("rev-parse", revision + ":backend/alembic/versions"),
        "web_source_tree": git("rev-parse", web + ":frontend"),
        "web_app_tree": git("rev-parse", web + ":frontend/src"),
    }


def validate_sources(candidate):
    pins = (PRIOR, candidate, RECOVERY)
    check(all(re.fullmatch("[a-f0-9]{40}", pin) for pin in pins) and len(set(pins)) == 3,
          "Expected separate full release pins")
    git("merge-base", "--is-ancestor", RECOVERY, candidate)
    sources = [source_trees(pin, rehearsal_web(pin)) for pin in pins]
    check(all(t["migrations"] == MIGRATIONS for t in sources[1:]), "Review the migration tree before recovery")
    for key in ("api_source_tree", "web_app_tree"):
        check(len({t[key] for t in sources}) == len(pins), "Recovery needs distinct application sources")
    for path in ("backend/requirements-prod.lock", "frontend/package-lock.json"):
        check(git("rev-parse", candidate + ":" + path) == git("rev-parse", RECOVERY + ":" + path),
              "Recovery dependencies differ from the installed build")
    for revision in pins:
        git("diff", "--quiet", revision, "--", "backend/requirements-prod.lock")


class Release:
    def __init__(self, root, env, sha):
        self.sha = sha
        self.web_sha = rehearsal_web(sha)
        self.cwd = root / sha / "backend"
        self.cwd.parent.mkdir()
        self.extract("backend", sha, "backend/src", "backend/main.py", "backend/alembic",
                     "backend/alembic.ini", "backend/requirements-prod.lock", "backend/data")
        self.env = self.runtime(env)
        self.manifest = {"release": sha, "web_release": self.web_sha,
                         **source_trees(sha, self.web_sha),
                         "requirements_lock": digest((self.cwd / "requirements-prod.lock").read_bytes()),
                         "image_digests": None, "signed_build_provenance": None}

    def rebound(self, env):
        """Use the identical archived release with only the second lab's settings."""
        service = copy(self)
        service.env = self.runtime(env)
        return service

    def runtime(self, env):
        return dict(env, PROOFSHAPE_BUILD_ID=self.sha,
                    PYTHONPATH=os.pathsep.join(filter(None, [str(self.cwd), os.getenv("RECOVERY_PYTHON_LIBS")])))

    def extract(self, name, revision, *paths):
        archive = self.cwd.parent / (name + ".tar")
        git("archive", "--format=tar", "-o", str(archive), revision, *paths)
        check(archive_revision(archive) == revision, "Unexpected source archive revision")
        subprocess.run(["tar", "-xf", archive, "-C", self.cwd.parent], check=True)

    def build_web(self):
        self.extract("frontend", self.web_sha, "frontend")
        frontend = self.cwd.parent / "frontend"
        check(not any(p.name != ".env.example" for p in frontend.glob(".env*")), "Unexpected environment file")
        lock = frontend / "package-lock.json"
        current = ROOT / "frontend"
        dependencies = load(lock)["packages"]
        installed = load(current / "package-lock.json")["packages"]
        # The prior release lacks one direct development declaration but has the same resolved packages.
        dependencies.pop("")
        installed.pop("")
        env = web_environment(self.env, self.web_sha, building=True)
        check(dependencies == installed and (current / "node_modules/next/dist/bin/next").is_file(),
              "Install the reviewed frontend lock before starting the isolated exercise")
        shutil.copytree(current / "node_modules", frontend / "node_modules", symlinks=True)
        subprocess.run(["node", "node_modules/next/dist/bin/next", "build"],
                       env=env, cwd=frontend, timeout=1200, check=True)
        self.manifest.update(frontend_lock=digest(lock.read_bytes()),
                             web_build_sha256=digest((frontend / ".next/BUILD_ID").read_bytes()),
                             worker_source_sha256=worker_sources(self.cwd))

    @contextmanager
    def web(self, api):
        frontend = self.cwd.parent / "frontend"
        check(digest((frontend / ".next/BUILD_ID").read_bytes()) == self.manifest["web_build_sha256"],
              "Next build changed before startup")
        number = port()
        command = ["node", "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", str(number)]
        env = web_environment(self.env, self.web_sha, building=False)
        env["API_BASE"] = str(api.base_url)
        with process(command, frontend, env) as proc, httpx.Client(
                base_url=f"http://127.0.0.1:{number}", timeout=30, trust_env=False) as client:
            started = datetime.now(UTC).isoformat()

            def observe():
                check(proc.poll() is None, "Next exited during the release drill")
                return web_receipt(client, frontend, self.web_sha), started

            probe, _ = wait(observe, "Next did not serve its archived build")
            check(self.manifest.setdefault("web_probe", probe) == probe, "Restart changed the served web build")
            yield observe, client

    def python(self, *args):
        return subprocess.check_output([sys.executable, *args], cwd=self.cwd, env=self.env, text=True).strip()

    def upgrade(self, target="head"):
        heads = self.python("-m", "alembic", "heads").splitlines()
        check(len(heads) == 1, "A unique schema head is required")
        self.python("-m", "alembic", "upgrade", target)
        if target != "head":
            return target
        self.manifest["schema"] = heads[0].split()[0]
        return self.manifest["schema"]

    @contextmanager
    def api(self):
        number = port()
        command = [sys.executable, "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", str(number),
                   "--no-access-log"]
        with process(command, self.cwd, self.env) as proc, httpx.Client(
                base_url=f"http://127.0.0.1:{number}", timeout=30, trust_env=False) as client:
            wait(lambda: proc.poll() is not None or client.get("/health").json().get("build_id") == self.sha,
                 "API did not start")
            check(proc.poll() is None, "API exited at startup")
            name, value = json.loads(self.python("-c", "import json; from src.auth.dashboard_session import "
                                               "COOKIE_NAME, sign; print(json.dumps([COOKIE_NAME, sign(1)]))"))
            client.cookies.set(name, value)
            yield client

    @contextmanager
    def worker(self, *, simulate_outage=False):
        env = dict(self.env)
        env.pop("PROOFSHAPE_BUILD_ID")
        if simulate_outage:
            env["WORKER_HEARTBEAT_TTL_SECONDS"] = "3"
        if self.sha != PRIOR:
            env["RENDER_GIT_COMMIT"] = archive_revision(self.cwd.parent / "backend.tar")
        env["PYTHONPATH"] += os.pathsep + str(Path(__file__).parent.resolve())
        with process([sys.executable, "-c", WORKER], self.cwd, env) as proc:
            def observe():
                challenge = secrets.token_hex(24)
                answer = asyncio.run(queued(env["REDIS_URL"], "release_probe", challenge))
                check(proc.poll() is None, "Worker exited during the challenge")
                return worker_receipt(answer, challenge, proc.pid, self.manifest)

            yield observe


class Submission(NamedTuple):
    path: str
    mesh_sha256: str


def upload(client, side) -> Submission:
    import trimesh

    content = BytesIO()
    mesh = trimesh.creation.box(extents=[side, 10, 12]).export(file_type="stl")
    if not isinstance(mesh, bytes):
        raise TypeError("Expected a binary STL")
    with ZipFile(content, "w") as archive:
        archive.writestr("box.stl", mesh)
    response = client.post(BATCH, files={"file": ("box.zip", content.getvalue(), "application/zip")})
    check(response.status_code == 202, f"Upload returned {response.status_code}")
    return Submission(BATCH + "/" + response.json()["batch_id"], digest(mesh))


def check_export(result: bytes, item: dict, analysis_url: str):
    fields = ("filename", "status", "verdict", "best_process", "issue_count", "duration_ms", "analysis_url")
    check(item.get("filename") == "box.stl" and item.get("status") == "completed"
          and not item.get("error_message") and item.get("analysis_url") == analysis_url,
          "Batch item does not match the saved analysis")
    expected = ["" if item[field] is None else str(item[field]) for field in fields]
    try:
        rows = list(csv.reader(StringIO(result.decode("utf-8"), newline=""), strict=True))
    except (UnicodeError, csv.Error) as exc:
        raise RuntimeError("Invalid result CSV") from exc
    check(rows == [[*fields, "error"], [*expected, ""]], "Expected exactly one matching completed CSV row")


def read_result(client, submission: Submission, sql):
    path = submission.path

    def completed():
        page = client.get(path + "/items").raise_for_status().json()
        check(len(page["items"]) == 1 and page["has_more"] is False, "Expected one submitted item")
        item = page["items"][0]
        check(item["status"] not in ("failed", "skipped"), "Analysis failed")
        return item if item["status"] == "completed" else None

    item = wait(completed, "No completed analysis")
    wait(lambda: client.get(path).raise_for_status().json()["status"] == "completed", "Batch did not finish")
    result = client.get(path + "/results/csv").raise_for_status().content
    analysis = item["analysis_id"]
    check(type(analysis) is int and analysis > 0, "Missing persisted analysis")
    record = {"analysis_id": analysis, "mesh_sha256": submission.mesh_sha256, "csv_sha256": digest(result)}
    count = analysis_count(sql, record)
    check(count == 1, "Missing or duplicate persisted analysis")
    ulid = sql(f"SELECT ulid FROM analyses WHERE id={analysis} AND org_id='{ORG}' "
               f"AND mesh_hash='{submission.mesh_sha256}'")
    check(ulid, "The saved analysis did not use the submitted bytes")
    check_export(result, item, f"/api/v1/analyses/{ulid}")
    return {**record, "persisted_rows": count}


def read_view(client, mesh):
    path = f"/api/v1/parts/{mesh}"
    status = client.get(path + "/source-status").raise_for_status().json()
    check(status == {"mesh_hash": mesh, "format": "stl", "kept": True}, "Missing retained source")
    endpoint = path + "/preview.glb"
    preview = client.get(endpoint)
    # Five distinct previews can fill the lab's three slots while completed checks linger.
    if preview.status_code == 429:
        delay = preview.headers.get("Retry-After", "")
        if re.fullmatch(r"[1-9]|10", delay) and preview.json().get("code") == "org_at_capacity":
            time.sleep(int(delay))
            preview = client.get(endpoint)
    preview.raise_for_status()
    data = preview.content
    check(preview.headers.get("content-type") == "model/gltf-binary"
          and preview.headers.get("x-mesh-source") == "stl"
          and preview.headers.get("x-mesh-face-space") == "analysis"
          and preview.headers.get("x-mesh-original-faces") == preview.headers.get("x-mesh-preview-faces") == "12"
          and data[:8] == b"glTF\x02\0\0\0" and int.from_bytes(data[8:12], "little") == len(data),
          "Invalid 3D view of a retained box")
    return data


def reopen(client, report, latest):
    import trimesh

    views = {}
    for key in (*CHECKPOINT_BOXES, latest):
        mesh = report[key]["mesh_sha256"]
        data = read_view(client, mesh)
        shape = trimesh.load(BytesIO(data), file_type="glb").to_mesh()
        check(len(shape.faces) == 12 and tuple(shape.extents) == (BOX_WIDTH[key], 10, 12),
              "3D view differs from the uploaded box")
        views[mesh] = digest(data)
    return views


def proxy_result(web, api, path, result):
    endpoint = "/api/proxy" + path.removeprefix("/api/v1") + "/results/csv"
    anonymous = web.get(endpoint)
    check(anonymous.status_code == 401, "Anonymous CSV request did not require a session")
    response = web.get(endpoint, headers={"Cookie": "dash_session=" + api.cookies["dash_session"]})
    fingerprint = digest(response.content)
    check(response.status_code == 200 and fingerprint == result["csv_sha256"],
          "Web proxy did not return the expected CSV")
    return {"anonymous_http": anonymous.status_code, "session_http": response.status_code, "csv_sha256": fingerprint}


def prior_migration_refusal(before):
    # The first command in the prior API image runs before uvicorn can bind.
    attempt = subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"],
                             cwd=before.cwd, env=before.env, text=True, timeout=120,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    refusal = f"Can't locate revision identified by '{WORKER_SCHEMA}'"
    check(attempt.returncode == 255 and refusal in attempt.stdout,
          "Prior migrator did not refuse the expanded revision as expected")
    return {"exit_code": attempt.returncode, "refused_revision": WORKER_SCHEMA}


def seed_watch(sql):
    """One active synthetic usage with no approval or supplier. Only its due time should move."""
    sql(f"""
        BEGIN;
        INSERT INTO usage_designs
            (org_id, id, source, part_number, revision, iteration, configuration, lifecycle, evidence, owner, valid_from)
        VALUES ('{ORG}', 'design', 'fixture', 'sample', 'A', '1', 'sample', 'active', 'fixture', 1, now());
        INSERT INTO revision_artifacts(org_id, id, design_id, mesh_hash, representation, units)
        VALUES ('{ORG}', 'artifact', 'design', repeat('a',64), 'step', 'mm');
        INSERT INTO part_usages
            (org_id, id, design_id, mesh_hash, representation, program, site, occurrence, duty, variant, owner, version, active)
        VALUES ('{ORG}', 'use', 'design', repeat('a',64), 'step', 'drill', 'lab', 'one', 'check', 'A', 1, 1, true);
        INSERT INTO usage_requirements(org_id, usage_id, version, digest, document, author)
        VALUES ('{ORG}', 'use', 1, '{digest(b"{}")}', '{{}}', 1);
        INSERT INTO usage_release_watch(org_id, usage_id) VALUES ('{ORG}', 'use');
        COMMIT;
    """)


def startup_sweep(queue):
    from arq.constants import result_key_prefix
    from arq.jobs import deserialize_result

    keys = sorted(queue.scan_iter(match=result_key_prefix + "cron:sweep_release_alerts:*"))
    if not keys:
        return None
    job = deserialize_result(queue.get(keys[0]), deserializer=json.loads)
    check(job.success and job.function == "cron:sweep_release_alerts" and sweep_ok(job.result, 1),
          "The scheduled release sweep did not process the due usage")
    return job.result


def verify_sweeps(queue, sql, url):
    scheduled = wait(lambda: startup_sweep(queue), "No scheduled release sweep", 45)
    query = f"SELECT due_at FROM usage_release_watch WHERE org_id='{ORG}' AND usage_id='use' AND due_at > now()"
    due = sql(query)
    check(due, "Scheduled sweep did not advance the due time")
    replay = asyncio.run(queued(url, "sweep_release_alerts"))
    check(sweep_ok(replay, 0) and sql(query) == due, "A direct sweep repeated the scheduled work")
    return {"startup": scheduled, "direct": replay, "advanced_once": True}


def exercise(root, env, queue, report, candidate):
    validate_sources(candidate)
    before = Release(root, env, PRIOR)
    after = Release(root, env, candidate)
    fallback = Release(root, env, RECOVERY)
    report.update(prior=before.manifest, candidate=after.manifest, recovery=fallback.manifest, observations={}, proxy={})
    report["dependencies"] = json.loads(after.python("-c", "import importlib.metadata as m, json; "
        "print(json.dumps(sorted((d.name, d.version) for d in m.distributions())))"))
    before.build_web()
    after.build_web()
    fallback.build_web()
    transitions(root, env, queue, report, before, after, fallback)


def sql_for(root, env):
    def sql(statement):
        return subprocess.check_output(["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", str(root), "-U",
                                        "drill", "pilot"], env=env, input=statement, text=True).strip()
    return sql


def observe_on(report, sql, label, client, web, worker, desired, revision, *, admit=True):
    healthy = worker is not None

    def health():
        response = client.get("/health/deep")
        public = client.get("/health")
        if response.status_code != (200 if healthy else 503) or public.status_code != response.status_code:
            return None
        checks = response.json()["checks"]
        if label in ("drained", "rollback", "recovered", "fallback", "restored") and checks["queue"]["depth"] != 0:
            return None
        if (desired.sha != PRIOR and worker_probe and worker_probe["release"] == public.json()["build_id"] == desired.sha
                and checks["worker"].get("build_id") != desired.sha):
            return None
        return checks, response.status_code, public

    web_probe, web_started = web()
    worker_probe = worker() if worker else None
    checks, deep_status, public = wait(health, "Health did not converge on " + label)
    observed = {"healthy": public.status_code == 200 and checks["worker"]["state"] == "ok",
                "api": public.json()["build_id"], "worker": worker_probe["release"] if worker_probe else None,
                "web": web_probe["release"], "web_probe": web_probe, "web_started_at": web_started,
                "worker_probe": worker_probe,
                "reported_schema": checks["postgres"].get("schema_revision"),
                "heartbeat_release": checks["worker"].get("build_id"),
                "schema": sql("SELECT version_num FROM alembic_version"), "depth": checks["queue"]["depth"], "state": checks["worker"]["state"],
                "observed_at": datetime.now(UTC).isoformat(),
                "health_http": public.status_code, "deep_http": deep_status}
    allowed = release_ready(observed, desired.sha, revision, rehearsal=True)
    if desired.sha == PRIOR and revision != PRIOR_SCHEMA:
        check(allowed, "Prior diagnostic failed its identity checks")
        allowed = False
    if observed["api"] != PRIOR:
        check(observed["reported_schema"] == observed["schema"], "API disagrees with the active schema")
        if observed["worker"] == observed["api"]:
            check(observed["heartbeat_release"] == observed["api"], "Worker heartbeat disagrees with the queue probe")
    report["observations"][label] = dict(observed, admitted=allowed)
    check(healthy == observed["healthy"] and allowed == admit, "Unexpected traffic decision on " + label)
    return report["observations"][label]


def transitions(root, env, queue, report, before, after, fallback):
    sql = sql_for(root, env)
    observe = partial(observe_on, report, sql)

    def schema():
        return sql("SELECT version_num FROM alembic_version")

    def candidate_worker():
        check(worker_allowed(schema()), "The candidate schedule requires the full release schema")
        return after.worker()

    previous = before.upgrade()
    check(previous == PRIOR_SCHEMA and schema() == previous, "Unexpected live baseline schema")
    sql(f"""
        INSERT INTO organizations(id,name,slug) VALUES ('{ORG}','Pilot','pilot');
        INSERT INTO users(email,email_lower,role,auth_provider,current_org_id,plan,full_name)
            VALUES('pilot@example.test','pilot@example.test','analyst','password','{ORG}','pilot','Pilot');
        INSERT INTO memberships(id,org_id,user_id,org_role)
            VALUES('01J00000000000000000000002','{ORG}',1,'admin');
    """)
    paths = release_shares.seed_shares(sql)
    report["legacy_shares"] = {}

    def shares(phase, api):
        with httpx.Client(base_url=api.base_url, trust_env=False, timeout=15) as visitor:
            report["legacy_shares"][phase] = release_shares.probe(visitor, paths, sql, prior=phase == "prior")

    with before.api() as old, before.web(old) as (previous_web, previous_proxy):
        with before.worker() as prior_worker:
            observe("prior", old, previous_web, prior_worker, before, previous)
            shares("prior", old)
            prior_upload = upload(old, BOX_WIDTH["prior_result"])
            report["prior_result"] = read_result(old, prior_upload, sql)
            report["proxy"]["prior"] = proxy_result(previous_proxy, old, prior_upload.path, report["prior_result"])
            after.upgrade(INTERMEDIATE_SCHEMA)
            intermediate = schema()
            check(intermediate == INTERMEDIATE_SCHEMA and not worker_allowed(intermediate),
                  "Candidate worker admitted before the release watch migration")
            report["bridge"] = {"schema": intermediate, "candidate_allowed": worker_allowed(intermediate)}
            observe("prior_bridge", old, previous_web, prior_worker, before, intermediate, admit=False)
            expanded = after.upgrade()
            check(expanded == WORKER_SCHEMA and schema() == expanded, "Incorrect expanded database schema")
            observe("prior_expanded", old, previous_web, prior_worker, before, expanded, admit=False)
            report["expanded_read"] = read_result(old, prior_upload, sql)
            check(report["expanded_read"] == report["prior_result"], "Migration changed an earlier result")
            report["expanded_write"] = read_result(old, upload(old, BOX_WIDTH["expanded_write"]), sql)
            wait_until_empty(queue, "the first candidate worker")
        seed_watch(sql)
        with candidate_worker() as next_worker:
            observe("new_worker_prior_api", old, previous_web, next_worker, after, expanded, admit=False)
            report["sweeps"] = verify_sweeps(queue, sql, env["REDIS_URL"])
            report["compatible_result"] = read_result(old, upload(old, BOX_WIDTH["compatible_result"]), sql)
            wait_until_empty(queue, "the previous worker starts again")
    with after.api() as current, after.web(current) as (candidate_web, candidate_proxy):
        with before.worker(simulate_outage=True) as prior_worker:
            observe("stale_worker", current, candidate_web, prior_worker, after, expanded, admit=False)
            wait_until_empty(queue, "the outage")
        stopped = observe("stopped", current, candidate_web, None, after, expanded, admit=False)
        check(stopped["depth"] == 0 and queue.zcard("arq:queue") == 0, "Outage inherited work from an earlier phase")
        minute = datetime.now(UTC).replace(second=0, microsecond=0)
        start = time.monotonic()
        candidate_upload = upload(current, BOX_WIDTH["candidate_result"])
        blocked = observe("backlog", current, candidate_web, None, after, expanded, admit=False)
        check(blocked["depth"] >= 1, "Stopped worker did not leave a queued job")
        with candidate_worker() as next_worker:
            with before.web(current) as (stale_web, _):
                observe("stale_web", current, stale_web, next_worker, after, expanded, admit=False)
            observe("aligned", current, candidate_web, next_worker, after, expanded)
            result = read_result(current, candidate_upload, sql)
            elapsed = int((time.monotonic() - start) * 1000)
            report["candidate_result"] = result
            report["proxy"]["candidate"] = proxy_result(candidate_proxy, current, candidate_upload.path, result)
            shares("aligned", current)
            release_shares.hold_issuer(sql)
            shares("held", current)
            wait_until_empty(queue, "rollback")
            drained = observe("drained", current, candidate_web, next_worker, after, expanded)
            check(drained["depth"] == 0, "Queue still occupied")
            queue_ms = int(sql("SELECT floor(extract(epoch from (started_at-created_at))*1000) "
                               f"FROM batch_items WHERE analysis_id={result['analysis_id']}"))
            check(0 <= queue_ms <= elapsed, "Inconsistent queue and retrieval clocks")
            sample = {"minute": minute.isoformat(), "file_class": "STL", "outcome": "completed",
                      "admitted": stopped["admitted"], "duration_ms": elapsed, "queue_ms": queue_ms}
            report["diagnostic"] = sample
            report["illustrative_window"] = window([sample], minute + timedelta(minutes=1), 60000)
            wait_until_empty(queue, "the candidate worker stops")
    depth = queue.zcard("arq:queue")
    check(depth == 0, "Candidate work remains queued at rollback")
    report["source_drain"] = release_checkpoint.assert_drained(sql, queue)
    point = release_checkpoint.checkpoint(root, env)
    refusal = prior_migration_refusal(before)
    report["rollback_startup"] = dict(refusal, schema_after=schema(), depth=depth,
                                      observed_at=datetime.now(UTC).isoformat())
    check(report["rollback_startup"]["schema_after"] == expanded, "Prior migrator changed the schema")
    with before.api() as old, before.web(old) as (rollback_web, rollback_proxy), before.worker() as prior_worker:
        report["rollback_result"] = read_result(old, candidate_upload, sql)
        check(report["rollback_result"] == result, "Rollback changed the recorded result")
        report["proxy"]["rollback"] = proxy_result(rollback_proxy, old, candidate_upload.path, result)
        later_upload = upload(old, BOX_WIDTH["rollback_write"])
        report["rollback_write"] = read_result(old, later_upload, sql)
        observe("rollback", old, rollback_web, prior_worker, before, expanded, admit=False)
        shares("rollback", old)
        wait_until_empty(queue, "leaving the isolated legacy control")
    check(after.upgrade() == expanded == schema(), "Candidate restart changed the expanded schema")
    with after.api() as current, candidate_worker() as next_worker, after.web(current) as (web, _):
        shares("recovered", current)
        wait_until_empty(queue, "the candidate recovery check")
        observe("recovered", current, web, next_worker, after, expanded)
        wait_until_empty(queue, "stopping the restarted candidate")

    # Recover in place first. Keep all writes, even the isolated control created after the backup.
    check(fallback.upgrade() == expanded == schema(), "Compatible migrator changed the primary schema")
    with fallback.api() as service, fallback.worker() as worker, fallback.web(service) as (web, proxy):
        shares("fallback", service)
        report["fallback_result"] = read_result(service, candidate_upload, sql)
        report["fallback_later"] = read_result(service, later_upload, sql)
        report["reopened"] = {"primary": reopen(service, report, "rollback_write")}
        report["proxy"]["fallback"] = proxy_result(proxy, service, candidate_upload.path, result)
        wait_until_empty(queue, "the compatible fallback check")
        observe("fallback", service, web, worker, fallback, expanded)
        wait_until_empty(queue, "stopping the compatible fallback")

    # Keep the original database open. A fresh lab must recover the earlier state independently.
    with database_lab(Path(env["E2E_ARTIFACT_DIR"])) as (fresh, settings, _):
        report["checkpoint"] = release_checkpoint.restore(point, fresh, settings)
        restored_sql = sql_for(fresh, settings)
        with private_queue(fresh, settings) as restored_queue:
            restore_service(fallback.rebound(settings), restored_queue, restored_sql, sql, report,
                            paths, prior_upload, candidate_upload)
        for name, lab in (("primary", root), ("restored", fresh)):
            release_checkpoint.require_originals(lab, ORG, report["reopened"][name])
    check(release_shares.verified(report["legacy_shares"]), "Legacy share access or data changed unexpectedly")


def analysis_count(sql, result):
    mesh = result["mesh_sha256"]
    check(re.fullmatch("[a-f0-9]{64}", mesh), "Invalid stored file digest")
    return int(sql(f"SELECT count(*) FROM analyses WHERE org_id='{ORG}' AND mesh_hash='{mesh}'"))


def restore_service(service, queue, sql, primary, report, paths, prior_upload, candidate_upload):
    check(service.upgrade() == WORKER_SCHEMA == sql("SELECT version_num FROM alembic_version"),
          "Recovery migrator disagrees with the restored schema")
    # Reschedule the known usage now. The fresh worker must process it exactly once on the fresh queue.
    due = sql(f"UPDATE usage_release_watch SET due_at=now() - interval '1 minute' "
              f"WHERE org_id='{ORG}' AND usage_id='use' RETURNING usage_id")
    check(due == "use" and queue.dbsize() == 0, "Expected a restored watch and an empty recovery queue")
    later = report["rollback_write"]
    counts = {"later_on_primary": analysis_count(primary, later), "later_on_restore": analysis_count(sql, later)}
    check(counts == {"later_on_primary": 1, "later_on_restore": 0}, "Post-checkpoint write crossed clusters")
    with service.api() as api, service.worker() as worker, service.web(api) as (web, proxy):
        report["restored_sweeps"] = verify_sweeps(queue, sql, service.env["REDIS_URL"])
        with httpx.Client(base_url=api.base_url, trust_env=False, timeout=15) as visitor:
            report["legacy_shares"]["restored"] = release_shares.probe(visitor, paths, sql)
        report["restored_prior"] = read_result(api, prior_upload, sql)
        report["restored_result"] = read_result(api, candidate_upload, sql)
        report["proxy"]["restored"] = proxy_result(proxy, api, candidate_upload.path, report["candidate_result"])
        fresh = report["restored_write"] = read_result(api, upload(api, BOX_WIDTH["restored_write"]), sql)
        counts.update(fresh_on_primary=analysis_count(primary, fresh), fresh_on_restore=analysis_count(sql, fresh))
        report["isolation"] = counts
        report["reopened"]["restored"] = reopen(api, report, "restored_write")
        wait_until_empty(queue, "the restored service check")
        observe_on(report, sql, "restored", api, web, worker, service, WORKER_SCHEMA)
        wait_until_empty(queue, "stopping the restored services")
    report["restored_drain"] = release_checkpoint.assert_drained(sql, queue)


@contextmanager
def private_queue(root, env):
    number = port()
    env.update(AUTH_MODE="password", SESSION_SECRET=env["DASHBOARD_SESSION_SECRET"],
               REDIS_URL=f"redis://127.0.0.1:{number}", PARSE_PROCESS_POOL_DISABLED="1",
               ASYNC_STRICT_HEALTH="1", WORKER_STRICT_HEALTH="1",
               LANG="en_US.UTF-8" if sys.platform == "darwin" else "C.UTF-8",
               OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1")
    command = ["redis-server", "--bind", "127.0.0.1", "--port", str(number),
               "--save", "", "--appendonly", "no", "--dir", str(root)]
    with process(command, root, env) as proc, redis.from_url(env["REDIS_URL"], decode_responses=True) as queue:
        def own_server():
            info = queue.info("server")
            return isinstance(info, dict) and info.get("process_id") == proc.pid

        wait(own_server, "No private Redis instance", 5)
        yield queue


def run(output, *, candidate=None, identity=None):
    candidate = candidate or git("rev-parse", "HEAD")
    with database_lab(output) as (root, env, _):
        report = {"kind": "simulation", "decision": "hold", "at": datetime.now(UTC).isoformat(),
                  "owner": "release_owner", "missing_external_evidence": list(REQUIRED),
                  "pending_reviewers": list(ROLES), "completed": False,
                  "exceptions": ["isolated Next builds and diagnostic ARQ jobs", "no image or provenance proof",
                                 "isolated prior API ignores an incident hold and cannot take traffic",
                                 "coverage below 30 days", "no buyer terms, funded coverage or reviewer approvals"]}
        if identity is not None:
            report["identity"] = identity
        try:
            with private_queue(root, env) as queue:
                exercise(root, env, queue, report, candidate)
                problems = release_checks({**report, "completed": True}, candidate)
                check(not problems, "Invalid release observations: " + ", ".join(problems))
                report["completed"] = True
        finally:
            receipt = output / f"release-{env['E2E_RUN_ID']}.json"
            receipt.write_text(json.dumps(report, indent=2) + "\n")
            print(receipt)


def verify(output, expected):
    """Replay the traffic decisions against the requested commit without starting services."""
    candidates = list(output.glob("release-*.json"))
    check(len(candidates) == 1 and candidates[0].is_file() and not candidates[0].is_symlink(),
          "Expected a single release receipt")
    sha = git("rev-parse", "--verify", "--end-of-options", expected + "^{commit}")
    report = load(candidates[0])
    issues = release_checks(report, sha)
    check(not issues, "Invalid release observations: " + ", ".join(issues))
    validate_sources(sha)
    for name in ("prior", "candidate", "recovery"):
        build = report[name]
        revision = build["release"]
        web = build["web_release"]
        for key, tree in source_trees(revision, web).items():
            check(build.get(key) == tree, "Wrong release source tree for " + key)
        for key, ref, path in (("frontend_lock", web, "frontend/package-lock.json"),
                               ("requirements_lock", revision, "backend/requirements-prod.lock")):
            content = subprocess.check_output(["git", "show", ref + ":" + path], cwd=ROOT)
            check(build[key] == digest(content), "Unexpected dependency lock")
        with tempfile.TemporaryDirectory() as folder:
            archive = Path(folder) / "backend.tar"
            git("archive", "--format=tar", "-o", str(archive), revision, "backend/src")
            subprocess.run(["tar", "-xf", archive, "-C", folder], check=True)
            check(worker_sources(Path(folder) / "backend") == build["worker_source_sha256"],
                  "Reported worker sources differ from Git")
    print(f"Verified isolated upgrade and rollback at {sha}. External release remains on hold.")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--expect", help="Commit required for an existing release receipt")
    args = parser.parse_args()
    if args.verify != bool(args.expect):
        parser.error("Use --verify and --expect together.")
    if args.verify:
        verify(args.output, args.expect)
    else:
        run(args.output)
