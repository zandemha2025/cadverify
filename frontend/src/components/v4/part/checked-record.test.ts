import { test } from "node:test";
import assert from "node:assert/strict";
import { R } from "../routes.ts";
import { completedCheck, readPartPrice } from "./checked-record.ts";

const key = "a".repeat(64);
const first = { id: "FIRST", mesh_hash: key, material_class: "steel" };
const second = { id: "SECOND", mesh_hash: key, material_class: "polymer" };

test("two checks on identical CAD keep separate answers, including a replay of the first", async () => {
  const fetch = async (id: string) => id === first.id ? first : second;
  const result = completedCheck({ mesh_hash: key, cost_decision_id: first.id, analysis_id: "M" });
  assert.equal(result.priceHref, "/app/part/" + key + "?record=FIRST");
  assert.equal((await readPartPrice(key, first.id, [second], fetch)).latest?.material_class, "steel");
  assert.equal((await readPartPrice(key, null, [second, first], fetch)).latest, second);
  assert.equal((await readPartPrice(key, null, [{ ...second, what_if: "Q" }, first], fetch)).latest, first);
});

test("expired, unavailable or mismatched prices never inherit a different record", async () => {
  const attempts: string[] = [];
  const attemptsFor = async (value: typeof first | null) => {
    const response = await readPartPrice(key, first.id, [second], async id => {
      attempts.push(id);
      if (value === null) throw new Error("private detail");
      return value;
    });
    assert.equal(response.latest, null);
    assert(response.latestError && !response.latestError.includes("private detail"));
  };
  await attemptsFor(null);
  await attemptsFor(second);
  await attemptsFor({ ...first, mesh_hash: "b".repeat(64) });
  for (const id of ["", "../another", "id#no", "x?record=SECOND"]) {
    const answer = await readPartPrice(key, id, [second], async requested => {
      attempts.push(requested);
      return second;
    });
    assert.equal(answer.latest, null);
    assert(answer.latestError);
  }
  assert.deepEqual(attempts, [first.id, first.id, first.id]);
});

test("a measurement stays available when pricing failed or no receipt was returned", () => {
  for (const answer of [
    {}, { cost_decision_id: null }, { cost_decision_id: " " }, { cost_decision_id: "id&other" },
    { cost_decision_id: first.id, cost_error: "private detail" },
    { cost_decision_id: first.id, geometry_invalid: "not solid" },
  ]) {
    const result = completedCheck({ mesh_hash: key, analysis_id: "M", ...answer });
    assert.equal(result.priceHref, null);
    assert.equal(result.analysisHref, "/app/parts/analyses/M");
    assert.doesNotMatch(result.detail, /Ready|private detail/);
  }
  assert.equal(completedCheck({ mesh_hash: null, analysis_id: "../" }).analysisHref, null);
});

test("open a specific recheck or preserve the named record when changing the view", () => {
  assert.equal(completedCheck({ mesh_hash: key, cost_decision_id: first.id }).priceHref, "/app/part/" + key + "?record=FIRST");
  for (const bad of [undefined, null, "", "old&record=SECOND"]) assert.equal(completedCheck({ mesh_hash: key, cost_decision_id: bad }).priceHref, null);
  assert.equal(R.part(key, first.id, { lens: "cost" }), "/app/part/" + key + "?record=FIRST&lens=cost");
  assert.equal(R.part(key, null, { lens: "make" }), "/app/part/" + key + "?lens=make");
  const url = new URL(R.part(key, first.id, { problem: "holes?&record=OTHER", method: "mill" }), "https://test.invalid");
  assert.deepEqual(url.searchParams.getAll("record"), [first.id]);
  assert.equal(url.searchParams.get("problem"), "holes?&record=OTHER");
});
