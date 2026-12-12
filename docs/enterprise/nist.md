# Check a public STEP pair before onboarding a customer

**Both files produced watertight meshes after fixing CPU accounting on macOS.** Before the change, the isolated parser returned the AP203 mesh and no AP242 mesh. Treat this result as a regression check for two files. The native failure still matters for callers that bypass the bounded worker.

## Reproduce the check

Use a Mac or Linux host with the backend dependencies and Python 3.12. The [local installation](../../backend/requirements.txt) includes psutil 7.2.2 on macOS. If psutil cannot read the worker clock, the parser tries the [macOS task counter](../../backend/src/parsers/macos_cpu.py). If both counters fail, the local launcher stops before it creates files or opens services. Check the backend environment and process permissions before retrying.

Run from the repository root. The first command downloads the public [NIST STEP archive](https://www.nist.gov/document/nist-pmi-step-files) into a new temporary directory. No file leaves the machine.

```sh
work=$(mktemp -d /tmp/scalecad-nist.XXXXXX)
curl --proto '=https' --proto-redir '=https' -fsSL --max-time 90 --max-filesize 120000000 \
    https://www.nist.gov/document/nist-pmi-step-files -o "$work/PMI.zip"
export PYTHONPATH=backend
python_bin=${PYTHON:-backend/.venv/bin/python}
"$python_bin" scripts/enterprise/nist.py "$work/PMI.zip" --reference-only
"$python_bin" scripts/enterprise/nist.py "$work/PMI.zip" >"$work/result.json" 2>"$work/parser.log"
```

The last command exits 1 on a hold. Keep both output files. A mismatched archive exits 2 before native processing. If NIST changes the archive, inspect the release, rights and intended cases before changing the pin. Run the offline control tests with `python3 -m unittest discover -s scripts/enterprise -p test_nist.py`.

## Interpret the evidence

The local archive had 33 STEP members. This check uses the AP203 geometry and AP242 edition 2 versions of FTC 06 only. NIST describes these as [interoperability test cases](https://www.nist.gov/ctl/smart-connected-systems-division/smart-connected-manufacturing-systems-group/mbe-pmi-0). They contain no customer demand, operating duty, cost or supplier evidence.

| Check | AP203 | AP242 |
| --- | --- | --- |
| OpenCascade solid count | 1 | 1 |
| Solid XYZ extents, mm | 304.80 × 97.79 × 247.65 | 304.80 × 97.79 × 247.65 |
| Pool at base `26d4cc64` | 200,330 triangles, watertight, matching extents | Initial worker died. After retry the parser returned `ParseBusy`. |
| Raw in-process diagnostic before isolation | Completed | Process terminated by signal 11 during surface generation |
| Pool with the macOS fix | 200,330 triangles, watertight | 181,814 triangles, watertight |

Archive SHA-256 `8fa78429e6d8d9b0d7681d223b6aa9ec98c3772185c55b1a0e3679b21c181911`. The report includes both member hashes. Local versions were Gmsh 4.15.2, cadquery-ocp 7.9.3.1.1 and trimesh 5.2.1. The [probe](../../scripts/enterprise/nist.py) gives each read its own process group with a 75-second limit. The production check calls [parse_pool.submit_async](../../backend/src/parsers/parse_pool.py), which the [API](../../backend/src/api/routes.py) uses for pooled tessellation. The probe did not exercise the full upload endpoint or a hosted worker.

The reference uses only solid geometry. Measuring all entities instead gave a Y extent of 106.68 mm for AP203 and a Z extent of 250.19 mm for AP242. Comparing whole documents would therefore misidentify a difference in the solid. OpenCascade and Gmsh share underlying geometry technology, so agreement does not certify either parser.

A full pass requires both reads of each member to succeed, nonempty watertight meshes, positive finite dimensions and XYZ differences within 0.1 mm for each comparison. The 0.1 mm threshold is a regression-test choice. It carries no manufacturing authority. The check does not prove topology, units in other files, tolerance preservation or semantic PMI. `reference_only` cannot establish product support.

## What failed and why the fix works

The native call completed the import and synchronization stages. A diagnostic process exited during surface mesh generation. Disabling label import produced the same exit. A uniform mesh completed, so suppressing annotations was unnecessary. ScaleCAD already tries alternate strategies when one uses its CPU allowance.

The [worker timer](../../backend/src/parsers/parse_pool.py) tried to read Linux `/proc` counters on macOS. It could not tell that a worker had spent its CPU allowance. The existing [worker timing test](../../backend/tests/test_parse_pool_retire.py) reproduced the problem separately from CAD. A one-second CPU task exceeded its half-second allowance without raising the required timeout. The macOS branch now uses the worker's user and system times from [psutil](https://pypi.org/project/psutil/7.2.2/). Linux continues to use its existing counter. No mesh settings or deadlines changed.

An older Mac installation without psutil reproduced the missed timeout. Revision `4e4de648` reads the same two counters through `proc_pidinfo` when needed. It converts ticks to seconds with the host's Mach timebase. The test then stopped the CPU task at its budget and let a sleeping task reach its separate wall deadline. A synthetic STEP and the recovery file both returned a watertight 20 × 15 × 10 mm body without psutil. That follow-up did not rerun the NIST pair.

The [initial result](nist-before.json) records the failure. The [recovered result](nist-after.json) reports a maximum difference between mesh extents of less than 0.000001 mm for this pair. Five separate runs, each with new worker processes, produced exactly the same report (SHA-256 `824519af71cf552093aa1459785fe4aeda8475b7895cd4578d15792e75fc0a3f`). This measures three bounding dimensions only. It does not measure local surface error or establish the accuracy of manufacturing decisions.

## Before expanding coverage

1. Reproduce on the deployment image with the pinned files and the normal resource limits. Record the importer versions, worker exit status, retry stage, time and peak memory. Keep the raw native call out of the API process.
2. Add structured diagnostics for each stage. Distinguish a repeated worker exit from real queue contention in the user-facing error. Verify that a subsequent valid part still opens.
3. Qualify a correction on both files and separate unseen cases. Require consistent solids, expected units, watertight topology where required and a check of the drawing annotations relevant to the use. Withhold estimates if the geometry remains unavailable.
