import assert from "node:assert/strict";
import test from "node:test";
import { startVisitorTool } from "./rb2b.ts";
import {
  CHOICES_EVENT,
  CHOICES_KEY,
  LEGACY_KEY,
  NONE,
  choicesSummary,
  effectiveChoices,
  privacyPause,
  readChoices,
  saveChoices,
  trackingFreePath,
  withdrawn,
} from "./privacy-choices.ts";

function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

test("a full browser cannot restore a withdrawn opt-in on reload", () => {
  const kv = memory({ unrelated: "leave alone" });
  saveChoices({ analytics: true, recordings: true, visitors: true }, kv);
  assert.equal(readChoices(kv)?.visitors, true);
  kv.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
  assert.deepEqual(saveChoices(NONE, kv), NONE);
  const reloaded = memory(Object.fromEntries(kv.m));
  assert.deepEqual(effectiveChoices(readChoices(reloaded), false), NONE);
  assert.notEqual(reloaded.getItem(LEGACY_KEY), "yes");
  assert.equal(reloaded.getItem("unrelated"), "leave alone");
});

test("a failed or silent write never grants new permissions or leaves bundled consent behind", () => {
  for (const ignored of [CHOICES_KEY, LEGACY_KEY]) {
    const kv = memory({ [LEGACY_KEY]: "yes" });
    const write = kv.setItem;
    kv.setItem = (key, value) => { if (key !== ignored) write(key, value); };
    const saved = saveChoices({ analytics: true, recordings: false, visitors: false }, kv, null);
    assert.equal(saved, null);
    assert.deepEqual(effectiveChoices(readChoices(kv, null), false), NONE);
    assert.equal(kv.getItem(LEGACY_KEY), null);
  }
  assert.equal(saveChoices({ analytics: true, recordings: true, visitors: true }, null, null), null);
  assert.deepEqual(effectiveChoices(readChoices(null, null), false), NONE);
});

test("read-only storage keeps the tab off after refresh and a successful retry clears the pause", () => {
  const kv = memory({ [LEGACY_KEY]: "yes" });
  const locked = { ...kv, setItem() {}, removeItem() {} };
  const tab = memory();
  assert.equal(saveChoices(NONE, locked, tab), null);
  const reloaded = memory(Object.fromEntries(kv.m));
  assert.equal(privacyPause(reloaded, tab), "tab");
  assert.deepEqual(readChoices(reloaded, tab), NONE);
  const analyticsOnly = { ...NONE, analytics: true };
  assert.deepEqual(saveChoices(analyticsOnly, reloaded, tab), analyticsOnly);
  assert.equal(privacyPause(reloaded, tab), null);
  assert.deepEqual(readChoices(reloaded, tab), analyticsOnly);
  assert.deepEqual(effectiveChoices(readChoices(reloaded, tab), true), NONE);
});

test("access to saved settings lost mid-visit cannot trigger an opt-in after refresh", () => {
  const tab = memory();
  const old = memory({ [LEGACY_KEY]: "yes" });
  assert.equal(readChoices(old, tab)?.visitors, true);
  assert.equal(saveChoices(NONE, null, tab), null);
  assert.equal(privacyPause(null, tab), "tab");
  assert.deepEqual(readChoices(old, tab), NONE);
  old.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
  assert.deepEqual(saveChoices(NONE, old, tab), NONE);
  assert.equal(privacyPause(old, tab), null);
  assert.equal(readChoices(old, tab), null);
});

test("if neither store accepts changes, block this document and warn against a reload", () => {
  const kv = memory({ [LEGACY_KEY]: "yes" });
  const fail = () => { throw new DOMException("Blocked", "SecurityError"); };
  const locked = { ...kv, setItem: fail, removeItem: fail };
  const tab = { ...memory(), setItem: fail };
  assert.equal(saveChoices(NONE, locked, tab), null);
  assert.equal(privacyPause(locked, tab), "page");
  assert.deepEqual(readChoices(locked, tab), NONE);
  assert.equal(readChoices(kv, tab)?.visitors, true, "a new document would still see the old approval");
  Object.assign(locked, kv);
  assert.deepEqual(saveChoices(NONE, locked, tab), NONE);
  assert.equal(privacyPause(locked, tab), null);
  assert.deepEqual(readChoices(locked, tab), NONE);
});

test("the same-tab listener and visitor loader both see the withdrawal before and after refresh", t => {
  const tab = memory();
  const kv = { ...memory({ [LEGACY_KEY]: "yes" }), setItem() {}, removeItem() {} };
  const page = () => Object.assign(new EventTarget(), { location: new URL("https://scalecad.ai/security") });
  const browser = page();
  const context = { window: browser, localStorage: kv, sessionStorage: tab };
  for (const [key, value] of Object.entries(context)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }

  assert.equal(readChoices()?.visitors, true);
  const observed: unknown[] = [];
  browser.addEventListener(CHOICES_EVENT, () => observed.push(readChoices()));
  saveChoices(NONE);
  assert.deepEqual(observed, [NONE]);
  assert.equal(startVisitorTool(), false);
  Object.defineProperty(globalThis, "window", { value: page(), configurable: true });
  assert.deepEqual(effectiveChoices(), NONE);
  assert.equal(startVisitorTool(), false);
});

test("nothing is chosen, so nothing runs (it-23: all default off)", () => {
  assert.equal(readChoices(memory()), null);
  assert.deepEqual(effectiveChoices(null, false), NONE);
});

test("server rendering ignores storage exposed by the Node runtime", t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const kv = memory({ [LEGACY_KEY]: "yes" });
  Object.defineProperty(globalThis, "localStorage", { value: kv, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  assert.equal(readChoices(), null);
  assert.equal(saveChoices(NONE), null);
  assert.equal(kv.getItem(LEGACY_KEY), "yes");
});

test("three separate choices: analytics without the business visitor tool, and the reverse", () => {
  const kv = memory();
  saveChoices({ analytics: true, recordings: false, visitors: false }, kv);
  assert.deepEqual(readChoices(kv), { analytics: true, recordings: false, visitors: false });
  saveChoices({ analytics: false, recordings: false, visitors: true }, kv);
  assert.deepEqual(readChoices(kv), { analytics: false, recordings: false, visitors: true });
});

test("recordings need analytics (PostHog records them)", () => {
  const kv = memory();
  assert.deepEqual(saveChoices({ analytics: false, recordings: true, visitors: false }, kv), NONE);
  kv.setItem(CHOICES_KEY, JSON.stringify({ analytics: false, recordings: true, visitors: false }));
  assert.equal(readChoices(kv)?.recordings, false);
});

test("the bundled v2 choice carries over as exactly what was chosen", () => {
  assert.deepEqual(readChoices(memory({ [LEGACY_KEY]: "yes" })), { analytics: true, recordings: true, visitors: true });
  assert.deepEqual(readChoices(memory({ [LEGACY_KEY]: "no" })), NONE);
  // A new choice wins over the old key.
  const kv = memory({ [LEGACY_KEY]: "yes" });
  saveChoices({ analytics: true, recordings: false, visitors: false }, kv);
  assert.deepEqual(readChoices(kv), { analytics: true, recordings: false, visitors: false });
});

test("Do Not Track turns everything off whatever is stored", () => {
  assert.deepEqual(effectiveChoices({ analytics: true, recordings: true, visitors: true }, true), NONE);
});

test("withdrawing a choice stops that vendor; only RB2B needs a reload", () => {
  const all = { analytics: true, recordings: true, visitors: true };
  assert.deepEqual(withdrawn(all, { analytics: true, recordings: false, visitors: true }), { stopAnalytics: false, stopRecordings: true, reload: false });
  assert.deepEqual(withdrawn(all, { analytics: true, recordings: true, visitors: false }), { stopAnalytics: false, stopRecordings: false, reload: true });
  assert.deepEqual(withdrawn(all, NONE), { stopAnalytics: true, stopRecordings: true, reload: true });
  assert.deepEqual(withdrawn(NONE, all), { stopAnalytics: false, stopRecordings: false, reload: false });
});

test("supplier share pages load nothing and ask nothing", () => {
  assert.equal(trackingFreePath("/s/abc123"), true);
  assert.equal(trackingFreePath("/s/cost/abc"), true);
  assert.equal(trackingFreePath("/security"), false);
  assert.equal(trackingFreePath("/sample"), false);
});

test("the menu line says what is on", () => {
  assert.equal(choicesSummary(null), "Not chosen: all off");
  assert.equal(choicesSummary({ analytics: true, recordings: false, visitors: false }), "Analytics on · Recordings off · Visitor ID off");
});
