"""Make the original bearing housing for product footage. No customer file or rate card."""

from math import cos, pi, sin
import sys

import numpy as np
import trimesh


def cylinder(radius, bottom, top, x=0, y=0, sides=32):
    c = trimesh.creation.cylinder(radius=radius, height=top-bottom, sections=sides)
    return c.apply_translation([x, y, (bottom + top) / 2])


def housing():
    # Revolve the outside, including two shoulders and the chamfered central boss.
    profile = np.array([
        [0, 0], [39, 0], [40, 1], [40, 10], [39, 11], [24, 11],
        [22, 13], [22, 24], [21, 25], [18, 25], [18, 27], [17, 28], [0, 28],
    ])
    rim = trimesh.creation.revolve(profile, sections=72)
    pads = []
    cuts = [cylinder(10, -1, 30, sides=56), cylinder(13, 16, 30, sides=56)]
    for i in range(6):
        angle = i * pi / 3
        x, y = 38 * cos(angle), 38 * sin(angle)
        pads.append(cylinder(9.5, 0, 13, x, y))
        cuts.append(cylinder(3.5, -1, 15, x, y))
        cuts.append(cylinder(6, 8, 15, x, y))
        theta = angle + pi / 6
        cuts.append(cylinder(6, -1, 15, 31 * cos(theta), 31 * sin(theta)))

    body = trimesh.boolean.union([rim, *pads], engine="manifold")
    part = trimesh.boolean.difference([body, *cuts], engine="manifold")
    assert part.is_volume and part.body_count == 1
    return part


if __name__ == "__main__":
    sys.stdout.buffer.write(housing().export(file_type="stl"))
