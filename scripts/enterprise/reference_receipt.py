"""Run the complete public corpus on the built Linux image and recheck its E02 receipt."""

import io
import json
import math
import os
import re
import sys
from contextlib import redirect_stdout
from pathlib import Path

import nist
import reference_corpus as corpus


def canonical(value):
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()


def probe_hashes():
    return {p.name: corpus.sha(p.read_bytes()) for p in (Path(corpus.__file__), Path(nist.__file__))}


def compare_source(image, expected):
    """Compare the image to a separate read-only Git archive without overlaying /app/src."""
    def files(root):
        return {p.relative_to(root): corpus.sha(p.read_bytes()) for p in root.rglob("*")
                if p.is_file() and "__pycache__" not in p.parts}

    source = files(expected)
    if not source or files(image) != source:
        raise ValueError("Image source differs from the requested Git revision")


def check_probe(probe):
    seconds = probe["elapsed_s"]
    peak = probe["peak_single_process_bytes"]
    if (type(probe["exit"]) is not int or probe["exit"] != 0
            or type(seconds) not in (float, int) or not math.isfinite(seconds) or seconds <= 0
            or type(peak) is not int or peak <= 0):
        raise ValueError("Missing measurements or abnormal process exit")


def check_report(report, revision):
    expected = dict(schema=2, authority=False, parser_revision=revision, archive_sha256=nist.EXPECTED,
                    manifest_sha256=corpus.PINNED,
                    probe_sha256=probe_hashes(), outcome="pass", blocked_families=[], native_exits=0,
                    qualified_estimates=0, annotation_review="unreviewed")
    image = report["worker_image"]
    if (canonical({k: report[k] for k in expected}) != canonical(expected)
            or not isinstance(image, str) or not re.fullmatch(r"sha256:[a-f0-9]{64}", image)
            or not report["platform"].startswith("Linux-")
            or not all(report["versions"].get(k) for k in ("python", "cadquery-ocp", "gmsh", "trimesh", "numpy"))):
        raise ValueError("Expected this revision's Linux worker and pinned reference corpus")

    cases = corpus.read_manifest()["cases"]
    counts = dict(cases=len(cases), step_recoveries=0, ap242=0, refusals=0, native_exits=0, worker_image=image)
    for case, row in zip(cases, report["cases"], strict=True):
        fields = ("id", "sha256", "family", "split", "drawing_sha256")
        if (any(row.get(k) != case.get(k) for k in fields) or row["issues"] != []
                or corpus.assess(case, row)):
            raise ValueError("Missing, substituted or failed reference case")
        production = row["production"]
        check_probe(production)
        if case["expected"] != "geometry":
            counts["refusals"] += 1
        if case["representation"] in ("STEP", "AP203", "AP242"):
            check_probe(row["reference"])
            check_probe(row["annotations"])
            for result in (production, production["recovery"]):
                attempts = result["attempts"]
                if not attempts or any(code != 0 for attempt in attempts for code in attempt["exit_codes"]):
                    raise ValueError("Missing attempt or failed subprocess")
                stages = [item["stage"] for item in attempts[-1]["stages"]]
                if not stages or stages[0] != "representation" or stages[-1] != "return":
                    raise ValueError("Missing final STEP worker trace")
            counts["step_recoveries"] += 1
            counts["ap242"] += int(case["representation"] == "AP242")
    return counts


def summary(report, revision, tree, run_id, attempt):
    for value, pattern in ((revision, "[a-f0-9]{40}"), (tree, "[a-f0-9]{40}"),
                           (run_id, "[1-9][0-9]{0,19}"), (attempt, "[1-9][0-9]{0,19}")):
        if not isinstance(value, str) or not re.fullmatch(pattern, value):
            raise ValueError("Invalid native proof identity")
    data = dict(version=1, kind="native-image", authority=False, revision=revision, tree=tree,
                run_id=run_id, attempt=attempt, report=report, checks=check_report(report, revision))
    return {**data, "sha256": corpus.sha(canonical(data))}


def verify_summary(data, revision, tree, run_id, attempt):
    """Repeat the comparisons at the package join, including paired recovery meshes and direct PMI links."""
    expected = summary(data["report"], revision, tree, run_id, attempt)
    if canonical(data) != canonical(expected):
        raise ValueError("Native receipt differs from the expected run")
    return expected["checks"]


def worker():
    compare_source(Path("/app/src"), corpus.ROOT / "backend/src")
    with redirect_stdout(io.StringIO()) as out:
        code = corpus.run(corpus.ROOT / "PMI.zip", None)
    if code:
        print(out.getvalue())
        return code
    data = summary(json.loads(out.getvalue()), os.environ["REFERENCE_PARSER_REVISION"],
                   os.environ["REFERENCE_TREE"], os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"])
    print(canonical(data).decode())
    return 0


def unique(pairs):
    result = dict(pairs)
    if len(pairs) != len(result):
        raise ValueError("Duplicate native proof field")
    return result


def main(args):
    try:
        if args == ["--worker"]:
            return worker()
        if len(args) != 6 or args[2::2] != ["--image", "--tree"]:
            raise ValueError("Expected input, output, image ID and tree")
        data = json.loads(Path(args[0]).read_bytes(), object_pairs_hook=unique)
        checks = verify_summary(data, os.environ["GITHUB_SHA"], args[5],
                                os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"])
        if checks["worker_image"] != args[3]:
            raise ValueError("Expected the just-built image ID")
        with Path(args[1]).open("xb") as target:
            target.write(canonical(data) + b"\n")
        print(canonical(checks).decode())
        return 0
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, OverflowError, RecursionError):
        print("Native E02 evidence is missing, invalid or from another run.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
