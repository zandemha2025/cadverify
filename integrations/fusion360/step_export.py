"""Read a saved Fusion revision and the actual units declared by the STEP writer."""
import hashlib
import re
import tempfile
from pathlib import Path


def identity(design, host):
    doc = design.parentDocument
    file = doc.dataFile
    if (not host or doc.isModified or not file or not file.isComplete or not file.id or not file.versionId
            or not file.name or file.versionNumber <= 0 or not file.latestVersion
            or file.versionNumber != file.latestVersion.versionNumber or file.versionId != file.latestVersion.versionId):
        raise ValueError("Save and reopen the latest completed Fusion document before previewing.")
    return {"document_id": file.id, "version_id": file.versionId, "revision": file.versionNumber,
            "latest_revision": file.versionNumber, "label": file.name, "host_version": host}


def capture(design, host):
    source = identity(design, host)
    with tempfile.TemporaryDirectory(prefix="scalecad-") as working:
        path = Path(working) / "export.step"
        manager = design.exportManager
        options = manager.createSTEPExportOptions(str(path), design.rootComponent)
        if not manager.execute(options) or not path.exists() or path.stat().st_size > 5 * 1024 * 1024:
            raise ValueError("Use a local sample up to 5 MiB that Fusion can export as STEP.")
        raw = path.read_bytes()
    if identity(design, host) != source:
        raise ValueError("The active revision changed. Preview the latest version again.")
    units = [block for block in raw.upper().split(b";") if b"LENGTH_UNIT" in block]
    if not raw.lstrip().startswith(b"ISO-10303-21;") or not units or any(
            b"CONVERSION_BASED_UNIT" in u or u.count(b"LENGTH_UNIT") != 1
            or not re.search(rb"SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\.\s*\)", u) for u in units):
        raise ValueError("Use a STEP export that declares millimetres throughout.")
    manifest = {**source, "exported_units": "mm", "artifact_sha256": hashlib.sha256(raw).hexdigest()}
    return {"manifest": manifest, "bytes": raw}
