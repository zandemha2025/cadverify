"""The local ARM backend runner must use the reviewed platform and release pins."""

import json
import tempfile
import unittest
from pathlib import Path

from linux import prepare


class LocalLinuxTests(unittest.TestCase):
    def test_arm64_keeps_the_production_pins_and_limits_exceptions(self):
        original = (prepare.BACKEND / "requirements-prod.lock").read_text()
        pins = [line.split(" ", 1)[0] for line in original.splitlines() if line and line[0].isalpha()]
        rows = prepare.reviewed().decode().splitlines()
        self.assertEqual([line.split(" ", 1)[0] for line in rows], pins)
        self.assertEqual(
            [line.split(" ", 1)[0] for line in rows if 'platform_machine != "aarch64"' in line],
            ["embreex==4.4.0", "gmsh==4.15.2"],
        )
        wheels = json.loads((prepare.HERE / "arm64-wheels.json").read_text())
        for wheel in wheels:
            self.assertIn("aarch64", wheel["filename"])
            (row,) = [line for line in rows if line.startswith(wheel["name"] + " ")]
            self.assertIn("--hash=sha256:" + wheel["sha256"], row)

    def test_changed_inputs_require_review(self):
        text = (prepare.BACKEND / "requirements-prod.lock").read_text()
        wheels = json.loads((prepare.HERE / "arm64-wheels.json").read_text())
        for source, additions in [
            (text.replace("gmsh==4.15.2", "gmsh==4.15.3"), wheels),
            (text, wheels[:-1]),
            (text, wheels + [wheels[0]]),
            (text, [*wheels[1:], dict(wheels[0], sha256="0" * 64)]),
        ]:
            with self.assertRaises(ValueError):
                prepare.arm_lock(source, additions)

    def test_wrong_archive_writes_no_context(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive, context = Path(tmp) / "input.tgz", Path(tmp) / "context"
            archive.write_bytes(b"unreviewed version")
            with self.assertRaisesRegex(ValueError, "checksum"):
                prepare.prepare(context, archive)
            self.assertFalse(context.exists())
            context.mkdir()
            with self.assertRaisesRegex(ValueError, "new build directory"):
                prepare.prepare(context, archive)


if __name__ == "__main__":
    unittest.main()
