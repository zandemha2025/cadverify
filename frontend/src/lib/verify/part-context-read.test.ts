import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchPartContext } from "./part-context-read.ts";

const mesh = "ab".repeat(32);

test("a retry can recover a failed read, a genuinely unpriced part or a current supplier price", async (t) => {
  const price = { usd_each: 0.004, source: "you" };
  const part = { mesh_hash: mesh, buy_price: price };
  const get = t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Retry" }, { status: 503 }));
  assert.deepEqual(await fetchPartContext(mesh), { context: null, error: "Retry" });
  for (const status of [204, 404]) {
    get.mock.mockImplementation(async () => new Response(null, { status }));
    assert.deepEqual(await fetchPartContext(mesh), { context: null, error: null });
  }
  get.mock.mockImplementation(async () => Response.json(part));
  assert.deepEqual(await fetchPartContext(mesh.toUpperCase()), { context: part, error: null });
});

test("a failed, incomplete or wrong-part response never means the supplier price is absent", async (t) => {
  const get = t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const unreadable = async () => {
    const { context, error } = await fetchPartContext(mesh);
    assert.equal(context, null);
    assert.ok(error);
  };
  await unreadable();
  for (const body of ["{", "null", "{}", JSON.stringify({ mesh_hash: "cd".repeat(32) })]) {
    get.mock.mockImplementation(async () => new Response(body));
    await unreadable();
  }
  get.mock.mockImplementation(async () => Response.json(null, { status: 503 }));
  await unreadable();
});
