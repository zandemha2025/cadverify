"""Check a signed-workspace queue trace and compare independently pinned U09 receipts."""

import argparse
import json
import math
import os
import re
import sys
from hashlib import sha256
from pathlib import Path
from statistics import median

FIXTURE = dict(rows=1000, drafts=999, route="/app/decisions?site=Plant%20North&status=draft&offset=500",
               page_size=50, occurrence="Gauge 0538")
METRICS = ("ready", "select", "restore")
WIDTHS = (1280, 320)
TRACE = "queue/queue-1000.json"


def require(condition):
    if not condition:
        raise ValueError("Incomplete or inconsistent queue measurement")


def canonical(data):
    return json.dumps(data, allow_nan=False, separators=(",", ":"), sort_keys=True).encode()


def protocol():
    files = (
        "queue-browser.mjs", "queue_fixture.py", "approved-use.mjs", "decision_fixture.py", "workspace-browser.mjs",
    )
    sources = {name: sha256(Path(__file__).with_name(name).read_bytes()).hexdigest() for name in files}
    return sha256(canonical(sources)).hexdigest()


def measure(trials):
    require(isinstance(trials, list) and len(trials) == 14)
    medians = {}
    for group, width in enumerate(WIDTHS):
        samples = trials[group * 7:group * 7 + 7]
        for index, trial in enumerate(samples):
            ms = trial["ms"]
            require(set(ms) == set(METRICS))
            for t in ms.values():
                require(type(t) in (float, int) and math.isfinite(t) and t > 0 and t == round(t, 3))
            expected = dict(width=width, index=index, mode="history" if index == 6 else "link",
                            before=True, opened=True, refreshed=True if index == 6 else None, after=True, ms=ms)
            require(canonical(trial) == canonical(expected))
        medians[str(width)] = {k: median(row["ms"][k] for row in samples[1:6]) for k in METRICS}
    return medians


def summary(report, revision, tree, run_id, attempt):
    for value, pattern in ((revision, "[0-9a-f]{40}"), (tree, "[0-9a-f]{40}"),
                           (run_id, "[1-9][0-9]{0,19}"), (attempt, "[1-9][0-9]{0,19}")):
        require(isinstance(value, str) and re.fullmatch(pattern, value))
    env = report["environment"]
    require(set(env) == {"platform", "arch", "cores", "chromium", "node"})
    require(env["platform"] in ("linux", "darwin") and env["arch"] in ("x64", "arm64"))
    require(type(env["cores"]) is int and env["cores"] > 0)
    require(all(re.fullmatch(r"[0-9]+(?:\.[0-9]+){2,3}", env[k]) for k in ("chromium", "node")))
    expected = dict(revision=revision, run_id=run_id, attempt=attempt, fixture=FIXTURE,
                    environment=env, trials=report["trials"])
    require(canonical(report) == canonical(expected))
    checks = dict(fixture=FIXTURE, environment=env, protocol_sha256=protocol(), warm_trials_per_width=5,
                  verified_returns=len(report["trials"]), medians_ms=measure(report["trials"]), comparison="not_run")
    data = dict(version=1, kind="queue", authority=False, tree=tree, revision=revision, run_id=run_id,
                attempt=attempt, report=report, checks=checks)
    return {**data, "sha256": sha256(canonical(data)).hexdigest()}


def verify_summary(data, revision, tree, run_id, attempt):
    expected = summary(data["report"], revision, tree, run_id, attempt)
    require(canonical(data) == canonical(expected))
    return expected["checks"]


def compare(before, after, before_sha256, after_sha256):
    """Use pins from the two independently verified package summaries, never from the candidate traces."""
    for data, pin in ((before, before_sha256), (after, after_sha256)):
        require(data["sha256"] == pin)
        verify_summary(data, data["revision"], data["tree"], data["run_id"], data["attempt"])
    require(before["revision"] != after["revision"] and before["run_id"] != after["run_id"])
    require(before["checks"]["environment"] == after["checks"]["environment"])
    changes = {}
    for width, row in before["checks"]["medians_ms"].items():
        changes[width] = {}
        for metric, old in row.items():
            new = after["checks"]["medians_ms"][width][metric]
            changes[width][metric] = dict(before_ms=old, after_ms=new, percent=round(100 * (new / old - 1), 4),
                                          investigate=round(new * 1000) * 5 > round(old * 1000) * 6)
    return dict(before=before_sha256, after=after_sha256, medians=changes)


def unique(pairs):
    data = dict(pairs)
    require(len(data) == len(pairs))
    return data


def read(path):
    require(path.is_file() and not path.is_symlink())
    raw = path.read_bytes()
    return json.loads(raw, object_pairs_hook=unique), sha256(raw).hexdigest()


def collect(folder, revision, tree):
    status, _ = read(folder / "status.json")
    report, digest = read(folder / TRACE)
    require(status["passed"] is True and status["journeys"]["queue"]["passed"] is True)
    require(status["artifacts"][TRACE] == digest and status["source"] == revision and status["tree"] == tree)
    require(os.environ["GITHUB_SHA"] == revision)
    return summary(report, revision, tree, os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    capture = commands.add_parser("collect")
    capture.add_argument("folder", type=Path)
    capture.add_argument("output", type=Path)
    capture.add_argument("--revision", required=True)
    capture.add_argument("--tree", required=True)
    comparison = commands.add_parser("compare")
    for key in ("before", "after"):
        comparison.add_argument(key, type=Path)
        comparison.add_argument(f"--{key}-sha256", required=True)
    args = parser.parse_args()
    try:
        if args.action == "collect":
            receipt = collect(args.folder, args.revision, args.tree)
            with args.output.open("xb") as target:
                target.write(canonical(receipt) + b"\n")
            print(json.dumps(receipt["checks"], indent=2))
        else:
            result = compare(read(args.before)[0], read(args.after)[0], args.before_sha256, args.after_sha256)
            print(json.dumps(result, indent=2))
        return 0
    except (OSError, KeyError, ValueError, TypeError, OverflowError, RecursionError):
        print("Queue evidence is missing, inconsistent or not comparable.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
