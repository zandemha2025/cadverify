"""Planar dimensions for section stock, contact patches and rib outlines."""

from __future__ import annotations

import math

import numpy as np
from shapely import minimum_rotated_rectangle
from shapely.geometry import Polygon
from shapely.geometry.base import BaseGeometry


def rectangle_dimensions(outline: BaseGeometry) -> tuple[float, float] | None:
    """Return the long and short sides, or no measurement for a collapsed section."""
    # GEOS on arm64 can set divide/invalid flags on axis-aligned rectangles.
    # Limit the exception to this call and validate the actual geometry it returns.
    with np.errstate(divide="ignore", invalid="ignore"):
        rectangle = minimum_rotated_rectangle(outline)
    if not isinstance(rectangle, Polygon) or rectangle.is_empty or not rectangle.is_valid:
        return None
    ring = np.asarray(rectangle.exterior.coords)
    if ring.shape != (5, 2) or not np.isfinite(ring).all():
        return None
    sides = [math.dist(first, second) for first, second in zip(ring[:-1], ring[1:], strict=True)]
    if min(sides) <= 0 or not math.isfinite(max(sides)):
        return None
    return max(sides), min(sides)
