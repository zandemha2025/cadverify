"""Rehearse an additive upgrade, a stopped worker, and a code rollback on disposable local services."""
from __future__ import annotations

import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import httpx
import redis
import trimesh
from release_policy import REQUIRED, ROLES, digest, release_ready, window
from tenant_recovery import ROOT, database_lab

PRIOR = "d332c034d9a06029b3533240432c0ac5d991dbc1"
BATCH = "/api/v1/batch"
ORG = "01J00000000000000000000001"
# Disable unrelated scheduled work and give the drill a worker identity independent of the API.
WORKER = """
from arq.worker import run_worker
from src.jobs.worker import WorkerSettings, startup
import os

async def identify(ctx):
    await startup(ctx)
    await ctx["redis"].set("drill:worker", os.environ["PROOFSHAPE_BUILD_ID"])

WorkerSettings.on_startup = identify
WorkerSettings.cron_jobs = []
WorkerSettings.health_check_interval = 1
WorkerSettings.poll_delay = 0.1
run_worker(WorkerSettings)
"""


def check(condition, issue):
    if not condition:
        raise RuntimeError(issue)


def wait(probe, issue, seconds=45):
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


class Release:
    def __init__(self, root, env, sha):
        self.sha = sha
        archive = root / (sha + ".tar")
        git("archive", "-o", str(archive), sha, "backend/src", "backend/main.py", "backend/alembic",
            "backend/alembic.ini", "backend/requirements-prod.lock", "backend/data")
        self.cwd = root / sha / "backend"
        self.cwd.parent.mkdir()
        subprocess.run(["tar", "-xf", archive, "-C", self.cwd.parent], check=True)
        self.env = dict(env, PROOFSHAPE_BUILD_ID=sha,
                        PYTHONPATH=os.pathsep.join(filter(None, [str(self.cwd), os.getenv("RECOVERY_PYTHON_LIBS")])))
        self.manifest = {"release": sha, "web_source_tree": git("rev-parse", sha + ":frontend"),
                         "requirements_lock": digest((self.cwd / "requirements-prod.lock").read_bytes()),
                         "image_digests": None, "signed_build_provenance": None}

    def python(self, *args):
        return subprocess.check_output([sys.executable, *args], cwd=self.cwd, env=self.env, text=True).strip()

    def upgrade(self):
        heads = self.python("-m", "alembic", "heads").splitlines()
        check(len(heads) == 1, "A unique schema head is required")
        self.python("-m", "alembic", "upgrade", "head")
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
    def worker(self, queue):
        queue.delete("drill:worker")
        with process([sys.executable, "-c", WORKER], self.cwd, self.env) as proc:
            wait(lambda: proc.poll() is not None or queue.get("drill:worker") == self.sha, "Worker did not start")
            check(proc.poll() is None, "Worker exited at startup")
            yield
        queue.delete("drill:worker")


def upload(client, side):
    content = BytesIO()
    mesh = trimesh.creation.box(extents=[side, 10, 12]).export(file_type="stl")
    if not isinstance(mesh, bytes):
        raise TypeError("Expected a binary STL")
    with ZipFile(content, "w") as archive:
        archive.writestr("box.stl", mesh)
    response = client.post(BATCH, files={"file": ("box.zip", content.getvalue(), "application/zip")})
    check(response.status_code == 202, f"Upload returned {response.status_code}")
    return BATCH + "/" + response.json()["batch_id"]


def read_result(client, path, sql):
    def completed():
        items = client.get(path + "/items").raise_for_status().json()["items"]
        check(len(items) == 1, "Unexpected number of submitted items")
        item = items[0]
        check(item["status"] not in ("failed", "skipped"), "Analysis failed")
        return item if item["status"] == "completed" else None

    item = wait(completed, "No completed analysis")
    wait(lambda: client.get(path).raise_for_status().json()["status"] == "completed", "Batch did not finish")
    result = client.get(path + "/results/csv").raise_for_status().text
    check(result.count("box.stl") == 1, "CSV missing or duplicate")
    analysis = item["analysis_id"]
    check(type(analysis) is int, "Missing persisted analysis")
    count = sql(f"SELECT count(*) FROM analyses WHERE org_id='{ORG}' AND mesh_hash="
                f"(SELECT mesh_hash FROM analyses WHERE id={analysis})")
    check(count == "1", "Missing or duplicate persisted analysis")
    return {"analysis_id": analysis, "persisted_rows": int(count), "csv_sha256": digest(result.encode())}


def exercise(root, env, queue, report, candidate):
    before = Release(root, env, PRIOR)
    after = Release(root, env, candidate)
    report.update(prior=before.manifest, candidate=after.manifest, observations={})
    report["dependencies"] = json.loads(after.python("-c", "import importlib.metadata as m, json; "
        "print(json.dumps(sorted((d.name, d.version) for d in m.distributions())))"))

    def sql(statement):
        return subprocess.check_output(["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", str(root), "-U",
                                        "drill", "pilot"], env=env, input=statement, text=True).strip()

    def schema():
        return sql("SELECT version_num FROM alembic_version")

    def observe(label, client, web, desired, revision, *, healthy=True, admit=True):
        def health():
            response = client.get("/health/deep")
            if response.status_code != (200 if healthy else 503):
                return None
            return response.json()["checks"], response.status_code

        checks, deep_status = wait(health, "Health did not converge on " + label)
        public = client.get("/health")
        observed = {"healthy": public.status_code == 200 and checks["worker"]["state"] == "ok",
                    "api": public.json()["build_id"], "worker": queue.get("drill:worker"), "web": web.sha,
                    "schema": schema(), "depth": checks["queue"]["depth"], "state": checks["worker"]["state"],
                    "observed_at": datetime.now(UTC).isoformat(),
                    "health_http": public.status_code, "deep_http": deep_status}
        allowed = release_ready(observed, desired.sha, revision)
        report["observations"][label] = dict(observed, admitted=allowed)
        check(healthy == observed["healthy"] and allowed == admit, "Unexpected traffic decision on " + label)
        return report["observations"][label]

    previous = before.upgrade()
    sql(f"""
        INSERT INTO organizations(id,name,slug) VALUES ('{ORG}','Pilot','pilot');
        INSERT INTO users(email,email_lower,role,auth_provider,current_org_id,plan,full_name)
            VALUES('pilot@example.test','pilot@example.test','analyst','password','{ORG}','pilot','Pilot');
        INSERT INTO memberships(id,org_id,user_id,org_role)
            VALUES('01J00000000000000000000002','{ORG}',1,'admin');
    """)
    with before.api() as old:
        with before.worker(queue):
            observe("prior", old, before, before, previous)
            report["prior_result"] = read_result(old, upload(old, 14), sql)
        with after.worker(queue):
            observe("new_worker_prior_schema", old, before, after, previous, admit=False)
            report["compatible_result"] = read_result(old, upload(old, 15), sql)
    expanded = after.upgrade()
    check(expanded != previous, "The drill requires two different schema revisions")
    with after.api() as current:
        stopped = observe("stopped", current, after, after, expanded, healthy=False, admit=False)
        minute = datetime.now(UTC).replace(second=0, microsecond=0)
        start = time.monotonic()
        path = upload(current, 16)
        blocked = observe("backlog", current, after, after, expanded, healthy=False, admit=False)
        check(blocked["depth"] >= 1, "Stopped worker did not leave a queued job")
        with after.worker(queue):
            observe("stale_web", current, before, after, expanded, admit=False)
            observe("aligned", current, after, after, expanded)
            result = read_result(current, path, sql)
            elapsed = int((time.monotonic() - start) * 1000)
            report["candidate_result"] = result
            wait(lambda: queue.zcard("arq:queue") == 0, "Queue did not drain")
            drained = observe("drained", current, after, after, expanded)
            check(drained["depth"] == 0, "Queue still occupied")
            queue_ms = int(sql("SELECT floor(extract(epoch from (started_at-created_at))*1000) "
                               f"FROM batch_items WHERE analysis_id={result['analysis_id']}"))
            check(0 <= queue_ms <= elapsed, "Inconsistent queue and retrieval clocks")
            sample = {"minute": minute.isoformat(), "file_class": "STL", "outcome": "completed",
                      "admitted": stopped["admitted"], "duration_ms": elapsed, "queue_ms": queue_ms}
            report["diagnostic"] = sample
            report["illustrative_window"] = window([sample], minute + timedelta(minutes=1), 60000)
    with before.api() as old, before.worker(queue):
        observe("rollback", old, before, before, expanded)
        report["rollback_result"] = read_result(old, path, sql)
        check(report["rollback_result"] == result, "Rollback changed the recorded result")
        report["rollback_write"] = read_result(old, upload(old, 17), sql)


def run(output, *, candidate=None):
    candidate = candidate or git("rev-parse", "HEAD")
    with database_lab(output) as (root, env, _):
        report = {"kind": "simulation", "decision": "hold", "at": datetime.now(UTC).isoformat(),
                  "owner": "release_owner", "missing_external_evidence": list(REQUIRED),
                  "pending_reviewers": list(ROLES), "completed": False,
                  "exceptions": ["web identity simulated", "local worker marker", "no image or provenance proof",
                                 "coverage below 30 days", "no buyer terms, funded coverage or reviewer approvals"]}
        number = port()
        env.update(AUTH_MODE="password", SESSION_SECRET=env["DASHBOARD_SESSION_SECRET"],
                   REDIS_URL=f"redis://127.0.0.1:{number}", PARSE_PROCESS_POOL_DISABLED="1",
                   ASYNC_STRICT_HEALTH="1", WORKER_STRICT_HEALTH="1", WORKER_HEARTBEAT_TTL_SECONDS="3")
        command = ["redis-server", "--bind", "127.0.0.1", "--port", str(number),
                   "--save", "", "--appendonly", "no", "--dir", str(root)]
        try:
            with process(command, root, env) as proc, redis.from_url(env["REDIS_URL"], decode_responses=True) as queue:
                def own_server():
                    info = queue.info("server")
                    return isinstance(info, dict) and info.get("process_id") == proc.pid

                wait(own_server, "No private Redis instance", 5)
                exercise(root, env, queue, report, candidate)
                report["completed"] = True
        finally:
            receipt = output / f"release-{env['E2E_RUN_ID']}.json"
            receipt.write_text(json.dumps(report, indent=2) + "\n")
            print(receipt)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args().output)
