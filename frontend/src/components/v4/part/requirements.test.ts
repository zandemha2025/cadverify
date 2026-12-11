import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { PartData } from "./ctx";

const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === "@/lib/api-base") return next(new URL("../../../lib/api-base.ts", import.meta.url).href, context);
  return next(specifier, context);
} });
const { requirementsStatus } = await import("./requirements.ts");
hooks.deregister();

function changedRequirements(part: PartData) { return requirementsStatus(part)?.changed ?? null; }

function data(patch: Partial<PartData> = {}): PartData {
  return {
    cost: { specs: { declared: null } }, runEnvironment: {}, context: null, decision: null, source: "live",
    ...patch,
  } as PartData;
}

test("a saved condition change stays stale while the check's original basis stays unchanged", () => {
  const original = data();
  const edited = data({ context: { service_environment: { max_temp_c: 120 } } as PartData["context"] });
  assert.equal(changedRequirements(original), null);
  assert.equal(changedRequirements(edited), "conditions");
  assert.equal(changedRequirements({ ...edited, context: { ...edited.context, annual_volume: 200 } as PartData["context"] }), "conditions");
  assert.equal(changedRequirements({ ...edited, runEnvironment: { max_temp_c: 120 } }), null);
});

test("conditions and priced specs combine into one notice; general tolerance and other context do not invalidate prices", () => {
  const context = { service_environment: { pressure_bar: 5 }, part_specs: { finishes: ["bead_blast"] } } as PartData["context"];
  assert.equal(changedRequirements(data({ context })), "conditions and specs");
  assert.equal(changedRequirements(data({ context: { part_specs: { general_tolerance: { iso2768: "f" } }, annual_volume: 200 } as PartData["context"] })), null);
  assert.equal(changedRequirements(data({ context, cost: null })), null);
});

test("persisted requirements stale reasons survive reload without inventing historical conditions", () => {
  for (const [reason, expected] of [["conditions_changed", "conditions"], ["part_specs_changed", "specs"]]) {
    const decision = { is_stale: true, stale_reason: reason } as PartData["decision"];
    assert.equal(changedRequirements(data({ runEnvironment: null, decision })), expected);
    assert.equal(changedRequirements(data({ decision: { ...decision, is_stale: false } as PartData["decision"] })), null);
  }
  assert.equal(changedRequirements(data({ decision: { is_stale: true, stale_reason: "calibration_changed" } as PartData["decision"] })), null);
  assert.equal(changedRequirements(data({ decision: { is_stale: true, stale_reason: "rates_changed" } as PartData["decision"] })), null);
});

test("clearing saved inputs remains stale until the next check", () => {
  const previous = data({ runEnvironment: { max_temp_c: 120 }, cost: { specs: { declared: { finishes: ["bead_blast"] } } } as PartData["cost"] });
  assert.equal(changedRequirements(previous), "conditions and specs");
  assert.equal(changedRequirements(data()), null);
});

test("an earlier unrelated stale reason cannot confirm saved conditions after reload", () => {
  for (const reason of ["machines_changed", "rates_changed", "calibration_changed"]) {
    const reloaded = data({
      source: "saved", runEnvironment: { max_temp_c: 120 },
      context: { service_environment: { max_temp_c: 120 } } as PartData["context"],
      decision: { is_stale: true, stale_reason: reason } as PartData["decision"],
    });
    assert.deepEqual(requirementsStatus(reloaded), { changed: null, conditionsUnconfirmed: true });
    assert.equal(requirementsStatus({ ...reloaded, decision: { ...reloaded.decision, is_stale: false } as PartData["decision"] }), null);
    // A live check has a real input snapshot, so an unrelated stale reason cannot invalidate it.
    assert.equal(requirementsStatus({ ...reloaded, source: "live" }), null);
  }
});

test("cleared conditions remain unconfirmed when the saved check says it used an environment", () => {
  const reloaded = data({ source: "saved", cost: { verification: { environment_declared: true } } as PartData["cost"], decision: { is_stale: true, stale_reason: "machines_changed" } as PartData["decision"] });
  assert.deepEqual(requirementsStatus(reloaded), { changed: null, conditionsUnconfirmed: true });
  assert.equal(requirementsStatus({ ...reloaded, cost: { verification: { environment_declared: false } } as PartData["cost"] }), null);
});
