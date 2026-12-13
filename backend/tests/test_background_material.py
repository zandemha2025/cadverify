"""Material selection across queued uploads, saved rechecks and repaired copies."""
from __future__ import annotations

import json
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from src.services import cad_fix_service as fixes
from src.services import stored_check_service as stored
from src.services.material_choice import check_material


class StoredMaterialTests(unittest.TestCase):
    def test_manifest_beats_step_and_the_scanner_is_limited_to_supported_materials(self):
        for cad, expected in [("steel", ("steel", True)), ("nickel", ("polymer", False)), (None, ("polymer", False))]:
            scanner = SimpleNamespace(material_class_from_step=lambda data, value=cad: value)
            with patch.dict(sys.modules, {"src.parsers.step_material": scanner}):
                self.assertEqual(check_material(None, b"", "PANEL.STP"), expected)
                self.assertEqual(check_material("polymer", b"", "panel.step"), ("polymer", False))
                self.assertEqual(check_material(None, b"", "panel.stl"), ("polymer", False))

    def test_new_jobs_keep_an_explicit_polymer_choice_through_queue_serialization(self):
        for choice in (None, *stored.MATERIAL_CLASSES):
            options = stored._validated_options({"material_class": choice})
            self.assertEqual(stored.submitted_material(json.loads(json.dumps(options))), choice)
        self.assertNotEqual(stored._validated_options({}), stored._validated_options({"material_class": "polymer"}))
        for invalid in ("", "unpriced"):
            with self.assertRaises(stored.StoredCheckError):
                stored._validated_options({"material_class": invalid})

    def test_legacy_upload_defaults_and_kept_part_requests_have_different_meanings(self):
        for source in ("upload", "link"):
            self.assertIsNone(stored.submitted_material({"source": source, "material_class": "polymer"}))
            self.assertEqual(stored.submitted_material({"source": source, "material_class": "steel"}), "steel")
        self.assertIsNone(stored.submitted_material({}))
        self.assertIsNone(stored.submitted_material({"material_class": "polymer"}))
        kept = {"source": "kept", "material_class": "polymer"}
        self.assertEqual(stored.submitted_material(kept), "polymer")


def session_for(row):
    result = SimpleNamespace(scalar_one_or_none=lambda: row)
    return SimpleNamespace(execute=AsyncMock(return_value=result))


class SavedMaterialTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_declared_material_is_reused_independently_of_quantity(self):
        for material in ("aluminum", "polymer"):
            for provenance in ("DEFAULT", "CAD", "USER", None):
                row = {"quantities": [12, 42], "material_class": material}
                if provenance:
                    row["assumptions"] = [{"name": "material_class", "provenance": provenance}]
                answer = await fixes._saved_cost_inputs(session_for(row), "fixture", "part")
                self.assertEqual(answer, ([12, 42], material if provenance == "USER" else None, "saved_cost_check"))
        missing = await fixes._saved_cost_inputs(session_for(None), "fixture", "part")
        self.assertEqual(missing, (list(fixes.DEFAULT_QUANTITIES), None, "default_ladder"))

    async def test_fix_and_repair_keep_the_same_material_evidence_as_the_original(self):
        row = {"quantities": [12], "material_class": "polymer",
               "assumptions": [{"name": "material_class", "provenance": "USER"}]}
        inputs = await fixes._price_inputs(session_for(row), "fixture", "part", [10], None, b"", ".stl")
        self.assertTrue(inputs.options()["material_class_is_user"])
        self.assertEqual(inputs.material_basis, "saved_cost_check")
        self.assertEqual(inputs.quantities, [10])
        inputs = await fixes._price_inputs(session_for(None), "fixture", "part", [10], None, b"", ".stl")
        self.assertFalse(inputs.options()["material_class_is_user"])
        self.assertEqual(inputs.summary({"material_class": "aluminum"})["material_class"], "aluminum")
        modules = {"src.parsers.step_material": SimpleNamespace(material_class_from_step=lambda data: "steel")}
        with patch.dict(sys.modules, modules):
            inferred = await fixes._price_inputs(session_for(None), "fixture", "part", [10], None, b"", ".step")
            picked = await fixes._price_inputs(session_for(None), "fixture", "part", [10], "polymer", b"", ".step")
        self.assertEqual(inferred.material_class, "steel")
        self.assertFalse(inferred.options()["material_class_is_user"])
        self.assertTrue(inferred.options()["material_class_from_cad"])
        self.assertEqual(picked.material_class, "polymer")
        self.assertTrue(picked.options()["material_class_is_user"])
        self.assertFalse(picked.options()["material_class_from_cad"])
