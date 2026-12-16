"""Surface gaps and intersection volumes for a single positioned assembly."""

from __future__ import annotations

import math
from dataclasses import dataclass
from functools import cached_property

import numpy as np
import trimesh
from manifold3d import Error

from src.services.fit_service import (
    FitGeometryError,
    collision_solid,
    max_pair_faces,
    require_volume_mesh,
)


@dataclass
class PositionedSolid:
    mesh: trimesh.Trimesh

    @cached_property
    def solid(self):
        require_volume_mesh(self.mesh, "Assembly body")
        if self.mesh.volume < 0:
            raise FitGeometryError("Body faces have inward winding.")
        # Coalesce coplanar tessellation at the kernel's native tolerance. Keep
        # the original positioned vertices for reporting and 3D navigation.
        shape = collision_solid(self.mesh).simplify(0)
        if shape.status() != Error.NoError or shape.is_empty():
            raise FitGeometryError("Assembly body is unavailable for intersection.")
        return shape

    @cached_property
    def distance(self):
        from vtkmodules.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray
        from vtkmodules.vtkCommonCore import vtkPoints
        from vtkmodules.vtkCommonDataModel import vtkCellArray, vtkPolyData
        from vtkmodules.vtkFiltersCore import vtkImplicitPolyDataDistance

        points = vtkPoints()
        points.SetData(numpy_to_vtk(np.asarray(self.mesh.vertices, dtype=np.float64), deep=True))
        cells = vtkCellArray()
        cells.SetData(
            3, numpy_to_vtkIdTypeArray(np.asarray(self.mesh.faces, dtype=np.int64).ravel(), deep=True)
        )
        data = vtkPolyData()
        data.SetPoints(points)
        data.SetPolys(cells)
        field = vtkImplicitPolyDataDistance()
        field.SetInput(data)
        return field

    def inside(self, other: PositionedSolid) -> int:
        """Count strictly interior vertices for existing clients, independently of the volume test."""
        from vtkmodules.util.numpy_support import numpy_to_vtk, vtk_to_numpy
        from vtkmodules.vtkCommonCore import vtkDoubleArray

        vertices = np.asarray(other.mesh.vertices, dtype=np.float64)
        low, high = self.mesh.bounds
        points = vertices[((vertices > low) & (vertices < high)).all(axis=1)]
        if not len(points):
            return 0
        distances = vtkDoubleArray()
        distances.SetNumberOfTuples(len(points))
        self.distance.EvaluateFunction(numpy_to_vtk(points, deep=True), distances)
        values = vtk_to_numpy(distances)
        if not np.isfinite(values).all():
            raise FitGeometryError("Non-finite distance to the body surface.")
        # Avoid counting numerically coincident surfaces as penetration.
        epsilon = max(1e-7, 32 * np.spacing(float(np.max(np.abs(self.mesh.bounds)))))
        return int(np.count_nonzero(values < -epsilon))


def measure_pair(a: PositionedSolid, b: PositionedSolid, tolerance: float):
    """Measure closed meshes. A vertex count alone misses crossed ribs and nested geometry."""
    left, right = a.solid, b.solid
    if left.num_tri() + right.num_tri() > max_pair_faces():
        raise FitGeometryError("Pair exceeds the fit-check triangle budget.")
    overlap = left ^ right
    if overlap.status() != Error.NoError:
        raise FitGeometryError("Assembly intersection failed.")
    volume = float(overlap.volume())
    if not math.isfinite(volume) or volume < -1e-9:
        raise FitGeometryError("Invalid overlap volume.")
    if volume > 1e-9:
        return volume, 0.0, a.inside(b) + b.inside(a)
    # min_gap returns the search length if the true distance is larger. Search
    # beyond the display threshold to distinguish a miss from boundary contact.
    gap = float(left.min_gap(right, 2 * tolerance))
    if not math.isfinite(gap) or gap < 0:
        raise FitGeometryError("Invalid surface distance.")
    return 0.0, gap, 0
