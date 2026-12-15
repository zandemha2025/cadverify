import assert from "node:assert/strict";
import { test } from "node:test";
import { rangeBasis, symmetricPercent, usableInterval } from "./cost-range.ts";

const measured = {
  low_usd: 9, high_usd: 14, point_usd: 10, half_width_pct: 40,
  n_samples: 8, method: "measured-residual", validated: true,
};

test("the larger side of a measured interval cannot stand in for both endpoints", () => {
  assert(usableInterval(measured));
  assert.equal(symmetricPercent(measured, 10), null);
  assert.equal(rangeBasis(measured), "Based on 8 real cost records");
  const synthetic = { ...measured, validated: false };
  assert.equal(symmetricPercent(synthetic, 10), null);
  assert.equal(rangeBasis(synthetic), "Based on synthetic data");
  assert.equal(rangeBasis({ validated: false }), "No verified job data");
  assert.equal(rangeBasis({ validated: true }), "Based on real cost records");
});

test("a displayed percentage must describe the range at the price on screen", () => {
  const c = { ...measured, method: "assumption-band", n_samples: 0, validated: false, low_usd: 6 };
  assert.equal(rangeBasis(c), "Assumed range");
  assert.equal(symmetricPercent(c, 10), 40);
  assert.equal(symmetricPercent(c, 11), null);
  assert.equal(symmetricPercent({ ...c, low_usd: 9 }, 10), null);
  assert.equal(symmetricPercent({ ...c, half_width_pct: 10 }, 10), null);
  assert.equal(symmetricPercent({ ...c, point_usd: 11 }, 10), null);
  assert.equal(symmetricPercent({ ...c, low_usd: 4.59, high_usd: 10.43, point_usd: 7.51, half_width_pct: 38.9 }, 7.51), 38.9);
});

test("missing, negative, inverted and nonfinite bounds do not form a usable range", () => {
  for (const c of [null, undefined, {}, { low_usd: -1, high_usd: 3 }, { low_usd: 2, high_usd: 1 },
    { low_usd: NaN, high_usd: 4 }, { low_usd: 2, high_usd: Infinity }]) {
    assert.equal(usableInterval(c), false);
    assert.equal(symmetricPercent(c, 1), null);
  }
  assert(usableInterval({ low_usd: 0, high_usd: 1 }));
});

test("fractional ranges cannot hide a different centre or an asymmetric low", () => {
  const band = { low_usd: 0.0024, point_usd: 0.004, high_usd: 0.0056, half_width_pct: 40 };
  assert.equal(symmetricPercent(band, 0.004), 40);
  assert.equal(symmetricPercent({ ...band, low_usd: 0.0023 }, 0.004), null);
  assert.equal(symmetricPercent({ ...band, point_usd: 0.006 }, 0.004), null);
  const tiny = { low_usd: 0.00006, point_usd: 0.0001, high_usd: 0.00014, half_width_pct: 40 };
  assert.equal(symmetricPercent(tiny, 0.0001), 40);
  assert.equal(symmetricPercent({ ...tiny, high_usd: 0.00013 }, 0.0001), null);
});
