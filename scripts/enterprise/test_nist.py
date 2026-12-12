"""Regression checks for HOLD behavior. Real input runs use the external NIST archive."""
import contextlib
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import nist


class NistProbeTest(unittest.TestCase):
    def test_archive_pin_precedes_native_parsing(self):
        with self.assertRaisesRegex(ValueError, "archive differs"):
            nist.inspect(Path(__file__), False)

    def test_reference_cannot_mask_missing_or_disagreeing_mesh(self):
        ok = {"status": "ok", "xyz_mm": [1, 2, 3], "watertight": True}
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "fixture.zip"
            with zipfile.ZipFile(archive, "w") as z:
                for name in nist.CASES:
                    z.writestr("NIST-PMI-STEP-Files/" + name, "test")
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            for result, expected in [
                ({"status": "worker_failed", "exit": -11}, "hold"),
                ({"status": "timeout"}, "hold"),
                ({**ok, "xyz_mm": [2, 1, 3]}, "hold"),
                ({**ok, "watertight": False}, "hold"),
                (ok, "pass"),
            ]:
                output = io.StringIO()
                with (
                    self.subTest(result=result),
                    patch.object(nist, "EXPECTED", digest),
                    patch.object(nist, "probe", side_effect=[ok, ok, ok, result]),
                    contextlib.redirect_stdout(output),
                ):
                    self.assertEqual(nist.inspect(archive, False), int(expected == "hold"))
                    self.assertEqual(json.loads(output.getvalue())["outcome"], expected)
