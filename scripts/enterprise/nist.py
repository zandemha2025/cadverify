"""Compare two NIST FTC 06 solids and report the production parser separately."""
import argparse
import asyncio
import hashlib
import io
import json
import math
import os
import signal
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

EXPECTED = "8fa78429e6d8d9b0d7681d223b6aa9ec98c3772185c55b1a0e3679b21c181911"
CASES = ("AP203 geometry only/nist_ftc_06_asme1_rd.stp", "nist_ftc_06_asme1_ap242-e2.stp")
LIMIT_MM = 0.1


def reference(raw, *, inspect_solid=False):
    from OCP.Bnd import Bnd_Box
    from OCP.BRepBndLib import BRepBndLib
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPControl import STEPControl_Reader
    from OCP.TopAbs import TopAbs_SOLID
    from OCP.TopExp import TopExp_Explorer

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "part.stp"
        path.write_bytes(raw)
        reader = STEPControl_Reader()
        if reader.ReadFile(str(path)) != IFSelect_RetDone or not reader.TransferRoots():
            raise ValueError("No STEP roots transferred")
        solids = TopExp_Explorer(reader.OneShape(), TopAbs_SOLID)
        if not solids.More():
            raise ValueError("Missing solid")
        box = Bnd_Box()
        solid = solids.Current()
        BRepBndLib.AddOptimal_s(solid, box, False, False)
        solids.Next()
        if solids.More():
            raise ValueError("Expected exactly one solid")
        bounds = box.Get()
        result = {"xyz_mm": [bounds[i + 3] - bounds[i] for i in range(3)], "solids": 1}
        if inspect_solid:
            from OCP.BRepCheck import BRepCheck_Analyzer
            from OCP.BRepGProp import BRepGProp
            from OCP.GProp import GProp_GProps

            if not BRepCheck_Analyzer(solid).IsValid():
                raise ValueError("Invalid reference solid")
            props = GProp_GProps()
            BRepGProp.VolumeProperties_s(solid, props, True)
            result.update(bounds_mm=[bounds[:3], bounds[3:]], volume_mm3=props.Mass(),
                          centre_mm=props.CentreOfMass().Coord())
        return result


def production(raw):
    from src.parsers import parse_pool

    try:
        mesh = asyncio.run(parse_pool.submit_async(raw, ".stp"))
        if not len(mesh.faces):
            raise ValueError("Empty mesh")
        return {"xyz_mm": mesh.extents.tolist(), "triangles": len(mesh.faces),
                "watertight": bool(mesh.is_watertight)}
    finally:
        parse_pool.shutdown(final=True)


def probe(raw, mode):
    expected = hashlib.sha256(raw).hexdigest()
    cmd = [sys.executable, __file__, "--worker", mode, expected]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, start_new_session=True) as child:
        try:
            output, _ = child.communicate(raw, timeout=75)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()
            return {"status": "timeout"}
        if child.returncode:
            return {"status": "worker_failed", "exit": child.returncode}
        try:
            return json.loads(output)
        except json.JSONDecodeError:
            return {"status": "invalid_worker_response"}


def difference(a, b):
    return max(abs(x - y) for x, y in zip(a["xyz_mm"], b["xyz_mm"], strict=True))


def inspect(path, reference_only):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != EXPECTED:
        raise ValueError("NIST archive differs. Review its release and license before updating the pin.")
    files = []
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        count = sum(n.lower().endswith((".stp", ".step")) for n in archive.namelist())
        for name in CASES:
            raw = archive.read("NIST-PMI-STEP-Files/" + name)
            files.append({"member": name, "sha256": hashlib.sha256(raw).hexdigest(),
                          "reference": probe(raw, "reference"),
                          "production": {"status": "unrun"} if reference_only else probe(raw, "production")})
    result = {"archive_sha256": EXPECTED, "step_members": count, "files": files}
    errors = []
    for key in ("reference", "production"):
        left, right = [f[key] for f in files]
        if left["status"] == right["status"] == "ok":
            delta = difference(left, right)
            result[key + "_max_delta_mm"] = delta
            if delta > LIMIT_MM:
                errors.append(key + " dimensions disagree")
        elif key == "reference" or not reference_only:
            errors.append(key + " comparison unavailable")
    for row in files:
        if row["production"]["status"] == "ok" and row["production"].get("watertight") is not True:
            errors.append(row["member"] + " mesh is not watertight")
        if row["reference"]["status"] == row["production"]["status"] == "ok":
            delta = difference(row["reference"], row["production"])
            row["mesh_vs_solid_mm"] = delta
            if delta > LIMIT_MM:
                errors.append(row["member"] + " mesh differs from solid")
    result["outcome"] = "hold" if errors else ("reference_only" if reference_only else "pass")
    result["issues"] = errors
    print(json.dumps(result, indent=2, allow_nan=False))
    return int(bool(errors))


def worker(mode, expected):
    raw = sys.stdin.buffer.read()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError("Input bytes changed")
    try:
        result = {"reference": reference, "production": production}[mode](raw)
        if len(result["xyz_mm"]) != 3 or not all(math.isfinite(d) and d > 0 for d in result["xyz_mm"]):
            raise ValueError("Invalid XYZ extents")
        result["status"] = "ok"
    except Exception as exc:
        result = {"status": "error", "type": type(exc).__name__, "message": str(exc)[:300]}
    print(json.dumps(result))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--worker"]:
        worker(*sys.argv[2:])
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("archive", type=Path)
        parser.add_argument("--reference-only", action="store_true", help="Skip ScaleCAD. Check only solid extents.")
        args = parser.parse_args()
        try:
            sys.exit(inspect(args.archive, args.reference_only))
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
