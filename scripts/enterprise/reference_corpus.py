"""Run a pinned geometry corpus in isolated workers without shipping any supplied CAD."""

import argparse
import asyncio
import hashlib
import importlib.metadata
import json
import math
import os
import platform
import signal
import struct
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

import nist

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "backend/tests/reference-corpus/manifest.json"
PINNED = "8341fe7682c19e7282a0bd81e20a971bcbe8e6674b44e0e8571bd297aae017c9"
CONTROL = ROOT / "backend/src/parsers/fixtures/prewarm-cube.step"


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def tetrahedron(x, y, z):
    points = ((0, 0, 0), (x, 0, 0), (0, y, 0), (0, 0, z))
    data = bytearray(struct.pack("<80sI", b"ScaleCAD analytic control", 4))
    for a, b, c in ((0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)):
        if x < 0:
            b, c = c, b
        data.extend(struct.pack("<12fH", 0, 0, 0, *points[a], *points[b], *points[c], 0))
    return bytes(data)


def materialize(case, archive):
    if "member" in case:
        return archive.read("NIST-PMI-STEP-Files/" + case["member"])
    if case["id"] == "warm-box":
        return CONTROL.read_bytes()
    if "coordinates" in case:
        return tetrahedron(*case["coordinates"])
    if case["id"] == "bad-stl":
        return b"broken-stl"
    if case["id"] == "unsupported":
        return b"Unknown representation"
    raise ValueError("Missing fixture")


def validate(manifest):
    if manifest.get("schema") != 1 or not manifest.get("cases"):
        raise ValueError("Unsupported manifest")
    families = {}
    files = {}
    ids = set()
    for item in manifest["cases"]:
        required = (
            "id",
            "representation",
            "units",
            "family",
            "split",
            "origin",
            "license",
            "reference_method",
            "expected",
            "exclusions",
            "sha256",
        )
        if not all(item.get(k) for k in required) or item["id"] in ids:
            raise ValueError("Incomplete or duplicate fixture")
        ids.add(item["id"])
        split = item["split"]
        if split not in ("control", "holdout") or families.setdefault(item["family"], split) != split:
            raise ValueError("A family crosses the evaluation split")
        if files.setdefault(item["sha256"], split) != split:
            raise ValueError("Duplicate file across splits")
        if item["expected"] == "geometry":
            if (
                not isinstance(item.get("bodies"), int)
                or item["bodies"] < 1
                or any(not math.isfinite(v) or v <= 0 for v in item.get("xyz_mm", []))
            ):
                raise ValueError("Invalid body reference")
            if len(item.get("xyz_mm", [])) != 3 or not 0 <= item.get("uncertainty_mm", -1) <= nist.LIMIT_MM:
                raise ValueError("Invalid reference uncertainty")
        elif item["expected"] not in ("unsupported", "invalid"):
            raise ValueError("Unknown expected disposition")
    return manifest


def _pmi(raw):
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPCAFControl import STEPCAFControl_Reader
    from OCP.TCollection import TCollection_ExtendedString
    from OCP.TColStd import TColStd_SequenceOfAsciiString as Strings
    from OCP.TDF import TDF_LabelSequence as Labels
    from OCP.TDocStd import TDocStd_Document
    from OCP.XCAFDoc import XCAFDoc_DimTolTool, XCAFDoc_DocumentTool

    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / "test.stp"
        source.write_bytes(raw)
        doc = TDocStd_Document(TCollection_ExtendedString("XmlXCAF"))
        reader = STEPCAFControl_Reader()
        reader.SetGDTMode(True)
        if reader.ReadFile(str(source)) != IFSelect_RetDone:
            raise ValueError("Cannot read STEP representation")
        units = Strings()
        reader.Reader().FileUnits(units, Strings(), Strings())
        if not reader.Transfer(doc):
            raise ValueError("Cannot resolve document labels")
        table = XCAFDoc_DocumentTool.DimTolTool_s(doc.Main())
        result = {}
        for key, method in (
            ("dimensions", table.GetDimensionLabels),
            ("tolerances", table.GetGeomToleranceLabels),
            ("datums", table.GetDatumLabels),
        ):
            labels = Labels()
            method(labels)
            linked = sum(
                XCAFDoc_DimTolTool.GetRefShapeLabel_s(labels.Value(i + 1), Labels(), Labels())
                for i in range(labels.Length())
            )
            result[key] = {"labels": labels.Length(), "direct_shape_links": linked}
        return {
            "status": "observed",
            "units": [units.Value(i + 1).ToCString().upper() for i in range(units.Length())],
            "annotations": result,
            "interpretation": "unreviewed",
        }


def _topology(mesh):
    return {
        "xyz_mm": mesh.extents.tolist(),
        "bodies": int(mesh.body_count),
        "triangles": len(mesh.faces),
        "bounds_mm": mesh.bounds.tolist(),
        "watertight": bool(mesh.is_watertight),
        "consistent_winding": bool(mesh.is_winding_consistent),
    }


async def _parse(raw, case):
    from fastapi import HTTPException
    from src.api.routes import _parse_setup
    from src.costing.units import scale_mesh_to_mm
    from src.parsers import parse_pool, parse_trace

    suffix = {"STL": ".stl", "UNKNOWN": ".xyz"}.get(case["representation"], ".step")
    try:
        _parse_setup(raw, "reference" + suffix)
    except HTTPException as exc:
        return {
            "status": "unsupported" if suffix == ".xyz" else "invalid",
            "reason": str(exc.detail),
            "http_status": exc.status_code,
        }
    result = {}
    with parse_trace.capture() as events:
        try:
            if case["representation"] == "STL":
                mesh = scale_mesh_to_mm(parse_pool.tessellate(raw, ".stl"), case["units"])
            elif case["representation"] in ("AP203", "AP242", "STEP"):
                mesh = await parse_pool.submit_async(raw, ".step")
            else:
                raise RuntimeError("Unsupported representation was accepted")
            result.update(status="geometry", **_topology(mesh))
        except parse_pool.ParseWorkerFailure as exc:
            result.update(status="native_exit", reason=str(exc))
        except parse_pool.ParseBusy as exc:
            result.update(status="busy", reason=str(exc))
        except ValueError as exc:
            result.update(status="invalid", reason=str(exc)[:200])
        result["attempts"] = events
    if case["representation"] in ("AP203", "AP242", "STEP"):
        with parse_trace.capture() as recovery:
            try:
                box = await parse_pool.submit_async(CONTROL.read_bytes(), ".step")
                result["recovery"] = {"status": "geometry", **_topology(box)}
            except (OSError, ValueError, RuntimeError, ImportError) as exc:
                result["recovery"] = {"status": "failed", "reason": type(exc).__name__}
            result["recovery"]["attempts"] = recovery
    return result


def worker(mode, case):
    import resource

    raw = sys.stdin.buffer.read()
    if sha(raw) != case["sha256"]:
        raise ValueError("Worker bytes changed")
    try:
        if mode == "reference":
            result = {"status": "observed", **nist.reference(raw)}
        elif mode == "annotations":
            result = _pmi(raw)
        else:
            from src.parsers import parse_pool

            try:
                result = asyncio.run(_parse(raw, case))
            finally:
                parse_pool.shutdown(final=True)
    except (OSError, ValueError, RuntimeError, ImportError) as exc:
        result = {"status": "error", "type": type(exc).__name__, "reason": str(exc)[:240]}
    peak = max(resource.getrusage(w).ru_maxrss for w in (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN))
    result["peak_single_process_bytes"] = peak if sys.platform == "darwin" else peak * 1024
    print(json.dumps(result, allow_nan=False))


def probe(raw, case, mode):
    start = time.monotonic()
    with tempfile.TemporaryDirectory() as directory:
        command = [sys.executable, __file__, "--worker", mode, json.dumps(case)]
        with subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            start_new_session=True,
            cwd=directory,
            env={**os.environ, "HOME": directory, "TMPDIR": directory, "MESH_PARSE_CACHE_DISABLED": "1"},
        ) as child:
            try:
                output, _ = child.communicate(raw, timeout=120 if mode == "production" else 60)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
                return {
                    "status": "timeout",
                    "exit": child.returncode,
                    "elapsed_s": round(time.monotonic() - start, 3),
                }
            if child.returncode:
                result = {"status": "worker_failed"}
            else:
                try:
                    result = json.loads(output)
                except json.JSONDecodeError:
                    result = {"status": "invalid_worker_response"}
            return {**result, "exit": child.returncode, "elapsed_s": round(time.monotonic() - start, 3)}


def matches(actual, expected, tolerance):
    return len(actual) == len(expected) and all(
        math.isfinite(x) and abs(x - y) <= tolerance for x, y in zip(actual, expected, strict=True)
    )


def assess(case, row):
    errors = []
    result = row["production"]
    if case["representation"] in ("STEP", "AP203", "AP242"):
        follow = result.get("recovery", {})
        if (
            not follow.get("watertight")
            or not follow.get("consistent_winding")
            or follow.get("bodies") != 1
            or not matches(follow.get("xyz_mm", []), [20, 15, 10], 0.001)
        ):
            errors.append("Next known-good part did not recover")
        for part in (result, follow):
            if not part.get("attempts"):
                errors.append("Missing worker trace")
            elif any(a["outcome"] == "native_exit" for a in part["attempts"]):
                errors.append("Native process exited")
    if result["status"] != case["expected"]:
        return errors + ["Unexpected parser result"]
    if result["status"] != "geometry":
        if not result.get("reason") or result.get("http_status") != 400:
            errors.append("Missing upload refusal or reason")
        return errors
    if not result["watertight"] or not result["consistent_winding"] or result["bodies"] != case["bodies"]:
        errors.append("Unexpected connectivity, winding or open surface")
    if not matches(result["xyz_mm"], case["xyz_mm"], case["uncertainty_mm"]):
        errors.append("Mesh outside the frozen XYZ tolerance")
    if "coordinates" in case and (result["bounds_mm"][0][0] < 0) != (case["coordinates"][0] < 0):
        errors.append("Mirrored side changed")
    if case["representation"] != "STL":
        ref = row["reference"]
        if ref.get("solids") != case["bodies"] or not matches(
            ref.get("xyz_mm", []), case["xyz_mm"], case["uncertainty_mm"]
        ):
            errors.append("Solid reference changed")
        if row["annotations"].get("units") != [case["units"]]:
            errors.append("Source unit differs or could not be read")
        if "member" in case and case["representation"] == "AP242":
            counts = row["annotations"].get("annotations", {})
            if not all(counts.get(k, {}).get("direct_shape_links") for k in ("dimensions", "tolerances")):
                errors.append("Required annotation links unavailable")
    return errors


def read_manifest():
    frozen = MANIFEST.read_bytes()
    if sha(frozen) != PINNED:
        raise ValueError("The frozen manifest has changed")
    return validate(json.loads(frozen))


def versions():
    result = {"python": platform.python_version()}
    for name in ("cadquery-ocp", "cadquery-ocp-novtk", "gmsh", "trimesh", "numpy"):
        try:
            result[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            continue
    return result


def run(path, family):
    manifest = read_manifest()
    if path and sha(path.read_bytes()) != nist.EXPECTED:
        raise ValueError("Archive digest differs from the pinned NIST release")
    selected = [case for case in manifest["cases"] if not family or case["family"] == family]
    if not selected:
        raise ValueError("No such family")
    if any("member" in c for c in selected) and not path:
        raise ValueError("The complete corpus requires the pinned NIST archive")
    rows = []
    archive = zipfile.ZipFile(path) if path else None
    try:
        for case in selected:
            raw = materialize(case, archive)
            if sha(raw) != case["sha256"]:
                raise ValueError("Fixture digest changed for " + case["id"])
            row = {"id": case["id"], "family": case["family"], "split": case["split"], "sha256": case["sha256"]}
            if case["representation"] in ("STEP", "AP203", "AP242"):
                for mode in ("reference", "annotations"):
                    row[mode] = probe(raw, case, mode)
            row["production"] = probe(raw, case, "production")
            row["issues"] = assess(case, row)
            rows.append(row)
            print(case["id"], row["production"]["status"], row["issues"], file=sys.stderr, flush=True)
    finally:
        if archive:
            archive.close()
    failures = sorted({r["family"] for r in rows if r["issues"]})
    ok = not failures
    exits = sum(
        a["outcome"] == "native_exit"
        for r in rows
        for p in (r["production"], r["production"].get("recovery", {}))
        for a in p.get("attempts", [])
    )
    print(
        json.dumps(
            {
                "schema": 1,
                "manifest_sha256": PINNED,
                "platform": platform.platform(),
                "versions": versions(),
                "cases": rows,
                "outcome": "pass" if ok else "hold",
                "annotation_review": "unreviewed",
                "qualified_estimates": 0,
                "blocked_families": failures,
                "native_exits": exits,
            },
            indent=2,
            allow_nan=False,
        )
    )
    return int(not ok)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--worker"]:
        worker(sys.argv[2], json.loads(sys.argv[3]))
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("archive", type=Path, nargs="?")
        parser.add_argument("--family")
        args = parser.parse_args()
        try:
            sys.exit(run(args.archive, args.family))
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
