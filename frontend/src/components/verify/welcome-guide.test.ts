import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const guideSource = await readFile(new URL("./welcome-guide.tsx", import.meta.url), "utf8");
const appSource = await readFile(new URL("./verify-app.tsx", import.meta.url), "utf8");
const homeSource = await readFile(new URL("./home-screen.tsx", import.meta.url), "utf8");
const commandSource = await readFile(
  new URL("./command-surfaces.tsx", import.meta.url),
  "utf8",
);
const pipelineSource = await readFile(
  new URL("./pipeline-overlay.tsx", import.meta.url),
  "utf8",
);
const signupSource = await readFile(
  new URL("../../app/(auth)/signup/signup-form.tsx", import.meta.url),
  "utf8",
);
const onboardingSource = await readFile(
  new URL("../../app/(app)/onboarding/page.tsx", import.meta.url),
  "utf8",
);

test("new accounts go directly to the workspace and can request the guide", () => {
  assert.match(signupSource, /safeLocalPath\(useSearchParams\(\)\.get\("next"\), "\/verify"\)/);
  assert.match(signupSource, /window\.location\.href = next/);
  assert.match(onboardingSource, /redirect\("\/verify\?welcome=1"\)/);
  assert.match(appSource, /params\.get\("welcome"\) === "1"/);
  assert.doesNotMatch(appSource, /forced \|\| !seen/);
});

test("the first-run guide starts from user goals, not internal platform nouns", () => {
  assert.match(guideSource, /What do you want ScaleCAD to help you do\?/);
  assert.match(guideSource, /onClick=\{onUpload\}/);
  assert.match(guideSource, /onClick=\{onDesign\}/);
  assert.match(guideSource, /onClick=\{onMachines\}/);
  assert.match(guideSource, /Check my CAD file/);
  assert.match(guideSource, /Create a simple part/);
  assert.match(guideSource, /Set up my shop/);
  assert.match(guideSource, /FASTEST TO YOUR ANSWER/);
  assert.match(guideSource, /Geometry and DFM\s+arrive first/);
});

test("the first run, home and command palette can only start checks from the user's own CAD", () => {
  for (const source of [guideSource, homeSource, commandSource, appSource, pipelineSource]) {
    assert.doesNotMatch(source, /onSample|sampleBracketFile|run-sample|sample CAD|real sample|guided.example|guidedSample|show me a real example/i);
  }
  assert.match(commandSource, /id: "verify-part".*onVerify\?\.\(\)/);
  assert.match(appSource, /onVerify=\{pickOwnFile\}/);
  assert.match(appSource, /onUpload=\{startOwnUpload\}/);
  assert.match(appSource, /void runVerify\(dropped\)/);
  assert.match(appSource, /void runVerify\(f\)/);
});

test("uploaded CAD retains the first validation result, partial cost recovery and latest-run protection", () => {
  assert.match(appSource, /progressiveResult = nextResult;\s*setResult\(nextResult\)/);
  assert.match(appSource, /if \(isCurrentRun\(seq, runSeq\.current\)\) \{[^}]*setResult\(r\)/);
  assert.match(appSource, /\.\.\.preserved, costError: message/);
  assert.match(pipelineSource, /aria-label="Verification pipeline"/);
  assert.match(pipelineSource, /Routing and DFM are ready — should-cost is unavailable/);
  assert.match(pipelineSource, /INTERRUPTED · NO VERDICT PRODUCED/);
});

test("the empty home leads with plain-language value and executable starts", () => {
  assert.match(homeSource, /Drop a part\. See the best route and what blocks it\./);
  assert.match(homeSource, /Choose one\. Nothing else needs to be set up first\./);
  assert.doesNotMatch(homeSource, /first example/i);
  assert.match(homeSource, /onClick=\{onPickFile\}/);
  assert.match(homeSource, /onDrop=\{\(event\) =>/);
  assert.match(homeSource, /href="\/designs"/);
});

test("help can be reopened after dismissal", () => {
  assert.match(appSource, />\s*Start here\s*</);
  assert.match(appSource, /onClick=\{\(\) => setWelcomeOpen\(true\)\}/);
});
