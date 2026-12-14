type Dimensions = readonly [number, number, number];
type Point = [number, number];

/** Isometric work area and part bounds in the In-house viewer's coordinates. */
export function workVolume(envelope: Dimensions, part: Dimensions) {
  const [width, depth, height] = envelope;
  const cos = Math.cos(Math.PI / 6);
  const scale = Math.min(470 / ((width + depth) * cos), 400 / ((width + depth) / 2 + height));
  const project = (x: number, y: number, z: number): Point => [
    100 + (depth + x - y) * cos * scale,
    330 + (height + (x + y) / 2 - z) * scale,
  ];

  function box([w, d, h]: Dimensions) {
    const a = (width - w) / 2;
    const b = (depth - d) / 2;
    const o = project(a, b, 0), z = project(a, b, h);
    const x = project(a + w, b, 0), xz = project(a + w, b, h);
    const y = project(a, b + d, 0), yz = project(a, b + d, h);
    const xy = project(a + w, b + d, 0), xyz = project(a + w, b + d, h);
    return {
      o, x, y, z, xy, xz, yz, xyz,
      top: [z, xz, xyz, yz],
      left: [y, xy, xyz, yz],
      right: [x, xy, xyz, xz],
    };
  }
  return { machine: box(envelope), bounds: box(part) };
}
