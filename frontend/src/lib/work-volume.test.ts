import assert from "node:assert/strict";
import test from "node:test";
import { workVolume } from "./work-volume.ts";

const length = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test("the two visible side faces close at the nearest corner with the same scale as the printer", () => {
  const { machine: m, bounds: p } = workVolume([256, 256, 256], [95, 84.82, 28]);
  for (const [end, dimension] of [[p.x, 95], [p.y, 84.82], [p.z, 28]] as const) {
    assert(Math.abs(length(p.o, end) / length(m.o, m.x) - dimension / 256) < 1e-9);
  }
  assert(p.xy[1] > p.x[1] && p.xy[1] > p.y[1]);
  assert.equal(p.xy[0], p.xyz[0]);
  assert.deepEqual(p.left, [p.y, p.xy, p.xyz, p.yz]);
  assert.deepEqual(p.right, [p.x, p.xy, p.xyz, p.xz]);
  assert.deepEqual(p.top, [p.z, p.xz, p.xyz, p.yz]);
  assert(p.left.every((corner) => p.top.includes(corner) || corner === p.y || corner === p.xy));
});

test("a full-size part fills the envelope and a larger part is never scaled down to fit", () => {
  const equal = workVolume([350, 170, 90], [350, 170, 90]);
  assert.deepEqual(equal.bounds, equal.machine);
  const { machine, bounds } = workVolume([100, 100, 120], [110, 100, 160]);
  assert(length(bounds.x, bounds.o) > length(machine.x, machine.o));
  assert(bounds.z[1] < machine.z[1]);
  assert(Math.abs((bounds.o[0] + bounds.xy[0]) - (machine.o[0] + machine.xy[0])) < 1e-9);
});
