import assert from "node:assert/strict";
import test from "node:test";
import { checkDestination } from "./check-capacity.ts";
import { workspaceBinding } from "./workspace-binding.ts";
import { CAD_MAX_BYTES, STORED_CHECK_FROM_BYTES } from "./upload-limit.ts";

const MiB = 1024 ** 2;
const web = { step: 8 * MiB, iges: 8 * MiB, stl: 100 * MiB, stl_ascii: 100 * MiB };
const worker = { step: 3 * MiB, iges: 3 * MiB, stl: 20 * MiB, stl_ascii: 60 * MiB };
const facts = { purpose: "part", available: true, max_size_bytes: CAD_MAX_BYTES, check_limits: { web, worker } };

function part(name: string, size: number, binary = false) {
  const head = new Uint8Array(84);
  if (binary) new DataView(head.buffer).setUint32(80, (size - 84) / 50, true);
  else head.set(new TextEncoder().encode("solid demo"));
  const file = new File([head], name);
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function route(file: File, caps: unknown = facts) {
  return checkDestination(file, new AbortController().signal, async () => Response.json(caps));
}

test("a known STEP refusal sends no part name, hash, body or CAD bytes", async () => {
  const sent: string[] = [];
  const tab = workspaceBinding(() => {}, async (url, init) => {
    sent.push(url);
    assert.equal(init?.method ?? "GET", "GET");
    assert.equal(init?.body, undefined);
    assert.equal(new Headers(init?.headers).get("X-ScaleCAD-Workspace-ID"), "org");
    assert.equal(new Headers(init?.headers).get("X-ScaleCAD-Account-ID"), "12");
    return Response.json(facts);
  });
  tab.bind(12, "org");
  const f = part("مضخة — private-v2.STP", 20 * MiB);
  f.arrayBuffer = async () => { throw new Error("Read a refused STEP"); };
  const decision = await checkDestination(f, new AbortController().signal, tab.required);
  assert.deepEqual(sent, ["/api/proxy/uploads/capabilities?purpose=part"]);
  assert.equal(decision.kind, "hold");
  if (decision.kind === "hold") {
    assert.match(decision.message, /No file was sent/);
    assert.match(decision.message, /8\.0 MB/);
    assert.doesNotMatch(decision.message, /private|مضخة/);
  }
});

test("raw files follow current checker limits without assuming an API machine size", async () => {
  assert.equal((await route(part("drive.igs", web.iges))).kind, "web");
  assert.equal((await route(part("drive.iges", web.iges + 1))).kind, "hold");
  const caps = { ...facts, check_limits: { web, worker: { ...worker, step: 24 * MiB } } };
  assert.equal((await route(part("large.step", web.step + 1), caps)).kind, "worker");
  assert.equal((await route(part("large.STEP", 24 * MiB), caps)).kind, "worker");
  assert.equal((await route(part("large.STEP", 24 * MiB + 1), caps)).kind, "hold");
  const largeWeb = { ...facts, check_limits: { web: { ...web, step: 16 * MiB }, worker: null } };
  assert.equal((await route(part("f.step", 12 * MiB), largeWeb)).kind, "web");
  assert.equal((await route(part("f.step", 12 * MiB), { ...largeWeb, available: false })).kind, "web");
  assert.equal((await route(part("tiny.step", 400), { ...facts, check_limits: { web: { step: 0 }, worker: { step: 0 } } })).kind, "hold");
});

test("the same STL size can fit in text and exceed the binary triangle limit", async () => {
  const bytes = 84 + 50 * 500_000;
  assert.equal((await route(part("mesh.stl", STORED_CHECK_FROM_BYTES - 1))).kind, "web");
  assert.equal((await route(part("mesh.stl", STORED_CHECK_FROM_BYTES))).kind, "worker");
  assert.equal((await route(part("mesh.STL", bytes))).kind, "worker");
  assert.equal((await route(part("mesh.stl", bytes, true))).kind, "hold");
});

test("archives need unpacking, and the upload ceiling still applies", async () => {
  for (const name of ["part.step.gz", "part.zip"]) {
    assert.equal((await route(part(name, 1))).kind, "worker");
    assert.equal((await route(part(name, 20), { ...facts, available: false })).kind, "hold");
    assert.equal((await route(part(name, 21), { ...facts, max_size_bytes: 20 })).kind, "hold");
    assert.equal((await route(part(name, CAD_MAX_BYTES + 1))).kind, "hold");
  }
});

test("an unavailable or malformed preflight permits retry without uploading", async () => {
  const f = part("large.iges", 20 * MiB);
  const attempts = [
    async () => { throw new TypeError("offline"); },
    async () => new Response("", { status: 409 }),
    async () => Response.json({ ...facts, check_limits: { web, worker: null } }),
    async () => Response.json({ ...facts, check_limits: { web, worker: { iges: "300000000" } } }),
    async () => Response.json({ ...facts, purpose: "batch_zip" }),
    async () => Response.json(null),
  ];
  for (const request of attempts) {
    const next = await checkDestination(f, new AbortController().signal, request);
    assert.equal(next.kind, "hold");
    if (next.kind === "hold") {
      assert.equal(next.retry, true);
      assert.match(next.message, /No file was sent/);
    }
  }
});

test("empty and unsupported picks stop before a capacity request", async () => {
  let calls = 0;
  for (const file of [part("empty.step", 0), part("x.txt", 12), part("x.stl", CAD_MAX_BYTES + 1)]) {
    const result = await checkDestination(file, new AbortController().signal, async () => {
      calls++;
      return Response.json(facts);
    });
    assert.equal(result.kind, "hold");
  }
  assert.equal(calls, 0);
});
