"""Compare the bushing analysis in fresh, offline Linux workers."""

import argparse
import hashlib
import json
import math
import platform
import signal
import statistics
import subprocess
import tarfile
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "backend/tests/assets/bushing-1mm-wall.step"
PINNED = "c6c45b989fed0c347f45a7ff03338cf6626325f163e812e5f1f70d8fbf5270fa"
METHODS = ("exhaustive", "current")
METRICS = ("analysis_cpu_s", "pricing_cpu_s", "peak_rss_bytes")


def measure(method):
    data = FIXTURE.read_bytes()
    if hashlib.sha256(data).hexdigest() != PINNED:
        raise ValueError("Unexpected bushing fixture")

    import resource

    import gmsh
    import numpy as np
    import trimesh
    from src.analysis.processes import checks
    from src.api import routes
    from src.costing import EstimateOptions, estimate_decision, report_to_dict

    if not hasattr(checks, "_enclosed_facets"):
        raise ValueError("Select a revision with bounded facet checks")
    facets = 0

    def exhaustive(ctx, origins, u, v):
        nonlocal facets
        facets = len(origins)
        starts = np.repeat(origins, 4, axis=0)
        directions = np.stack((u, -u, v, -v), axis=1).reshape(-1, 3)
        hits = np.empty(len(starts), dtype=bool)
        for i in range(0, len(starts), 64):
            hits[i : i + 64] = ctx.mesh.ray.intersects_any(starts[i : i + 64], directions[i : i + 64])
        return np.flatnonzero(hits.reshape(-1, 4).all(axis=1))

    if method == "exhaustive":
        checks._enclosed_facets = exhaustive

    mesh, _ = routes._parse_mesh(data, FIXTURE.name)
    if len(mesh.faces) <= 150_000 or type(mesh.ray).__module__ != "trimesh.ray.ray_triangle":
        raise ValueError("Expected the fine bushing mesh with the portable ray engine")
    start = time.process_time()
    result, analysed, ctx = routes._run_cost_engine_ctx(mesh.copy(), FIXTURE.name)
    checked = time.process_time() - start
    options = EstimateOptions(
        quantities=[1, 100, 10000],
        material_class="polymer",
        material_class_is_user=False,
        region="US",
        region_is_user=False,
    )
    start = time.process_time()
    report = report_to_dict(estimate_decision(result, analysed, ctx.features, options))
    priced = time.process_time() - start
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    codes = {issue.code for score in result.process_scores for issue in score.issues}
    wall = ctx.maximum_inscribed_diameter
    if (
        (method == "exhaustive" and not facets)
        or len(ctx.mesh.faces) != len(mesh.faces)
        or codes & {"WIRE_CANNOT_REACH", "ANALYSIS_PARTIAL"}
        or wall is None
        or not 0.99 <= wall <= 1.01
        or report["status"] != "OK"
        or not report["estimates"]
    ):
        raise ValueError("The bushing check or estimate was incomplete")
    response = routes._to_response(result, ctx.features, wall_thickness=ctx.wall_thickness)
    payload = json.dumps({"result": response, "report": report}, sort_keys=True, default=str).encode()
    return {
        "analysis_cpu_s": checked,
        "pricing_cpu_s": priced,
        "peak_rss_bytes": peak * 1024,
        "identity": {
            "fixture_sha256": PINNED,
            "architecture": platform.machine(),
            "python": platform.python_version(),
            "gmsh": gmsh.__version__,
            "trimesh": trimesh.__version__,
            "numpy": np.__version__,
            "faces": len(mesh.faces),
            "inscribed_diameter_mm": wall,
            "process_scores": len(result.process_scores),
            "estimates": len(report["estimates"]),
            "wall_sha256": hashlib.sha256(ctx.wall_thickness.tobytes()).hexdigest(),
            "api_sha256": hashlib.sha256(payload).hexdigest(),
        },
    }


def compare(command: list[str]) -> dict:
    trials = []
    report = {"trials": trials}
    for method in METHODS * 5:
        child = subprocess.run(
            [*command, "--trial", method],
            stdout=subprocess.PIPE,
            text=True,
            check=False,
        )
        row = {"method": method, "exit_code": child.returncode}
        trials.append(row)
        if child.returncode:
            return report | {"error": f"{method} worker exited with {child.returncode}"}
        try:
            sample = json.loads(child.stdout)
            identity = sample["identity"]
            if not all(identity.get(key) for key in ("api_sha256", "wall_sha256")):
                raise ValueError
            for key in METRICS:
                value = sample[key]
                if type(value) not in (float, int) or value <= 0 or not math.isfinite(value):
                    raise ValueError
                row[key] = value
        except (ValueError, KeyError, AttributeError, TypeError, OverflowError):
            return report | {"error": "Missing worker result"}
        if identity != report.setdefault("identity", identity):
            return report | {"error": "Input or output changed", "mismatch": identity}
    summary = {}
    for method in METHODS:
        summary[method] = {}
        for key in METRICS:
            values = [row[key] for row in trials if row["method"] == method]
            summary[method][key] = {
                "min": min(values),
                "median": statistics.median(values),
                "max": max(values),
            }
    return report | {"summary": summary}


def run(image, revision):
    image_id = subprocess.check_output(
        ["docker", "image", "inspect", "--format", "{{.Id}}", image], text=True
    ).strip()
    commit = subprocess.check_output(
        ["git", "rev-parse", "--verify", "--end-of-options", revision + "^{commit}"],
        cwd=ROOT,
        text=True,
    ).strip()
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "inputs.tar"
        subprocess.run(
            [
                "git",
                "archive",
                "-o",
                str(archive),
                commit,
                "backend/src",
                str(FIXTURE.relative_to(ROOT)),
            ],
            cwd=ROOT,
            check=True,
        )
        with tarfile.open(archive) as tree:
            tree.extractall(tmp, filter="data")
        worker = Path(tmp) / "portable_analysis.py"
        script = Path(__file__).read_bytes()
        worker.write_bytes(script)
        worker.chmod(0o644)
        command = [
            "docker",
            "run",
            "--rm",
            "--pull=never",
            "--platform=linux/arm64",
            "--network=none",
            "--read-only",
            "--tmpfs=/tmp:rw,nodev,nosuid,size=512m",
            "--cpus=4",
            "--memory=4g",
            "--memory-swap=4g",
            "--pids-limit=180",
            "--env=HOME=/tmp",
            "--env=PYTHONPATH=/proof/backend",
            "--env=PARSE_POOL_WORKERS=1",
            "--env=OPENBLAS_NUM_THREADS=1",
            "--env=OMP_NUM_THREADS=1",
            f"--volume={tmp}/backend/src:/proof/backend/src:ro",
            f"--volume={tmp}/backend/tests/assets:/proof/backend/tests/assets:ro",
            f"--volume={worker}:/proof/scripts/enterprise/portable_analysis.py:ro",
            "--entrypoint=python",
            image_id,
            "-B",
            "/proof/scripts/enterprise/portable_analysis.py",
        ]
        return {
            "revision": commit,
            "image": image_id,
            "script_sha256": hashlib.sha256(script).hexdigest(),
            **compare(command),
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--image",
        help="Local ARM64 Linux image with the backend dependencies and portable rays",
    )
    mode.add_argument("--trial", choices=METHODS, help=argparse.SUPPRESS)
    parser.add_argument(
        "--revision",
        default="HEAD",
        help="Local Git revision for the backend and fixture",
    )
    args = parser.parse_args()
    if args.trial:
        signal.alarm(180)
        print(json.dumps(measure(args.trial)))
        return 0
    report = run(args.image, args.revision)
    print(json.dumps(report, indent=2))
    return int("error" in report)


if __name__ == "__main__":
    raise SystemExit(main())
