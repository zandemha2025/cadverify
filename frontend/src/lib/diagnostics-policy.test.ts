import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { test } from "node:test";

const Sentry: typeof import("@sentry/nextjs") = createRequire(import.meta.url)("@sentry/nextjs");

// Exercise the real SDK callbacks in an isolated module. No network transport exists here.
type Callback = (event: Record<string, unknown>) => Record<string, unknown> | null;
type Configuration = {
  beforeSend: Callback;
  beforeSendTransaction: Callback;
  beforeBreadcrumb?: Callback;
  replaysOnErrorSampleRate?: number;
  sendDefaultPii: boolean;
};
const configured: Configuration[] = [];
const state = globalThis as typeof globalThis & { captureOptions?: (options: Configuration) => void };
state.captureOptions = (options) => configured.push(options);
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
const origins = new Map<string, PropertyDescriptor | undefined>();
function override(key: string, value: unknown) {
  origins.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, configurable: true });
}
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@sentry/nextjs")
      return next("data:text/javascript,export const init=options=>globalThis.captureOptions(options)", context);
    if (specifier.startsWith("@/lib/"))
      return next(new URL("./" + specifier.slice(6) + ".ts", import.meta.url).href, context);
    return next(specifier, context);
  },
});
const address = new URL("https://example.test/developers");
const dataset = { processors: "on" };
const sample = "synthetic-drawing-045";
const evidence = {
  request: {
    url: "https://example.test/developers?file=" + sample,
    data: { password: sample, note: sample },
    headers: { cookie: sample },
  },
  extra: { file_name: sample, supplier_note: sample },
  transaction: "/developers",
  level: "error",
  tags: { page: "developers" },
};
test.before(async () => {
  process.env.NEXT_PUBLIC_SENTRY_DSN = "https://fixture@example.invalid/1";
  await import("../../sentry.server.config.ts");
  assert.equal(configured.length, 1);
});
test("browser diagnostics honor both the current page and a processor change after initialization", async () => {
  try {
    override("location", address);
    override("document", { documentElement: { dataset } });
    override("window", { location: address });
    await import("../../instrumentation-client.ts");
    assert.equal(configured.length, 2);
    const client = configured[1];
    assert.equal(client.sendDefaultPii, false);
    checkPublic(client);
    assert.equal(client.replaysOnErrorSampleRate, 0);
    for (const callback of [client.beforeSend, client.beforeSendTransaction]) {
      assert.equal(callback({ level: "error" })?.level, "error");
      assert.equal(callback(evidence), null);
    }
    for (const path of ["/s/proof", "/app/decisions", "/app/decisions/quality"]) {
      address.pathname = path;
      for (const callback of [client.beforeSend, client.beforeSendTransaction, client.beforeBreadcrumb!])
        assert.equal(callback(evidence), null);
    }
    address.pathname = "/developers";
    dataset.processors = "off";
    assert.equal(client.beforeSend(evidence), null);
    assert.equal(client.beforeSendTransaction(evidence), null);
    assert.equal(client.beforeBreadcrumb!(evidence), null);
  } finally {
    for (const [key, old] of origins)
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
  }
});

test("the server excludes share and controlled requests, including transactions", () => {
  const server = configured[0];
  assert.equal(server.sendDefaultPii, false);
  checkPublic(server);
  for (const callback of [server.beforeSend, server.beforeSendTransaction]) {
    for (const path of ["/s/" + sample, "/app/decisions/quality?usage=" + sample, "/api/proxy/usages/" + sample]) {
      assert.equal(callback({ request: { url: "https://example.test" + path } }), null);
    }
    assert.equal(callback({ request: { url: "https://example.test/developers" }, level: "error" })?.level, "error");
    assert.equal(callback(evidence), null);
  }
});

function checkPublic(config: Configuration) {
  for (const cb of [config.beforeSend, config.beforeSendTransaction]) {
    const publicEvent = {
      ...evidence,
      request: { ...evidence.request, method: "GET", headers: { referer: sample } },
      message: sample,
      logentry: { message: sample },
      user: { email: sample },
      tags: { comment: sample },
      exception: {
        values: [
          {
            type: "TypeError",
            value: sample,
            stacktrace: {
              frames: [
                {
                  filename: "https://example.test/_next/static/chunks/dc741e39.js?token=" + sample + "#" + sample,
                  lineno: 81,
                  colno: 9,
                  vars: { sample },
                },
                { filename: "file:///" + sample + ".step", lineno: 42 },
              ],
            },
          },
        ],
      },
      spans: [{ description: sample }],
      breadcrumbs: [{ message: sample }],
      contexts: {
        device: { name: sample },
        trace: { trace_id: "c".repeat(32), span_id: "d".repeat(16), status: "ok", data: { sample } },
      },
      start_timestamp: 1000,
      timestamp: 1002,
    };
    const sent = cb(publicEvent);
    assert(sent);
    assert(!JSON.stringify(sent).includes(sample));
    assert.equal(sent.transaction, "/developers");
    assert.equal(sent.timestamp, 1002);
    assert.equal(sent.start_timestamp, 1000);
    assert.deepEqual(sent.request, { method: "GET", url: "/developers" });
    const errors = sent.exception as typeof publicEvent.exception;
    assert.equal(errors.values[0].type, "TypeError");
    assert.deepEqual(errors.values[0].stacktrace.frames[0], {
      filename: "/_next/static/chunks/dc741e39.js",
      lineno: 81,
      colno: 9,
    });
    assert.equal(publicEvent.exception.values[0].value, sample);
    assert.equal(cb({ ...evidence, request: undefined, transaction: "GET /app/decisions/quality" }), null);
    assert.equal(cb({ ...evidence, request: undefined, transaction: "/s/preview" }), null);
  }
}
test("the installed SDK delivers only the allowed report to an in-memory transport", async () => {
  const options = configured[0];
  const delivered: unknown[] = [];
  Sentry.init({
    ...options,
    defaultIntegrations: false,
    skipOpenTelemetrySetup: true,
    sendClientReports: false,
    transport: () => ({
      send: async (envelope: unknown) => {
        delivered.push(envelope);
        return { statusCode: 200 };
      },
      flush: async () => true,
    }),
  });
  try {
    Sentry.captureEvent({ ...evidence, level: "error" });
    Sentry.captureEvent({ message: sample, request: { url: "https://example.test/s/" + sample } });
    Sentry.captureEvent({ message: sample, request: { url: "https://example.test/app/decisions/quality" } });
    Sentry.captureEvent({
      message: sample,
      level: "error",
      request: { url: "https://example.test/developers?ref=" + sample },
      extra: { note: sample },
    });
    assert(await Sentry.flush(1500));
    assert.equal(delivered.length, 1);
    const wire = JSON.stringify(delivered);
    assert(!wire.includes(sample));
    assert(wire.includes("Application error"));
    assert(wire.includes("/developers"));
  } finally {
    await Sentry.close(1500);
  }
});

test.after(() => {
  hooks.deregister();
  delete state.captureOptions;
  if (dsn === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  else process.env.NEXT_PUBLIC_SENTRY_DSN = dsn;
});
