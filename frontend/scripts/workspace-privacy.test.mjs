import assert from "node:assert/strict";
import test from "node:test";
import { assertAccount, expectStatus, sendsPartData } from "./workspace-privacy.mjs";

test("a different signed-in account fails even if it has an empty workspace", async () => {
  const page = { getByRole: () => ({ getAttribute: async () => "Account: someone@example.test, Team, Admin" }) };
  await assertAccount(page, "someone@example.test");
  await assert.rejects(assertAccount(page, "some@example.test"), error => !error.message.includes("@"));
  await assert.rejects(assertAccount(page, "someone@example.t"), error => !error.message.includes("@"));
});

test("refusal does not wait for a subsequent request the application skips", async () => {
  const answer = { status: () => 403 };
  const following = new Promise(() => {});
  await assert.rejects(Promise.race([
    Promise.all([expectStatus(Promise.resolve(answer)), following]),
    new Promise(resolve => setImmediate(resolve)),
  ]), { code: "ERR_ASSERTION" });
  assert.equal(await expectStatus(Promise.resolve(answer), 403), answer);
});

test("a stopped handoff detects writes, cloud uploads and identifiers even outside the proxy", () => {
  const request = (path, method = "GET", headers = {}) => ({
    url: () => new URL(path, "https://app.invalid").href,
    method: () => method,
    headers: () => headers,
  });
  for (const r of [
    request("/api/proxy/parts", "POST"), request("https://blob.invalid/file", "PUT"),
    request("/part", "POST", { "content-type": "multipart/form-data" }),
    request("/api/proxy/validate"), request("/query?mesh_hash=abc"),
    request("/api/proxy/uploads/multipart/create"), request("/api/proxy/parts/" + "f".repeat(64)),
    request("/status?f=waiting.stl"),
  ]) assert.equal(sendsPartData(r), true);
  for (const path of ["/app", "/api/proxy/orgs", "/api/proxy/uploads/capabilities?purpose=part"]) {
    assert.equal(sendsPartData(request(path)), false);
  }
});
