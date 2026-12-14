import assert from "node:assert/strict";
import test from "node:test";
import { firstVerifyCheck, withStepPreview } from "./verify-ready.mjs";

test("a URL transition alone does not mean that the new account can upload", async () => {
  let ready = false;
  const page = { getByRole(role, { name, exact }) {
    assert.equal(role, "button");
    assert.equal(name, "Check your first CAD part: upload STEP, STL, or IGES");
    assert(exact);
    return {
      async waitFor({ state }) { assert.equal(state, "visible"); await Promise.resolve(); ready = true; },
      async isEnabled() { return ready; },
    };
  } };
  await firstVerifyCheck(page);
  await assert.rejects(firstVerifyCheck({ getByRole: () => ({ waitFor: async () => {}, isEnabled: () => false }) }));
});

function glb() {
  const body = Buffer.from('{"asset":{"version":"2.0"}} ');
  const header = Buffer.alloc(20);
  header.write("glTF");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(header.length + body.length, 8);
  header.writeUInt32LE(body.length, 12);
  header.write("JSON", 16);
  return Buffer.concat([header, body]);
}

test("Records can open during costing but the next document waits for the whole STEP preview", async () => {
  let match, send, finish;
  const page = { waitForResponse(test) { match = test; return new Promise(resolve => { send = resolve; }); } };
  const response = (method, search) => ({
    request: () => ({ method: () => method }),
    url: () => "https://fixture.invalid/api/proxy/validate/preview-mesh" + search,
    status: () => 200,
    body: () => new Promise(resolve => { finish = resolve; }),
  });
  const seen = [];
  const done = withStepPreview(page, 1000, async () => {
    assert(!match(response("GET", "")));
    assert(!match(response("POST", "?purpose=analysis")));
    const stage = response("POST", "");
    assert(match(stage));
    seen.push("Records");
    send(stage);
    return 17;
  }).then(result => seen.push(result));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ["Records"]);
  finish(glb());
  await done;
  assert.deepEqual(seen, ["Records", 17]);
});

test("a forbidden, aborted, empty or truncated preview fails the journey", async () => {
  for (const [status, body] of [
    [403, glb()], [200, null], [200, Buffer.alloc(0)], [200, Buffer.alloc(30)], [200, glb().subarray(0, 24)],
  ]) {
    const page = { waitForResponse: async () => ({
      status: () => status,
      body: async () => { if (!body) throw new Error("aborted"); return body; },
    }) };
    await assert.rejects(withStepPreview(page, 1000, () => Promise.resolve()));
  }
});
