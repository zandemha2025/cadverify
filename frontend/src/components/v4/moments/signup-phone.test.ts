import { test } from "node:test";
import assert from "node:assert/strict";

const { CODE_FRESH_MS, ERROR_FRESH_MS, clearSignupPhone, gateStart, readSignupPhone, rememberSignupPhone } = await import("./signup-phone.ts");
const { accountPhone } = await import("../../../lib/account-phone.ts");

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

test("each phone request binds to the account on screen and distinguishes a changed workspace from a used number", async t => {
  let status = 409;
  let code = "workspace_changed";
  let nested = true;
  const headers = new Headers();
  const requests: { path: string; options: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, options: RequestInit) => {
    requests.push({ path, options });
    return Response.json(nested ? { detail: { code } } : { code }, { status, headers });
  });
  const phone = "+16165550142";
  for (const [suffix, body] of [["", undefined], ["/start", { phone }], ["/check", { phone, code: "test" }]] as const) {
    const reply = await accountPhone(12, body);
    assert(reply.workspaceChanged);
    const { path, options } = requests.at(-1)!;
    assert.equal(path, "/api/proxy/account/phone" + suffix);
    assert.equal(new Headers(options.headers).get("x-scalecad-account-id"), "12");
    assert.equal(options.method ?? "GET", body ? "POST" : "GET");
    assert.equal(options.body, JSON.stringify(body));
  }
  nested = false;
  assert((await accountPhone(12)).workspaceChanged);
  code = "phone_in_use";
  assert.equal((await accountPhone(12, { phone })).workspaceChanged, false);
  code = "";
  headers.set("X-ScaleCAD-Workspace-Changed", "1");
  assert((await accountPhone(12)).workspaceChanged);
  code = "workspace_changed";
  status = 400;
  assert.equal((await accountPhone(12)).workspaceChanged, false);
  await assert.rejects(accountPhone(0));
  assert.equal(requests.length, 7);
});

test("another account in this tab never sees the first number, code state or refusal", () => {
  const store = memory();
  store.setItem("scalecad.signup-phone", JSON.stringify({
    phone: "+16165550142", sentAt: 100, error: "Prior account", at: 100, userId: 12,
  }));
  const start = gateStart(readSignupPhone(store, 23, 101), "+16165550199", 101);
  assert.deepEqual(start, { step: "phone", phone: "+16165550199", error: null, resendIn: 0 });
  assert.equal(store.getItem("scalecad.signup-phone"), null);
});

test("a code sent at sign-up opens the phone check on the code, with the resend wait left", () => {
  const store = memory();
  const result = { sentAt: 1_000_000, error: null, phone: "never save this" };
  rememberSignupPhone(store, 12, result, 1_000_000);
  assert.deepEqual(JSON.parse(store.getItem("scalecad.signup-phone")!), { userId: 12, sentAt: 1_000_000, error: null, at: 1_000_000 });
  const start = gateStart(readSignupPhone(store, 12, 1_012_000), "+1 616 555 0142", 1_012_000);
  assert.deepEqual(start, { step: "code", phone: "+1 616 555 0142", error: null, resendIn: 18 });
  assert.deepEqual(gateStart(readSignupPhone(store, 12, 1_012_000), null, 1_012_000), {
    step: "phone", phone: "", error: null, resendIn: 0,
  });
});

test("a code that didn't go keeps the number and says why", () => {
  const store = memory();
  rememberSignupPhone(store, 12, { sentAt: null, error: "That number is already linked to another ScaleCAD account." });
  assert.deepEqual(gateStart(readSignupPhone(store, 12), "+1 616 555 0142"), {
    step: "phone",
    phone: "+1 616 555 0142",
    error: "That number is already linked to another ScaleCAD account.",
    resendIn: 0,
  });
});

test("an old code asks to send again; nothing from sign-up uses the number on the account", () => {
  const store = memory();
  rememberSignupPhone(store, 12, { sentAt: 0, error: null }, 0);
  assert.equal(readSignupPhone(store, 12, CODE_FRESH_MS), null);
  assert.equal(store.getItem("scalecad.signup-phone"), null);
  assert.deepEqual(gateStart(null, "+16165550142"), { step: "phone", phone: "+16165550142", error: null, resendIn: 0 });
  assert.deepEqual(gateStart(null, null), { step: "phone", phone: "", error: null, resendIn: 0 });
});

test("storage that throws or holds junk reads as nothing", () => {
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => undefined };
  rememberSignupPhone(broken, 12, { sentAt: 1, error: null });
  assert.equal(readSignupPhone(broken, 12), null);
  const junk = memory();
  junk.setItem("scalecad.signup-phone", "{not json");
  assert.equal(readSignupPhone(junk, 12), null);
  assert.equal(readSignupPhone(null, 12), null);
});

test("a sign-up's refusal is said once, on the way in, never replayed on a later visit (it-01)", () => {
  const store = memory();
  const refusal = "Too many codes sent to this number. Try again in 9 minutes.";
  rememberSignupPhone(store, 12, { sentAt: null, error: refusal }, 5_000_000);
  // Straight from sign-up: the server's words, with its real wait.
  assert.equal(gateStart(readSignupPhone(store, 12, 5_002_000), null).error, refusal);
  // Coming back later: the number stays filled in, the stale wait doesn't.
  const later = gateStart(readSignupPhone(store, 12, 5_000_000 + ERROR_FRESH_MS + 1), "+1 616 555 0142");
  assert.deepEqual(later, { step: "phone", phone: "+1 616 555 0142", error: null, resendIn: 0 });
  // A record from before this rule (no timestamp) shows no error.
  store.setItem("scalecad.signup-phone", JSON.stringify({ phone: "+16165550142", sentAt: null, error: refusal }));
  assert.equal(readSignupPhone(store, 12, 5_000_000), null);
  assert.equal(store.getItem("scalecad.signup-phone"), null);
});

test("logout removes the handoff and an account switch is safe even if storage refuses cleanup", () => {
  const fail = () => { throw new Error("blocked"); };
  for (const status of ["normal", "remove blocked", "read only", "unavailable"]) {
    const store = memory();
    rememberSignupPhone(store, 12, { sentAt: 1_000, error: null }, 1_000);
    if (status !== "normal") store.removeItem = fail;
    if (status === "read only") store.setItem = fail;
    const tab = status === "unavailable" ? null : store;
    clearSignupPhone(tab);
    if (status === "normal" || status === "remove blocked") assert.equal(readSignupPhone(tab, 12, 1_001), null);
    assert.deepEqual(gateStart(readSignupPhone(tab, 23, 1_001), "+16165550199"), {
      step: "phone", phone: "+16165550199", error: null, resendIn: 0,
    });
  }
});

test("the logout call works with browser storage, blocked access and no window", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const store = memory();
  rememberSignupPhone(store, 12, { sentAt: 1_000, error: null }, 1_000);
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage: store } });
    clearSignupPhone();
    assert.equal(store.getItem("scalecad.signup-phone"), null);
    Object.defineProperty(globalThis, "window", { configurable: true, value: {
      get sessionStorage() { throw new Error("Storage access denied"); },
    } });
    clearSignupPhone();
    Reflect.deleteProperty(globalThis, "window");
    clearSignupPhone();
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("a different owner, invalid ID, or prior unbound record cannot resume a code", () => {
  const store = memory();
  for (const owner of [null, 23, "12", -1, 0, 1.2]) {
    store.setItem("scalecad.signup-phone", JSON.stringify({ userId: owner, at: 100, sentAt: 100, error: "other user" }));
    assert.equal(readSignupPhone(store, 12, 101), null);
    assert.equal(store.getItem("scalecad.signup-phone"), null);
  }
  rememberSignupPhone(store, NaN, { sentAt: 100, error: null }, 100);
  assert.equal(store.getItem("scalecad.signup-phone"), null);
});

test("a matching user ID does not redeem a saved number or a future timestamp", () => {
  const store = memory();
  for (const change of [{ phone: "+16165550142" }, { at: 102 }, { at: "100" }]) {
    store.setItem("scalecad.signup-phone", JSON.stringify({ userId: 12, at: 100, sentAt: 100, ...change }));
    assert.equal(readSignupPhone(store, 12, 101), null);
    assert.equal(store.getItem("scalecad.signup-phone"), null);
  }
});
