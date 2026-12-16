"""Resolve material declarations before a worker invokes single-part estimation."""
from __future__ import annotations

MATERIAL_CLASSES = ("polymer", "aluminum", "steel", "stainless", "titanium")


def check_material(choice: str | None, data: bytes, filename: str) -> tuple[str, bool]:
    """Return the class and whether it came from the file. Only an unanswered choice permits a CAD fill."""
    if choice is not None:
        return choice, False
    if filename.lower().endswith((".step", ".stp")):
        from src.parsers.step_material import material_class_from_step

        cad_material = material_class_from_step(data)
        if cad_material in MATERIAL_CLASSES:
            return cad_material, True
    return "polymer", False
