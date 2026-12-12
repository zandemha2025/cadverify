"""Compare two compatible tenant-control revisions on a new disposable loopback stack."""
from __future__ import annotations

import argparse
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import secrets
import statistics
import subprocess
import time

import redis

from release_drill import ORG, Release, check, git, port, process, wait
from tenant_recovery import database_lab

ROOT = "/api/v1/tenant-controls"
PAYLOAD = b"ScaleCAD" * 8192
DIGEST = hashlib.sha256(PAYLOAD).hexdigest()


def seed(root: Path, env: dict, candidate: Release, api) -> None:
    subprocess.run(["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", str(root), "-U", "drill", "pilot"],
                   env=env, check=True, text=True, input=f"""
        INSERT INTO organizations(id,name,slug) VALUES ('{ORG}','Pilot','pilot');
        INSERT INTO users(email,email_lower,role,auth_provider,current_org_id,plan,full_name)
            VALUES('pilot@example.test','pilot@example.test','analyst','password','{ORG}','pilot','Pilot');
        INSERT INTO memberships(id,org_id,user_id,org_role)
            VALUES('01J00000000000000000000002','{ORG}',1,'admin');
    """)
    kinds = json.loads(candidate.python(
        "-c", "from src.services.tenant_controls import COPY_PURPOSES; import json; print(json.dumps(list(COPY_PURPOSES)))"))
    today = datetime.now(timezone.utc).date()
    inventory = [dict(kind=k, processor="lab", classification="synthetic", region="fixture-east",
                      key_owner="lab", access="operator", disposal="delete", contract_ref="demo",
                      evidence_date=str(today), valid_until=str(today + timedelta(days=30)),
                      decision="allowed") for k in kinds]
    profile = dict(legal_owner_id=1, mode="restricted", region="fixture-east", inventory=inventory,
                   versions={k: "simulation" for k in ("web", "api", "worker", "schema")})
    api.put(ROOT + "/profile", json=dict(command_id="setup", expected_version=0, profile=profile)).raise_for_status()
    retention = dict(command_id="store", expected_version=1, rules=[
        dict(data_class=k, days=30) for k in ("backups", "originals")])
    check(not api.put(ROOT + "/retention", json=retention).raise_for_status().json()["blockers"], "Vault blocked")
    receipt = upload(api, "historical")
    check(receipt.json()["sha256"] == DIGEST, "Upload digest changed")


def upload(api, key):
    return api.post(ROOT + "/objects", params={"command_id": key, "expected_version": 2},
                    content=PAYLOAD).raise_for_status()


def exercise(prior, current, report):
    audit = dict(command_id="events", expected_version=2)
    batch = current.post(ROOT + "/audit/export", json=audit).raise_for_status().json()
    check(len(batch["events"]) >= 3, "Missing policy or object audit events")
    historical = ROOT + "/objects/historical"

    def timed(api, label):
        start = time.perf_counter()
        owner = api.get(ROOT + "/administration").raise_for_status()
        read = time.perf_counter()
        receipt = upload(api, label)
        stored = time.perf_counter()
        data = api.get(historical).raise_for_status()
        received = time.perf_counter()
        events = api.post(ROOT + "/audit/export", json=audit).raise_for_status()
        end = time.perf_counter()
        check(owner.json()["organization"] == ORG, "Wrong owner")
        check(receipt.json()["sha256"] == DIGEST and receipt.json()["id"] == label, "Wrong upload")
        check(data.content == PAYLOAD, "Wrong historical bytes")
        check(events.json() == batch, "Replay changed")
        return {"access": read-start, "upload": stored-read, "download": received-stored, "audit_replay": end-received}

    for phase, api in (("prior", prior), ("candidate", current)):
        for n in range(5):
            timed(api, f"{phase}-warm-{n}")
    runs = []
    for group in range(5):
        pair = [("prior", prior), ("candidate", current)]
        for phase, api in (pair if group % 2 == 0 else reversed(pair)):
            samples = [timed(api, f"{phase}-{group}-{n}") for n in range(100)]
            p95 = {k: round(1000 * sorted(row[k] for row in samples)[94], 3) for k in samples[0]}
            runs.append({"phase": phase, "group": group, "p95_ms": p95})
    report["groups"] = runs
    medians = {phase: {metric: statistics.median(r["p95_ms"][metric] for r in runs if r["phase"] == phase)
                       for metric in runs[0]["p95_ms"]} for phase in ("prior", "candidate")}
    report["median_p95_ms"] = medians
    report["investigate"] = [k for k, t in medians["prior"].items() if medians["candidate"][k] > 1.2*t]
    for path in ("imports/preview", "actuals/import", "bom/onboard", "supplier-evidence/imports/preview", "checks/link"):
        reply = current.post("/api/v1/" + path, content=b"{", headers={"Content-Type": "application/json"})
        check(reply.status_code == 409, "Unexpected restricted response on " + path)
    profile = current.get(ROOT).raise_for_status().json()["profile"]
    pause = dict(command_id="hold", expected_version=2, profile={**profile, "incident_hold": True})
    current.put(ROOT + "/profile", json=pause).raise_for_status()
    for path in (historical, "/api/v1/usages", "/api/v1/catalog", "/api/v1/imports"):
        check(current.get(path).status_code == 409, "Missing incident refusal on " + path)
    check(current.get(ROOT).raise_for_status().json()["profile"]["incident_hold"], "Inaccessible recovery state")
    report.update(restricted_denials=5, incident_denials=4, bytes_per_file=len(PAYLOAD),
                  replayed_events=len(batch["events"]), completed=True)


def run(output: Path, baseline: str) -> None:
    with database_lab(output) as (root, env, _):
        number = port()
        ring = {"region": "fixture-east", "current": "old", "keys": {
            label: base64.b64encode(secrets.token_bytes(32)).decode() for label in ("old", "rotated")}}
        env.update(AUTH_MODE="password", SESSION_SECRET=env["DASHBOARD_SESSION_SECRET"],
                   REDIS_URL=f"redis://127.0.0.1:{number}", PARSE_PROCESS_POOL_DISABLED="1",
                   DEPLOYMENT_DATA_REGION="fixture-east", TENANT_KEYRING_JSON=json.dumps({ORG: ring}))
        env.pop("DB_POOL", None)
        before = Release(root, env, git("rev-parse", "--verify", "--end-of-options", baseline + "^{commit}"))
        after = Release(root, env, git("rev-parse", "HEAD"))
        report = {"prior": before.sha, "candidate": after.sha, "schema": after.upgrade(), "completed": False}
        command = ["redis-server", "--bind", "127.0.0.1", "--port", str(number), "--save", "",
                   "--appendonly", "no", "--dir", str(root)]
        with process(command, root, env) as server, redis.from_url(env["REDIS_URL"]) as queue:
            wait(lambda: queue.info("server").get("process_id") == server.pid, "Private Redis unavailable", 5)
            with after.api() as setup:
                seed(root, env, after, setup)
            after.env["TENANT_KEYRING_JSON"] = json.dumps({ORG: {**ring, "current": "rotated"}})
            with before.api() as old, after.api() as new:
                exercise(old, new, report)
        receipt = output / f"timings-{env['E2E_RUN_ID']}.json"
        receipt.write_text(json.dumps(report, indent=2) + "\n")
        print(receipt)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prior", required=True, help="A trusted local commit with compatible tenant controls")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    run(args.output, args.prior)
