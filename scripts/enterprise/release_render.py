"""Guarded ScaleCAD release on Render. Never changes maintenance mode or downgrades a database."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from http.client import HTTPException, HTTPSConnection
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys

from release_identity import PRIOR, PRIOR_SCHEMA, WORKER_SCHEMA, worker_allowed
from release_quiescence import drained

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = "407523d2ffd5b2a85b5305c12a790672abc13412"  # reviewed 0076 Git tree
REPOSITORY = "https://github.com/zandemha2025/cadverify"
WEB = "scalecad.ai"
API = "cadverify-api.onrender.com"
SERVICES = {
    "api": "srv-daibaifqj5pc739cvas0",
    "worker": "srv-dajgag0ae00c739s91h0",
    "web": "srv-daiqvcrm8hqs73duucd0",
}
# Unknown states, including newly introduced in-progress states, must block a write.
FINISHED = {"live", "deactivated", "canceled", "build_failed", "update_failed", "pre_deploy_failed"}


class Hold(Exception):
    """No further service changes are safe on this observation."""


def require(ok, reason):
    if not ok:
        raise Hold(reason)


def commit(value):
    require(isinstance(value, str) and re.fullmatch("[a-f0-9]{40}", value), "Expected a complete commit ID")
    return value


@dataclass(frozen=True)
class Anchor:
    deploy: str
    sha: str


def current(records, service_id=None):
    require(isinstance(records, list) and all(
        isinstance(row, dict) and isinstance(row.get("status"), str) and row["status"] in FINISHED
        for row in records
    ), "Deployment in progress or invalid listing")
    live = [row for row in records if row["status"] == "live"]
    require(len(live) == 1, "Expected one live deployment per service")
    row = live[0]
    if service_id is not None:
        require(row.get("serviceId", service_id) == service_id, "Deployment points at another service")
    identifier = row.get("id")
    require(isinstance(identifier, str) and re.fullmatch(r"dep-[a-z0-9]+", identifier), "Missing deployment ID")
    require(isinstance(row.get("commit"), dict), "Deployment has no source revision")
    return Anchor(identifier, commit(row["commit"].get("id")))


def check_api(body, api, worker, *, isolated):
    require(body.get("version") == api and body.get("status") == "ok", "Wrong or unhealthy API build")
    checks = body["checks"]
    require(checks["postgres"]["ok"] is True and checks["redis"]["ok"] is True, "Database or Redis unavailable")
    storage = checks["object_store"]
    require(storage["expected"] is False or (storage["expected"] is True and storage["ok"] is True),
            "Expected object store unavailable")
    if isolated:
        require(checks["queue"]["name"] == "arq:queue", "Unexpected worker queue")
        depth = checks["queue"]["depth"]
        require(type(depth) is int and depth == 0, "Drain the queue before moving to the next service")
    schema = checks["postgres"].get("schema_revision")
    if api == PRIOR:
        require(worker == PRIOR and schema in (None, PRIOR_SCHEMA), "Inconsistent legacy API observation")
    else:
        require(worker_allowed(schema), "Required schema not observed")
    beat = checks["worker"]
    age, limit = beat.get("heartbeat_age_seconds"), beat.get("stale_threshold_seconds")
    require(beat.get("state") == "ok" and type(age) is int and type(limit) is int and 0 <= age <= limit and 0 < limit <= 90,
            "Missing or stale worker heartbeat")
    # The original 0065 build did not record the worker commit or schema.
    revision = beat.get("build_id")
    require(revision == worker or (worker == PRIOR and revision is None), "Unexpected worker build")


def reconcile(host, sha, *, web_only=False, verify_only=False):
    commit(sha)
    locked = not web_only and not verify_only
    live = host.snapshot(locked=locked)
    for name, anchor in live.items():
        print(f"Baseline {name} {anchor.deploy} {anchor.sha}", flush=True)
    api, worker = live["api"].sha, live["worker"].sha
    host.check_source(live, sha, web_only=web_only)
    if web_only:
        require(api == worker, "API and worker already disagree")
        keys = ("web",)
    else:
        require(sha != PRIOR, "The original API cannot migrate an expanded database")
        require(api == worker or api == sha, "Resolve unexpected API and worker drift first")
        keys = ("api", "worker", "web")

    def verify():
        require(host.snapshot(locked=locked) == live, "A service or its deployment changed during rollout")
        if not web_only:
            check_api(host.api(), live["api"].sha, live["worker"].sha, isolated=locked)
            require(host.web_build() == live["web"].sha, "Served web revision differs from its deployment")
        observation = None
        if locked:
            host.maintenance()
            observation = host.workload()
        else:
            host.public(live["web"].sha, live["api"].sha)
        # Health checks and SSH can span a restart. Bracket them with two identical provider snapshots.
        require(host.snapshot(locked=locked) == live, "A deployment changed during verification")
        if locked:
            expected = PRIOR_SCHEMA if live["api"].sha == PRIOR else WORKER_SCHEMA
            require(drained(observation) and observation["commit"] == live["api"].sha
                    and observation["schema"] == expected, "Unconfirmed schema, active backlog or stale observation")

    if verify_only:
        require(all(live[key].sha == sha for key in keys), "Deployment differs from requested revision")
    verify()
    if not verify_only:
        for key in keys:
            if live[key].sha == sha:
                continue
            print(f"Deploying {key} {sha}", flush=True)
            deployed = host.start(key, sha)
            require(deployed.sha == sha and deployed.deploy != live[key].deploy, "Unexpected deploy receipt")
            live[key] = deployed
            verify()
    print("Service checks passed. Keep maintenance on pending release review." if locked else
          "Web verified. API and worker stayed at their recorded release." if web_only else
          "Verified the public and private release observations.")
    return live



_API_PROBE = """import http.client, os, sys
conn = http.client.HTTPConnection("127.0.0.1", 8000, timeout=8)
token = os.environ.get("DEEP_HEALTH_TOKEN", "").strip()
conn.request("GET", "/health/deep", headers={"X-CadVerify-Health-Token": token})
response = conn.getresponse()
if response.status != 200:
    sys.exit(1)
sys.stdout.buffer.write(response.read(32768))
"""
_WEB_PROBE = """fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/login',
  {redirect:'error',signal:AbortSignal.timeout(8000)})
  .then(res=>{if(res.status!==200)process.exit(1);
              console.log(JSON.stringify(res.headers.get('x-proofshape-build')))})
  .catch(()=>process.exit(1))"""


def run(*args, timeout=30, source=None):
    # Never display provider output, connection material or response bodies.
    result = subprocess.run(args, input=source, capture_output=True, cwd=ROOT, timeout=timeout, text=True)
    require(result.returncode == 0, f"{args[0]} command failed. Check access and current deployment state.")
    return result.stdout.strip()


def target_revision(value):
    run("git", "fetch", "origin", "main", "--quiet")
    if value is not None:
        require(re.fullmatch(r"[a-f0-9]{7,40}", value), "Use a commit ID on main")
    sha = commit(run("git", "rev-parse", "--verify", (value or "origin/main") + "^{commit}"))
    run("git", "merge-base", "--is-ancestor", sha, "origin/main")
    return sha


def inventory(entries, locked):
    require(isinstance(entries, list), "Expected a service listing")
    rows = [row["service"] for row in entries if isinstance(row, dict) and isinstance(row.get("service"), dict)]
    owners = set()
    for key, service_id in SERVICES.items():
        matches = [s for s in rows if s.get("id") == service_id or s.get("name") == "cadverify-" + key]
        require(len(matches) == 1, f"Missing or ambiguous production {key} service. Check the active workspace.")
        service = matches[0]
        details = service["serviceDetails"]
        owner = service.get("ownerId")
        require(isinstance(owner, str) and owner, "Missing service owner")
        owners.add(owner)
        require(service["id"] == service_id and service["name"] == "cadverify-" + key
                and service["type"] == ("background_worker" if key == "worker" else "web_service")
                and service["branch"] == "main" and service["repo"].removesuffix(".git") == REPOSITORY
                and service["autoDeploy"] == "no" and service["suspended"] == "not_suspended"
                and details["region"] == "oregon", f"Unexpected {key} identity or deploy configuration")
        scaling = details.get("autoscaling")
        require(type(details.get("numInstances")) is int and details["numInstances"] == 1
                and (scaling is None or scaling.get("enabled") is False), "Expected one manual instance")
        if key != "worker":
            require(details["maintenanceMode"]["enabled"] is locked, f"Unexpected {key} maintenance mode")
    require(len(owners) == 1, "The services belong to different workspaces")


def request(host, path, *, status=200):
    client = HTTPSConnection(host, timeout=12)
    try:
        client.request("GET", path, headers={"Cache-Control": "no-cache"})
        response = client.getresponse()
        require(response.status == status, f"Unexpected HTTP status at {host}{path}")
        return response.getheader("X-ProofShape-Build"), response.read(32768)
    finally:
        client.close()


class Render:
    def snapshot(self, *, locked):
        inventory(json.loads(run("render", "services", "--output", "json")), locked)
        live = {
            key: current(json.loads(run("render", "deploys", "list", service_id, "--output", "json")), service_id)
            for key, service_id in SERVICES.items()
        }
        require(len({row.deploy for row in live.values()}) == len(SERVICES), "Repeated service deployment ID")
        return live

    def check_source(self, live, sha, *, web_only):
        for anchor in live.values():
            run("git", "merge-base", "--is-ancestor", anchor.sha, sha)
        if web_only:
            run("git", "diff", "--quiet", live["api"].sha, sha, "--", "backend", ":(exclude)backend/tests/**")
        else:
            revisions = run("git", "rev-parse", "--verify", sha + ":backend/alembic/versions")
            require(revisions == MIGRATIONS, "Review and rehearse the target migration graph before deploying")

    def start(self, key, sha):
        receipt = run("render", "deploys", "create", SERVICES[key], "--commit", commit(sha),
                      "--wait", "--confirm", "--output", "json", timeout=3600)
        return current([json.loads(receipt)], SERVICES[key])

    @staticmethod
    def _remote(key, command, source=None):
        target = SERVICES[key] + "@ssh.oregon.render.com"
        return json.loads(run("ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
                              "-o", "ConnectTimeout=7", target, command, timeout=15, source=source))

    def api(self):
        return self._remote("api", "python -c " + shlex.quote(_API_PROBE))

    def web_build(self):
        return commit(self._remote("web", "node -e " + shlex.quote(_WEB_PROBE)))

    def workload(self):
        # Send only the audited probe committed alongside this operator tool.
        source = run("git", "show", "HEAD:scripts/enterprise/release_quiescence.py")
        require(source == Path(__file__).with_name("release_quiescence.py").read_text().strip(),
                "Workload probe differs from the reviewed checkout")
        return self._remote("api", "python -", source + "\n")

    def maintenance(self):
        request(WEB, "/login", status=503)
        request(API, "/health", status=503)

    def public(self, web, api):
        header, _ = request(WEB, "/login")
        require(header == web, "Public web is not serving the requested revision")
        _, raw = request(API, "/health")
        body = json.loads(raw)
        require(body["status"] == "ok" and body["version"] == body["build_id"] == api
                and body["postgres"] is True and body["redis"] is True and body["async"]["worker"] == "ok",
                "Public API identity or health differs from the deployment")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("commit", nargs="?", help="commit on origin/main, defaulting to its current tip")
    parser.add_argument("--verify-only", action="store_true", help="verify the public state without starting deploys")
    parser.add_argument("--web-only", action="store_true", help="leave the API and worker at a compatible revision")
    args = parser.parse_args()
    try:
        sha = target_revision(args.commit)
        print(f"Target {sha}", flush=True)
        reconcile(Render(), sha, web_only=args.web_only, verify_only=args.verify_only)
        return 0
    except Hold as exc:
        print(f"HOLD. {exc}", file=sys.stderr)
    except (ValueError, KeyError, AttributeError, TypeError, OSError, HTTPException, subprocess.SubprocessError):
        print("HOLD. Missing, timed out or malformed release evidence.", file=sys.stderr)
    print("Recheck all three services and the database before retrying. No automatic rollback.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
