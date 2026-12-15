"""Collect both local exercises or verify an existing bundle against an independent SHA-256."""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp

import incident_review
import recovery_receipt
import release_checkpoint
import release_shares
from incident_review import encode, recovery_checks
from release_identity import (
    INTERMEDIATE_SCHEMA,
    MIGRATIONS,
    RECOVERY,
    PRIOR,
    PRIOR_SCHEMA,
    WORKER_SCHEMA,
    rehearsal_web,
    sweep_ok,
)
from release_policy import REQUIRED, ROLES, digest, load, release_ready, utc, window

PHASES = {
    "prior": ("prior", "prior", "prior", "prior"),
    "prior_bridge": ("prior", "prior", "prior", "bridge"),
    "prior_expanded": ("prior", "prior", "prior", "candidate"),
    "new_worker_prior_api": ("prior", "prior", "candidate", "candidate"),
    "stale_worker": ("candidate", "candidate", "prior", "candidate"),
    "stopped": ("candidate", "candidate", None, "candidate"),
    "backlog": ("candidate", "candidate", None, "candidate"),
    "stale_web": ("prior", "candidate", "candidate", "candidate"),
    "aligned": ("candidate", "candidate", "candidate", "candidate"),
    "drained": ("candidate", "candidate", "candidate", "candidate"),
    "rollback": ("prior", "prior", "prior", "candidate"),
    "recovered": ("candidate", "candidate", "candidate", "candidate"),
    "fallback": ("recovery", "recovery", "recovery", "recovery"),
    "restored": ("recovery", "recovery", "recovery", "recovery"),
}
FILES = ("recovery-*.json", "postgres-restore-drill-*.json", "incident.json", "release-*.json")
ERRORS = (OSError, KeyError, IndexError, ValueError, TypeError, AttributeError, RecursionError, OverflowError)


def _hash(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) is not None


def _worker_observed(probe, manifest, seen):
    if not manifest:
        return probe is None
    if not isinstance(probe, dict):
        return False
    challenge = probe.get("challenge_sha256")
    if not _hash(challenge) or challenge in seen:
        return False
    seen.add(challenge)
    return (probe.get("release") == manifest["release"] and probe.get("process_matched") is True
            and _hash(probe.get("source_sha256")) and probe["source_sha256"] == manifest.get("worker_source_sha256"))


def compatible_builds(receipt):
    """Only accept three distinct builds, with the recovery build on the reviewed migration tree."""
    builds = [receipt.get(k) for k in ("prior", "candidate", "recovery")]
    if not all(isinstance(m, dict) for m in builds):
        return False
    _, candidate, recovery = builds
    if (recovery.get("release") != RECOVERY or recovery.get("schema") != WORKER_SCHEMA
            or recovery.get("migrations") != MIGRATIONS or candidate.get("migrations") != MIGRATIONS):
        return False
    for key in ("requirements_lock", "frontend_lock"):
        if not _hash(candidate.get(key)) or candidate[key] != recovery.get(key):
            return False
    for key in ("release", "api_source_tree", "web_source_tree", "web_app_tree",
                "worker_source_sha256", "web_build_sha256"):
        values = [m.get(key) for m in builds]
        size = 64 if key.endswith("sha256") else 40
        if (not all(isinstance(v, str) and re.fullmatch(f"[a-f0-9]{{{size}}}", v) for v in values)
                or len(set(values)) != len(values)):
            return False
    return True


def _sweeps_observed(sweeps):
    return (isinstance(sweeps, dict) and sweep_ok(sweeps.get("startup"), 1)
            and sweep_ok(sweeps.get("direct"), 0) and sweeps.get("advanced_once") is True)


def _result_matches(receipt):
    pairs = {"rollback_result": "candidate_result", "expanded_read": "prior_result",
             "fallback_result": "candidate_result", "fallback_later": "rollback_write",
             "restored_result": "candidate_result", "restored_prior": "prior_result"}
    if any(encode(receipt.get(a)) != encode(receipt.get(b)) for a, b in pairs.items()):
        return False
    results = [receipt.get(k) for k in ("prior_result", "compatible_result", "expanded_write",
                                        "candidate_result", "rollback_write", "restored_write")]
    if not all(isinstance(r, dict) and type(r.get("analysis_id")) is int and r["analysis_id"] > 0
               and type(r.get("persisted_rows")) is int and r["persisted_rows"] == 1
               and _hash(r.get("csv_sha256")) and _hash(r.get("mesh_sha256")) for r in results):
        return False
    # The two clusters can allocate the same next ID to two different uploads.
    ids = [r["analysis_id"] for r in results]
    return (len(set(ids[:-1])) == 5 and ids[-1] not in ids[:-2]
            and len({r["mesh_sha256"] for r in results}) == len(results)
            and len({r["csv_sha256"] for r in results}) == len(results))


def release_checks(receipt, sha):
    issues = []
    if (
        receipt["kind"] != "simulation"
        or receipt["decision"] != "hold"
        or receipt["completed"] is not True
        or receipt["candidate"]["release"] != sha
        or receipt["prior"]["release"] != PRIOR or sha in (PRIOR, rehearsal_web(PRIOR))
        or receipt["prior"]["schema"] != PRIOR_SCHEMA
        or receipt.get("bridge", {}).get("schema") != INTERMEDIATE_SCHEMA
        or receipt["bridge"].get("candidate_allowed") is not False
        or receipt["candidate"]["schema"] != WORKER_SCHEMA
        or receipt["missing_external_evidence"] != list(REQUIRED)
        or receipt["pending_reviewers"] != list(ROLES)
        or not receipt["exceptions"]
        or not receipt["dependencies"]
    ):
        issues.append("scope_or_outstanding_approval")
    if not release_shares.verified(receipt.get("legacy_shares")):
        issues.append("legacy_shares")
    if not _sweeps_observed(receipt.get("sweeps")):
        issues.append("release_sweep")
    if not _sweeps_observed(receipt.get("restored_sweeps")):
        issues.append("restored_sweeps")
    if (not release_checkpoint.verified(receipt.get("checkpoint"))
            or receipt["checkpoint"]["sources"] != 4
            or not release_checkpoint.confirmed_drained(receipt.get("source_drain"))
            or not release_checkpoint.confirmed_drained(receipt.get("restored_drain"))):
        issues.append("checkpoint")
    if encode(receipt.get("isolation")) != encode({"later_on_primary": 1, "later_on_restore": 0,
                                                   "fresh_on_primary": 0, "fresh_on_restore": 1}):
        issues.append("isolation")
    if not compatible_builds(receipt):
        issues.append("recovery_build")
        if not isinstance(receipt.get("recovery"), dict):
            return issues
    for key in ("prior", "candidate", "recovery"):
        manifest = receipt[key]
        web = manifest.get("web_probe") or {}
        if (
            not all(_hash(manifest.get(k)) for k in (
                "requirements_lock", "frontend_lock", "worker_source_sha256", "web_build_sha256",
            ))
            or not re.fullmatch("[0-9a-f]{40}", manifest.get("web_source_tree", ""))
            or manifest.get("web_release") != rehearsal_web(manifest["release"])
            or web.get("release") != manifest.get("web_release") or web.get("http") != 200
            or not _hash(web.get("scripts_sha256"))
            or type(web.get("scripts")) is not int or web["scripts"] < 1
            or receipt[key]["signed_build_provenance"]
            or receipt[key]["image_digests"]
        ):
            issues.append("build_evidence")
    if receipt["prior"].get("web_build_sha256") == receipt["candidate"].get("web_build_sha256"):
        issues.append("build_evidence")
    observations = receipt["observations"]
    if set(observations) != set(PHASES):
        return [*issues, "missing_or_unexpected_release_phase"]
    seen = set()
    last = utc(receipt["at"])
    for phase, (web, api, worker, schema) in PHASES.items():
        obs = observations[phase]
        expected_http = 503 if not worker else 200
        expected_workers = receipt[worker]["release"] if worker else None
        expected_admission = phase in ("prior", "aligned", "drained", "recovered", "fallback", "restored")
        head = receipt[schema]["schema"]
        target = receipt[api]["release"] if api == worker else sha
        admitted = release_ready(obs, target, head, rehearsal=True)
        if target == PRIOR and head != PRIOR_SCHEMA:
            if not admitted:
                issues.append("health_identity:" + phase)
            admitted = False
        when = utc(obs["observed_at"])
        if not obs.get("web_probe") or obs["web_probe"] != receipt[web].get("web_probe"):
            issues.append("web_identity:" + phase)
        if "worker_probe" not in obs or not _worker_observed(obs["worker_probe"], receipt.get(worker), seen):
            issues.append("worker_identity:" + phase)
        if api != "prior" and (
            obs.get("reported_schema") != head or "heartbeat_release" not in obs
            or obs["heartbeat_release"] != (receipt[api]["release"] if worker == api else None)
        ):
            issues.append("health_identity:" + phase)
        if (
            obs["web"] != rehearsal_web(receipt[web]["release"])
            or obs["api"] != receipt[api]["release"]
            or obs["worker"] != expected_workers
            or obs["schema"] != head
            or obs["health_http"] != expected_http
            or obs["deep_http"] != expected_http
            or obs["healthy"] is not bool(worker)
            or (obs.get("state") == "ok") != bool(worker)
            or type(obs["depth"]) is not int or obs["depth"] < 0
            or obs["admitted"] is not admitted
            or admitted is not expected_admission
            or when < last
        ):
            issues.append("traffic:" + phase)
        last = when
    rollback = observations["rollback"]
    recovered = observations["recovered"]
    if (observations["stopped"]["depth"] != 0 or observations["backlog"]["depth"] < 1
            or any(observations[phase]["depth"] != 0 for phase in ("recovered", "fallback", "restored"))
            or observations["drained"]["depth"] != 0 or rollback["depth"] != 0):
        issues.append("queue")
    startup = receipt.get("rollback_startup")
    if (
        not isinstance(startup, dict)
        or startup.get("exit_code") != 255 or startup.get("refused_revision") != WORKER_SCHEMA
        or startup.get("schema_after") != WORKER_SCHEMA
        or type(startup.get("depth")) is not int or startup["depth"] != 0
        or not startup.get("observed_at") or not rollback.get("web_started_at") or not recovered.get("web_started_at")
        or not (utc(observations["drained"]["observed_at"]) < utc(startup["observed_at"])
                < utc(rollback["web_started_at"]) <= utc(rollback["observed_at"])
                < utc(recovered["web_started_at"]) <= utc(recovered["observed_at"]))
    ):
        issues.append("rollback_startup")
    for earlier, later in (("recovered", "fallback"), ("fallback", "restored")):
        start = observations[later].get("web_started_at")
        if not start or not (utc(observations[earlier]["observed_at"]) < utc(start)
                             <= utc(observations[later]["observed_at"])):
            issues.append("restore_sequence")
    for phase in ("prior", "candidate", "rollback", "fallback", "restored"):
        if receipt.get("proxy", {}).get(phase) != {
            "anonymous_http": 401, "session_http": 200, "csv_sha256": receipt[phase + "_result"]["csv_sha256"]
        }:
            issues.append("proxy:" + phase)
    if not _result_matches(receipt):
        issues.append("result_or_duplicate")
    elif recovery_receipt.reopened_originals(receipt) != 6:
        issues.append("originals")
    sample = receipt["diagnostic"]
    end = utc(sample["minute"]) + timedelta(minutes=1)
    scored = window([sample], end, 60000)
    if (
        sample["admitted"] is not False
        or sample["outcome"] != "completed"
        or scored != receipt["illustrative_window"]
        or scored["bad_by_reason"]["closed"] != 1
    ):
        issues.append("outage_scoring")
    return issues


def read_receipts(directory, patterns=FILES):
    receipts = []
    for pattern in patterns:
        paths = list(directory.glob(pattern))
        if len(paths) != 1:
            raise ValueError("Missing or duplicated receipt")
        receipts.append(load(paths[0]))
    if directory.joinpath("recovery-" + receipts[1]["run_id"] + ".json") != next(directory.glob(FILES[0])):
        raise ValueError("Different recovery runs")
    return receipts


def _incident_controls(recovery, side, incident):
    controls = [
        ({"recipients": 2}, "unexpected_recipient_or_release"),
        ({"sent": True}, "internal_notice"),
        ({"restored_releases": [dict(incident["restored_releases"][0], authorized=False)]},
         "drawing_or_restored_release"),
    ]
    for change, expected in controls:
        if expected not in recovery_checks(recovery, side, {**incident, **change}):
            raise ValueError("Incident review accepted a changed receipt")
    return len(controls)


def _workflow(identity):
    return dict(zip(("commit", "tree", "run_id", "run_attempt"), identity, strict=True))


def recovery_summary(directory, identity, release_report, release_sha256):
    if (
        not isinstance(release_report, dict)
        or release_report.get("identity") != _workflow(identity)
        or not _hash(release_sha256)
        or digest(encode(release_report)) != release_sha256
        or release_checks(release_report, identity[0])
    ):
        raise ValueError("Incomplete release or restore rehearsal")
    files = inventory(directory, bundle=False)
    report, side, incident = read_receipts(directory, FILES[:3])
    run = side["run_id"]
    if (
        not re.fullmatch("[0-9a-f]{12}", run)
        or set(files) != {f"recovery-{run}.json", f"postgres-restore-drill-{run}.json", "incident.json"}
        or not report["scope"].startswith("Synthetic local")
        or incident["kind"] != "simulation"
        or recovery_checks(report, side, incident)
    ):
        raise ValueError("Incomplete recovery or incident evidence")
    checks = {
        "S11": recovery_receipt.release_counts(release_report),
        "S09": {
            "Restored tables reconciled": len(incident["comparison"]["consistent"]),
            "Restrictions replayed": sum(report["earlier_restrictions_replayed"].values()),
            "Deliberate changes refused": len(report["refused_changes"]),
        },
        "S10": {
            "Recipients traced": incident["recipients"],
            "Original and replacement transfers reconciled": incident["all_releases"],
            "Withdrawn access paths refused": len(incident["invitations"][0]["denied"]),
            "Restored transfers authorized": len(incident["restored_releases"]),
            "Altered incident records refused": _incident_controls(report, side, incident),
        },
    }
    if inventory(directory, bundle=False) != files:
        raise ValueError("Recovery receipts changed during review")
    joined = digest(encode({"tenant": files, "release": release_sha256}))
    return recovery_receipt.summary(*identity, joined, checks)


def _identity(expected):
    def git(*args):
        return subprocess.check_output(
            ["git", *args], cwd=incident_review.ROOT, stderr=subprocess.DEVNULL, text=True
        ).strip()

    revision, tree = git("rev-parse", "HEAD", "HEAD^{tree}").splitlines()
    run, attempt = os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"]
    if (
        os.environ.get("GITHUB_ACTIONS") != "true"
        or expected != os.environ.get("GITHUB_SHA")
        or revision != expected
        or not all(re.fullmatch("[1-9][0-9]{0,19}", value) for value in (run, attempt))
    ):
        raise ValueError("Recovery requires the exact hosted run")
    git("diff", "--quiet", "HEAD", "--", "backend", "scripts/enterprise", "scripts/ops")
    return revision, tree, run, attempt


def _capture(directory):
    # Capture in a child so PostgreSQL tools and pytest cannot publish their raw output.
    subprocess.run(
        [sys.executable, "-B", "-c",
         "import sys, incident_review; from pathlib import Path; incident_review.capture(Path(sys.argv[1]))",
         str(directory)],
        cwd=Path(__file__).resolve().parent, env={"PATH": os.environ["PATH"]}, check=True,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


def _rehearse_release(folder, identity):
    # Keep the database lab, generated files and all subprocess output in one private job.
    import release_drill

    revision = identity[0]
    release_drill.run(folder, candidate=revision, identity=_workflow(identity))
    report = release_drill.verify(folder, revision)
    with (folder / "verified").open("x", encoding="ascii") as destination:
        destination.write(digest(encode(report)))


def _capture_release(directory, identity):
    directory.mkdir(mode=0o700)
    child = subprocess.run(
        [sys.executable, "-B", "-c",
         "import sys; from pathlib import Path; from operations_drill import _rehearse_release; "
         "_rehearse_release(Path(sys.argv[1]), sys.argv[2:])", str(directory), *identity],
        cwd=Path(__file__).resolve().parent, env={"PATH": os.environ["PATH"]},
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    names = inventory(directory, bundle=False)
    reports = [name for name in names if re.fullmatch(r"release-[a-f0-9]{12}[.]json", name)]
    if len(reports) != 1:
        raise ValueError("Missing or ambiguous release receipt")
    report = load(directory / reports[0])
    if child.returncode:
        # Only a fixed phase name can reach the hosted log, even if the child failed.
        last = next((label for label in reversed(PHASES) if label in report.get("observations", {})), "setup")
        print("Release rehearsal stopped after", last, file=sys.stderr)
        raise ValueError("Private release rehearsal incomplete")
    if set(names) != {reports[0], "verified"}:
        raise ValueError("Unexpected private release files")
    pin = (directory / "verified").read_text(encoding="ascii")
    if pin != digest(encode(report)) or inventory(directory, bundle=False) != names:
        raise ValueError("The private report changed after replay")
    return report, pin


def hosted_recovery(output, expected):
    identity = _identity(expected)
    if output.exists() or output.is_symlink():
        raise ValueError("Use a fresh recovery output")
    with TemporaryDirectory(prefix="sc-private-receipts-") as temp:
        tenant = Path(temp) / "tenant"
        tenant.mkdir(mode=0o700)
        _capture(tenant)
        report, pin = _capture_release(Path(temp) / "release", identity)
        summary = recovery_summary(tenant, identity, report, pin)
    recovery_receipt.verify_summary(summary, *_identity(expected))
    with output.open("xb") as file:
        file.write(encode(summary))


def review(directory, sha, errors):
    blockers = list(errors)
    receipts = []
    try:
        recovery, side, incident, release = read_receipts(directory)
        blockers.extend(recovery_checks(recovery, side, incident))
        blockers.extend(release_checks(release, sha))
        receipts = [recovery, incident, release]
    except ERRORS:
        blockers.append("missing_or_invalid_receipt")
    return blockers, receipts


def inventory(directory, *, bundle=True):
    files = {}
    for path in sorted(directory.iterdir()):
        if path.is_symlink() or not path.is_file():
            raise ValueError("Only regular local receipts are expected")
        if not bundle or path.name not in {"review.html", "index.json"}:
            files[path.name] = digest(path.read_bytes())
    return files


def evaluate(directory, sha, errors):
    from operations_report import render

    blockers, receipts = review(directory, sha, errors)
    manifest = {
        "version": 1,
        "kind": "simulation",
        "decision": "hold",
        "candidate": sha,
        "errors": errors,
        "checks_failed": blockers,
        "completed": not blockers,
        "files": inventory(directory),
        "pending_reviewers": list(ROLES),
    }
    try:
        page = render(manifest, *receipts).encode()
    except ERRORS:
        manifest["checks_failed"].append("unreadable_receipt")
        manifest["completed"] = False
        page = render(manifest).encode()
    return {**manifest, "review_sha256": digest(page)}, page


def seal(directory, sha, errors):
    data, page = evaluate(directory, sha, errors)
    with (directory / "review.html").open("xb") as result:
        result.write(page)
    with (directory / "index.json").open("xb") as index:
        index.write(encode(data))
    return data, digest(encode(data))


def verify(directory, pin):
    index = directory / "index.json"
    if index.is_symlink() or not index.is_file() or digest(index.read_bytes()) != pin:
        raise ValueError("The independent digest does not match")
    stored = load(index)
    hashes = inventory(directory)
    if hashes != stored["files"]:
        raise ValueError("Receipts changed")
    data, _ = evaluate(directory, stored["candidate"], stored["errors"])
    # Replay the decision, but verify the original HTML against its pinned digest.
    # Later copy or layout edits must not invalidate an intact historical record.
    data["review_sha256"] = digest((directory / "review.html").read_bytes())
    if encode(data) != encode(stored):
        raise ValueError("Review changed or no longer reproduces")
    return data


def collect(directory):
    import release_drill

    sha = release_drill.git("rev-parse", "HEAD")
    errors = []
    for phase, action in [
        ("recovery", lambda: incident_review.capture(directory)),
        ("release", lambda: release_drill.run(directory, candidate=sha)),
    ]:
        try:
            action()
        except (
            *ERRORS,
            RuntimeError,
            SystemExit,
            subprocess.SubprocessError,
            release_drill.httpx.HTTPError,
            release_drill.redis.RedisError,
        ) as exc:
            # Keep diagnostics on the operator's terminal. Do not copy subprocess output into the report.
            issue = f"{phase}:{type(exc).__name__}"
            print("Exercise failed", issue, file=sys.stderr)
            errors.append(issue)
    return seal(directory, sha, errors)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="mode", required=True)
    run = commands.add_parser("run")
    run.add_argument("--output", required=True, type=Path)
    recovery = commands.add_parser("recovery", help="Check S09 through S11 in a disposable hosted job")
    recovery.add_argument("--output", required=True, type=Path)
    recovery.add_argument("--expect", required=True)
    check = commands.add_parser("verify")
    check.add_argument("folder", type=Path)
    check.add_argument("--sha256", required=True)
    args = parser.parse_args()
    if args.mode == "recovery":
        try:
            hosted_recovery(args.output, args.expect)
        except (*ERRORS, subprocess.SubprocessError):
            print("Recovery or incident rehearsal incomplete. Keep admission on hold.", file=sys.stderr)
            return 2
        print("Synthetic recovery and incident checks passed. Admission remains on hold.")
        return 0
    try:
        if args.mode == "run":
            args.output.mkdir(parents=True, exist_ok=True)
            directory = Path(mkdtemp(prefix="rehearsal-", dir=args.output))
            print(f"Bundle {directory}", flush=True)
            record, pin = collect(directory)
            print(f"Retain independently SHA256 {pin}")
        else:
            record = verify(args.folder, args.sha256)
            print("Receipts and review match the independently supplied digest.")
    except ERRORS:
        print("Evidence missing, altered or unreadable. Keep the environment offline.", file=sys.stderr)
        return 2
    print(
        "Local exercise completed." if record["completed"] else "Local exercise incomplete.",
        "Admission remains on hold.",
    )
    return 0 if record["completed"] else 1


if __name__ == "__main__":
    sys.exit(main())
