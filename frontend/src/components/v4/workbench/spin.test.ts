import { test } from "node:test";
import assert from "node:assert/strict";
import { Spin } from "./spin.ts";

test("the same ten-degree keys mean the same turn on a saved part and the public preview", () => {
  const spin = new Spin();
  const step = Math.PI / 18;
  assert.equal(spin.degrees(), 0);
  spin.step(step);
  assert.equal(spin.degrees(), 10);
  spin.step(-2 * step);
  assert.equal(spin.degrees(), 350);
  spin.step(null);
  assert.equal(spin.degrees(), 0);
  spin.step(-0.001);
  assert.equal(spin.degrees(), 0);
});

test("momentum ends at a valid angle and reduced motion stops at release", () => {
  for (const reduce of [true, false]) {
    const spin = new Spin();
    spin.grab();
    spin.drag(Math.PI / 4, 64);
    spin.release(reduce);
    let frames = 0;
    const settled: number[] = [];
    while (spin.tick(angle => settled.push(angle))) {
      assert(++frames < 200);
      const deg = spin.degrees();
      assert(deg >= 0 && deg <= 359);
    }
    assert.equal(frames === 0, reduce);
    assert.deepEqual(settled, reduce ? [] : [spin.degrees()]);
    if (reduce) assert.equal(spin.degrees(), 45);
    spin.step(null);
    assert.equal(spin.degrees(), 0);
  }
});
