import test from "node:test";
import assert from "node:assert/strict";
import type { CostEstimate } from "@/lib/api";
import { priceRange, matchingPrice } from "./price-range.ts";

test("the marker stays on the reported point, even when the range is asymmetric", () => {
  const c = { low_usd: 9, high_usd: 14, point_usd: 10, method: "measured-residual", validated: true, n_samples: 8 };
  assert.deepEqual(priceRange(c), { text: "$9.00–$14.00 · Based on 8 real cost records", fraction: 0.2 });
  assert.equal(priceRange({ ...c, point_usd: 11 })?.fraction, 0.4);
  assert.equal(priceRange({ ...c, point_usd: NaN })?.fraction, null);
  assert.equal(priceRange({ ...c, high_usd: 8 }), null);
  assert.equal(priceRange({ ...c, method: "assumption-band", validated: false })?.text, "$9.00–$14.00 · Assumed range");
  assert.equal(priceRange({ ...c, method: undefined, validated: false })?.text, "$9.00–$14.00 · No verified job data");
});

test("a comparison with no material must have exactly one matching finished price", () => {
  const pp = { process: "cnc", quantity: 10, material: "PP", unit_cost_usd: 10 } as CostEstimate;
  const pa = { ...pp, material: "PA12", unit_cost_usd: 12 };
  assert.equal(matchingPrice([pp, pa], "cnc", 10, 10), pp);
  assert.equal(matchingPrice([pp, pa], "cnc", 10, 12), pa);
  assert.equal(matchingPrice([pp, pa], "cnc", 10, 10, "PA12"), null);
  assert.equal(matchingPrice([pp, { ...pa, unit_cost_usd: 10 }], "cnc", 10, 10), null);
  assert.equal(matchingPrice([{ ...pp, route_complete: false }], "cnc", 10, 10), null);
  assert.equal(matchingPrice([pp], "cnc", 100, 10), null);
});


test("two distinct bounds on a fractional price stay visible", () => {
  const c = { low_usd: .0024, high_usd: .0056, point_usd: .004, method: "assumption-band", validated: false };
  const result = priceRange(c);
  assert.equal(result?.text, "$0.0024–$0.0056 · Assumed range");
  assert.ok(result?.fraction != null && Math.abs(result.fraction - .5) <= Number.EPSILON);
  assert.equal(priceRange({ ...c, point_usd: c.low_usd })?.fraction, 0);
  assert.equal(priceRange({ ...c, point_usd: c.high_usd })?.fraction, 1);
  assert.equal(priceRange({ ...c, high_usd: .0049 })?.text, "$0.0024–$0.0049 · Assumed range");
});
