import assert from "node:assert/strict";
import test from "node:test";

const current = "1bc2".repeat(10);
const previous = "5678".repeat(10);

async function builtWith(render?: string, publicSha?: string) {
  const original = process.env;
  try {
    process.env = { ...original, PROOFSHAPE_BUILD_ID: previous };
    delete process.env.RENDER_GIT_COMMIT;
    delete process.env.NEXT_PUBLIC_BUILD_SHA;
    if (render !== undefined) process.env.RENDER_GIT_COMMIT = render;
    if (publicSha !== undefined) process.env.NEXT_PUBLIC_BUILD_SHA = publicSha;
    // Re-evaluate the config just as a separate build would.
    const { default: config } = await import(`../../next.config.ts?build=${++build}`);
    return config.env?.SCALECAD_WEB_REVISION;
  } finally {
    process.env = original;
  }
}

let build = 0;

test("a Render build embeds its own commit despite stale release labels", async () => {
  assert.equal(await builtWith(current), current);
  assert.equal(await builtWith(current, previous), current);
});

test("a non-Render build can use an explicit public commit or runtime identification", async () => {
  assert.equal(await builtWith(undefined, current), current);
  assert.equal(await builtWith(), "");
});

test("a malformed provider commit cannot certify a different revision", async () => {
  for (const value of [current.slice(0, 7), current + "\n", "invalid", "z".repeat(40)]) {
    assert.equal(await builtWith(value, current), "unknown");
    assert.equal(await builtWith(undefined, value), "unknown");
  }
});
