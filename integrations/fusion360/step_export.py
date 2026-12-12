"""Read a saved Fusion revision and the actual units declared by the STEP writer."""

import hashlib
import re
import tempfile
from pathlib import Path

from .fusion_step import assigned_millimetres


def identity(design, host):
    doc = design.parentDocument
    file = doc.dataFile
    latest = file.latestVersion if file and file.isComplete else None
    if (
        not latest
        or doc.isModified
        or type(file.versionNumber) is not int
        or not 0 < file.versionNumber <= 2_147_483_647
        or file.versionNumber != latest.versionNumber
        or file.versionId != latest.versionId
        or latest.id != file.id
        or not latest.isComplete
        or any(
            not isinstance(key, str) or not re.fullmatch(r"[^\s\x00-\x1f]{1,384}", key)
            for key in (file.id, file.versionId, host)
        )
    ):
        raise ValueError("Save and reopen the latest completed Fusion document before previewing.")
    if (
        not isinstance(file.name, str)
        or file.name != file.name.strip(" .")
        or not re.fullmatch(r'[^<>:"|?*/\\\x00-\x1f]{1,112}', file.name)
    ):
        raise ValueError(
            "Use a saved design name of 1 to 112 characters without path separators or reserved punctuation."
        )
    return {
        "document_id": file.id,
        "version_id": file.versionId,
        "revision": file.versionNumber,
        "latest_revision": file.versionNumber,
        "label": file.name,
        "host_version": host,
    }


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
    if not assigned_millimetres(raw):
        raise ValueError("Use a STEP export that declares millimetres throughout.")
    manifest = {**source, "exported_units": "mm", "artifact_sha256": hashlib.sha256(raw).hexdigest()}
    return {"manifest": manifest, "bytes": raw}
