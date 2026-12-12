#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd)"
python3 - "$root" "${1:-$root/dist/scalecad-fusion-test-only.zip}" <<'PY'
import hashlib
import pathlib
import sys
import zipfile

root, output = map(pathlib.Path, sys.argv[1:])
output.parent.mkdir(exist_ok=True, parents=True)
files = ("ScaleCADCheck.manifest", "ScaleCADCheck.py", "step_export.py", "scalecad_client.py",
         "view_model.py", "palette.html", "README.md", "fusion_step.py")
with zipfile.ZipFile(output, "w") as z:
    for name in files:
        info = zipfile.ZipInfo("ScaleCADCheck/" + name)
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        source = root.parents[1] / "backend/src/services" / name if name == "fusion_step.py" else root / name
        z.writestr(info, source.read_bytes())
print("Unsigned local test build", hashlib.sha256(output.read_bytes()).hexdigest(), output)
PY
