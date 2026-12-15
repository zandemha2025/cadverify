import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { postCalibrationCost } from "./calibration-cost.mjs";
import { showsRoutePrice, usdDisplay, verifyProgramEconomics, verifySavedPrices } from "./program-economics.mjs";

const source = await readFile(
  new URL("./enterprise-domain-runner.mjs", import.meta.url),
  "utf8",
);

const spacer = { partId: "spacer.stl", quantity: 50, buffer: Buffer.from("fixture"), timeout: 150_000 };

function reply(status, code, seconds) {
  return {
    status: () => status,
    headers: () => ({ "retry-after": seconds }),
    json: async () => ({ code }),
  };
}

test("calibration waits for admission and resubmits the same CAD and price inputs", async () => {
  const accepted = reply(200);
  const replies = [reply(429, "org_at_capacity", "5"), reply(429, "server_busy", "7"), accepted];
  const events = [];
  const request = {
    post: async (url, options) => {
      assert.equal(url, "/api/proxy/validate/cost");
      assert.deepEqual(options, {
        timeout: 150_000,
        multipart: {
          file: { name: "spacer.stl", mimeType: "model/stl", buffer: Buffer.from("fixture") },
          qty: "50",
          material_class: "polymer",
          units: "mm",
        },
      });
      events.push("post");
      return replies.shift();
    },
  };
  const result = await postCalibrationCost(request, spacer, async (ms) => {
    await Promise.resolve();
    events.push(ms);
  });
  assert.equal(result.response, accepted);
  assert.deepEqual(result.retries, ["org_at_capacity", "server_busy"]);
  assert.deepEqual(events, ["post", 5000, "post", 7000, "post"]);
});

test("calibration never retries quota, authentication, malformed responses or unsafe delays", async () => {
  const busy = reply(429, "org_at_capacity", "5");
  for (const refusal of [
    reply(401, "server_busy", "5"),
    reply(403, "org_at_capacity", "5"),
    reply(503, "server_busy", "5"),
    reply(429, "rate_limited", "5"),
    reply(429, "org_rate_limited", "5"),
    reply(429, "org_quota_exceeded", "5"),
    reply(429, undefined, "5"),
    { ...busy, json: async () => { throw new SyntaxError(); } },
    ...[undefined, "", "0", "-1", "1.5", "5s", "31", "9999999999"].map((s) => reply(429, "org_at_capacity", s)),
  ]) {
    let calls = 0;
    const request = { post: async () => { calls++; return refusal; } };
    const result = await postCalibrationCost(request, spacer, () => assert.fail("unexpected wait"));
    assert.equal(calls, 1);
    assert.equal(result.response, refusal);
    assert.deepEqual(result.retries, []);
  }
});

test("calibration returns the last refusal after two admission retries", async () => {
  const last = reply(429, "org_at_capacity", "5");
  const replies = [reply(429, "server_busy", "1"), reply(429, "server_busy", "30"), last];
  const waits = [];
  const request = { post: async () => replies.shift() };
  const result = await postCalibrationCost(request, spacer, async (ms) => waits.push(ms));
  assert.equal(result.response, last);
  assert.deepEqual(waits, [1000, 30000]);
  assert.deepEqual(result.retries, ["server_busy", "server_busy"]);
});

const ownedIds = [
  "VER-06",
  "VER-08",
  "WORK-09",
  "WORK-10",
  "WORK-11",
  "ENT-02",
  "ENT-03",
  "ENT-04",
  "ENT-05",
];

function structuredIds() {
  const match = source.match(/const structuredGoldenIds = \[(.*?)\];/s);
  assert.ok(match, "structuredGoldenIds declaration is missing");
  return [...match[1].matchAll(/"([A-Z]+-\d+)"/g)].map((item) => item[1]);
}

test("enterprise evidence includes every owned exact golden ID while allowing companion IDs", () => {
  const ids = structuredIds();
  for (const id of ownedIds) assert.ok(ids.includes(id), `${id} is missing`);
  for (const id of ownedIds) {
    assert.match(source, new RegExp(`"${id}": this\\.structuredPath\\(\\{`));
  }
});

test("structured paths use the common envelope, explicit assertions, and build identity", () => {
  assert.match(source, /makeGoldenPathEvidence\(\{/);
  assert.match(source, /validateGoldenPathMap\(structuredGoldenIds, goldenPaths\)/);
  assert.match(source, /captureBuildIdentity\(repoRoot\)/);
  assert.match(source, /releaseEvidence = \{[\s\S]*goldenPaths,[\s\S]*validation,/);
  assert.match(source, /unexpected browser console errors/);
  assert.match(source, /unexpected browser request failures/);
  assert.match(source, /unexpected HTTP error responses/);
  assert.match(source, /this\.httpErrorResponses\.filter\(\(entry\) => !isExpectedHttpErrorResponse\(entry\)\)/);
  assert.match(source, /if \(entry\.status === 422 && entry\.path === "\/api\/proxy\/ground-truth\/recalibrate"\)/);
  assert.doesNotMatch(source, /return method === "GET" && \/\\\/_next\\\/static\\\/chunks/);
  assert.doesNotMatch(source, /status\s*=\s*this\.steps/);
  assert.doesNotMatch(source, /goldenPaths\[[^\]]+\]\s*=\s*this\.steps/);
});

test("browser orchestration executes all owned journeys before finish", () => {
  const calls = [
    "verifyIntegrationDryRunImport",
    "runCadVerification",
    "verifyInterruptedVerification",
    "declarePortfolioContext",
    "verifyDeclaredContextInProductStage",
    "assertExactQuantityPortfolioCorrectness",
    "verifyHistoryAnalysisDetail",
    "verifyProgramUiAndHistory",
    "verifySavedComparison",
    "verifyReconstructionRecovery",
    "verifySourceBoundCalibrationRecovery",
  ];
  let previous = -1;
  for (const method of calls) {
    const index = source.lastIndexOf(`await runner.${method}();`);
    assert.ok(index > previous, `${method} is missing or out of order`);
    previous = index;
  }
});

test("VER-06 and enterprise economics retain exact quantity and cost oracles", () => {
  assert.match(source, /const baseQuantityLadder = \[1, 100, 1000, 2000, 5000, 10000\]/);
  assert.match(source, /const annualQuantityLadder = \[1, 100, 1000, 2000, 10000, 12000\]/);
  assert.match(source, /"annual recommendation reconciles to portfolio basis"/);
  assert.match(source, /"single-part headline", 110\.00/);
  assert.match(source, /"exact annual unit cost", 7\.1636,/);
  assert.match(source, /"annual exposure", 85963\.20,/);
  assert.match(source, /"single-part headline is not annualized"/);
});

test("integration, history, reconstruction, and interruption assert persisted outcomes", () => {
  assert.match(source, /fileSha256 = createHash\("sha256"\)/);
  assert.match(source, /exactJson\(importedRows, expectedRows\)/);
  assert.match(source, /retried\.imported_count === 0 && retried\.updated_count === 2/);
  assert.match(source, /detail\.analysis_time_ms === row\.analysis_time_ms/);
  assert.match(source, /sameArray\(linkedDecisionIds, expectedDecisionIds\)/);
  assert.match(source, /beforeAnalysisRows\[0\]\.id === afterAnalysisRows\[0\]\.id|afterAnalysisRows\[0\]\.id === beforeAnalysisRows\[0\]\.id/);
  assert.match(source, /responseObservedAt == null/);
  assert.match(source, /"navigation began while cost response was pending"/);
  assert.match(source, /terminalJob\?\.status === "done"/);
  assert.match(source, /terminalJob\?\.status === "failed"/);
  assert.match(source, /mesh\.status === 200 && mesh\.bytes > 0/);
  assert.match(source, /failure displayed a fake preview/);
  assert.match(source, /saved\.mesh_hash === sha256/);
  assert.match(source, /record\?\.evidence_sha256 === job\.sha256/);
  assert.match(source, /hasProcessScopedConfidence\(servedConfidence, validatedProcesses\)/);
  assert.match(source, /sameArray\(validatedProcesses, \["fdm"\]\)/);
  assert.match(source, /const selectedValidated = validatedProcesses.includes\(selectedProcess\)/);
  assert.doesNotMatch(source, /servedValidatedAll|every served estimate to carry a measured empirical confidence band/);
});

test("developer-key validity is proved on the real bearer-only API surface", () => {
  assert.match(source, /new URL\("\/api\/v1\/analyses\?limit=1", apiBaseUrl\)/);
  assert.match(source, /Authorization: `Bearer \$\{token\}`/);
  assert.match(source, /AbortSignal\.timeout\(30_000\)/);
  assert.match(source, /await response\.arrayBuffer\(\)/);
  assert.doesNotMatch(source, /newContext\(\{ baseURL: apiBaseUrl \}\)/);
});

test("severe-service and program rollup are checked across visible and persisted state", () => {
  assert.match(source, /max_temp_c === 120/);
  assert.match(source, /pressure_bar === 350/);
  assert.match(source, /sour_service === true/);
  assert.match(source, /NACE\|HDT\|ASME\|ASTM\|ISO/);
  assert.match(source, /Programs source decision did not equal the newest Records decision/);
  assert.match(source, /program\.row\.cost_decision\.id === program\.records_selected_decision_id/);
  assert.match(source, /\$85,963\\\.20\\\/yr/);
});

test("Programs must show the price and quantity behind the yearly total in both places", () => {
  const view = {
    card: "$85,963.20 a year",
    yearly: "$85,963.20",
    member: "$85,963.20 a year",
    basis: "Binder jetting · $7.1636 each at 12,000",
  };
  verifyProgramEconomics(view);
  for (const wrong of [
    { card: "$85,963 a year" },
    { yearly: "$85,920" },
    { member: "$85,920.00 a year" },
    { basis: "Binder jetting · $7.16 each at 12,000" },
    { basis: "Binder jetting · $7.1636 each at 12,000,000" },
    { basis: "Binder jetting · $7.2657 each at 100" },
  ]) {
    assert.throws(() => verifyProgramEconomics({ ...view, ...wrong }), assert.AssertionError);
  }
});

test("saved price proof rejects a rounded figure, borrowed grade, missing row and false saving", () => {
  const full = [
    ["100", "$7.2657 Binder Jetting · SS316L", "$5.193 FDM / FFF · PEEK", "-$2.0727 (-28.5%)"],
    ["5,000", "—", "$3.9452 FDM / FFF · PEEK", "—"],
    ["12,000", "$7.1636 Binder Jetting · SS316L", "—", "—"],
  ];
  verifySavedPrices(full);
  for (const [row, col, text] of [
    [0, 1, "$7.27 Binder Jetting · SS316L"], [0, 2, "$5.193 FDM / FFF · SS316L"],
    [0, 3, "-$2.07 (-28.5%)"], [1, 3, "-$3.9452 (-100%)"], [2, 3, "no change"],
  ]) {
    const variant = structuredClone(full);
    variant[row][col] = text;
    assert.throws(() => verifySavedPrices(variant), assert.AssertionError);
  }
  assert.throws(() => verifySavedPrices(full.slice(0, 2)), assert.AssertionError);
  assert.throws(() => verifySavedPrices([...full, full[0]]), assert.AssertionError);
});

test("the estimate card must carry the exact selected price per part", () => {
  const card = "Binder Jetting — MAKE NOW $7.1636 /unit at this qty";
  assert.equal(usdDisplay(110), "$110.00");
  assert.equal(usdDisplay(.000025), "$0.000025");
  assert.equal(showsRoutePrice(card, "Binder Jetting", 7.1636), true);
  assert.equal(showsRoutePrice(card, "Binder Jetting", 7.16), false);
  assert.equal(showsRoutePrice(card, "Wire EDM", 7.1636), false);
  assert.equal(showsRoutePrice("Binder Jetting · $7.1636 per order", "Binder Jetting", 7.1636), false);
});
