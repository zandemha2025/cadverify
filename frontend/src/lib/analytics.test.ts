import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { CHOICES_KEY, NONE, saveChoices } from "./privacy-choices.ts";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "posthog-js") return next("data:text/javascript,export default { __loaded: true }", context);
    if (specifier === "next/server") return next("data:text/javascript,export const NextResponse=Response", context);
    if (specifier === "@/lib/api-base") return next("data:text/javascript,export const backendUrl=path=>path", context);
    if (specifier === "@/lib/session") return next("data:text/javascript,export const getSessionToken=()=> 'fixture'", context);
    if (specifier === "@/lib/workspace-binding") return next(new URL("./workspace-binding.ts", import.meta.url).href, context);
    return next(specifier, context);
  },
});
const { bindAccountAnalytics, campaignForPage, identifyAccount, resetAccountAnalytics, signupMetadata, track } = await import("./analytics.ts");
const { POST } = await import("../app/api/auth/profile/route.ts");
const { default: sdk } = await import("posthog-js");
hooks.deregister();

const key = "scalecad_attribution";
const owner = "scalecad_attribution_account";
const allow = { ...NONE, analytics: true };

function storage() {
  const entries = new Map<string, string>();
  return {
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => void entries.set(k, v),
    removeItem: (k: string) => void entries.delete(k),
  };
}

function browser(t: TestContext, search = "") {
  const tab = storage();
  const location = { search, pathname: "/app" };
  const document = { documentElement: { dataset: { processors: "on" } } };
  const navigator = { doNotTrack: "0" };
  const context = { document, location, window: Object.assign(new EventTarget(), { location }), navigator, localStorage: storage(), sessionStorage: tab };
  for (const [name, value] of Object.entries(context)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const calls: string[] = [];
  sdk.__loaded = true;
  sdk.get_distinct_id = () => "anonymous";
  sdk.opt_in_capturing = () => {};
  sdk.reset = () => calls.push("reset");
  sdk.identify = (id) => calls.push(id);
  sdk.capture = (event) => calls.push(event);
  return { tab, location, navigator, calls };
}

for (const loaded of [true, false]) {
  for (const ownerPresent of [true, false]) {
    test(`signed-out visits discard the previous account, loaded=${loaded} previous tab=${ownerPresent}`, t => {
      const { tab } = browser(t);
      saveChoices(allow);
      if (ownerPresent) tab.setItem(owner, "91");
      let identity = "scalecad-user-91";
      const events: string[] = [];
      sdk.__loaded = loaded;
      sdk.get_distinct_id = () => identity;
      sdk.capture = () => events.push(identity);
      sdk.reset = () => { identity = "fresh"; };
      const stop = bindAccountAnalytics(undefined, "site");
      if (!loaded) {
        sdk.__loaded = true;
        window.dispatchEvent(new Event("scalecad-analytics-ready"));
      }
      track("$pageview");
      track("site_create_account_clicked");
      stop?.();
      assert.deepEqual(events, ["fresh", "fresh"]);
    });
  }
}

test("a stale tab owner cannot reset an anonymous visit or a matching SDK account", t => {
  const { tab, calls } = browser(t);
  saveChoices(allow);
  tab.setItem(owner, "91");
  const stop = bindAccountAnalytics(undefined, "site");
  track("site_create_account_clicked");
  stop?.();
  tab.setItem(owner, "91");
  sdk.get_distinct_id = () => "scalecad-user-92";
  const end = bindAccountAnalytics(92, "site");
  window.dispatchEvent(new Event("scalecad-analytics-ready"));
  track("$pageview");
  end();
  assert.deepEqual(calls, ["site_create_account_clicked", "$pageview"]);
});

test("a consent withdrawal during reset stays in effect", t => {
  const { calls } = browser(t);
  saveChoices(allow);
  let identity = "scalecad-user-91";
  sdk.get_distinct_id = () => identity;
  sdk.reset = () => { identity = "fresh"; saveChoices(NONE); };
  sdk.opt_in_capturing = () => calls.push("opt-in");
  const stop = bindAccountAnalytics(undefined, "site");
  window.dispatchEvent(new Event("scalecad-analytics-ready"));
  track("$pageview");
  stop?.();
  assert.deepEqual(calls, []);
});

test("a fast signup sends the two consented steps before navigation and leaves ordinary events batched", t => {
  browser(t);
  let identity = "visit";
  const sent: string[] = [];
  const pending: string[] = [];
  sdk.get_distinct_id = () => identity;
  sdk.identify = id => { identity = id; };
  sdk.capture = (event, _properties, options) => {
    (options?.send_instantly ? sent : pending).push(event + " " + identity);
  };
  saveChoices(allow);
  const stop = bindAccountAnalytics(undefined, "site");
  track("$pageview");
  track("site_create_account_clicked");
  identifyAccount(92);
  track("signup_completed", { auth_provider: "password" });
  saveChoices(NONE);
  track("site_create_account_clicked");
  track("signup_completed");
  stop?.();
  assert.deepEqual(sent, ["site_create_account_clicked visit", "signup_completed scalecad-user-92"]);
  assert.deepEqual(pending, ["$pageview visit"]);
});

test("signup links the current anonymous visit and a late signed-out listener cannot undo it", t => {
  const { calls } = browser(t);
  saveChoices(allow);
  let identity = "visit";
  sdk.get_distinct_id = () => identity;
  sdk.identify = id => { identity = id; };
  sdk.capture = event => calls.push(event + " " + identity);
  const stop = bindAccountAnalytics(undefined, "site");
  track("site_create_account_clicked");
  identifyAccount(92);
  window.dispatchEvent(new Event("scalecad-analytics-ready"));
  stop?.();
  track("signup_completed");
  assert.deepEqual(calls, ["site_create_account_clicked visit", "signup_completed scalecad-user-92"]);
});

test("a failed reset and a cross-tab account switch cannot send under another account", t => {
  const { calls } = browser(t);
  saveChoices(allow);
  sdk.get_distinct_id = () => "scalecad-user-91";
  sdk.reset = () => { throw Error("unavailable"); };
  const stop = bindAccountAnalytics(92, "site");
  track("$pageview");
  sdk.get_distinct_id = () => "scalecad-user-92";
  track("site_demo_started");
  sdk.get_distinct_id = () => "scalecad-user-93";
  track("pilot_request_received");
  stop();
  assert.deepEqual(calls, ["site_demo_started"]);
});

test("the previous account's late profile response leaves the new identity alone", async t => {
  const { calls } = browser(t);
  saveChoices(allow);
  let complete: (response: Response) => void = () => {};
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => { complete = resolve; }));
  const old = bindAccountAnalytics(91, "app");
  const stop = bindAccountAnalytics(92, "site");
  sdk.get_distinct_id = () => "scalecad-user-92";
  complete(new Response("{}", { status: 409 }));
  await new Promise<void>(resolve => setImmediate(resolve));
  old();
  window.dispatchEvent(new Event("scalecad-analytics-ready"));
  track("$pageview");
  stop();
  assert.deepEqual(calls, ["$pageview"]);
});

function profiles(t: TestContext) {
  const requests: { id: string | null; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    requests.push({ id: new Headers(init.headers).get("x-scalecad-account-id"), body: JSON.parse(String(init.body)) });
    return new Response("{}");
  });
  return requests;
}

test("profile sync follows effective analytics changes without an SDK or duplicate writes", async (t) => {
  const { tab } = browser(t, "?utm_source=first");
  sdk.__loaded = false;
  const requests = profiles(t);
  saveChoices(allow);
  const stop = bindAccountAnalytics(11, "app");
  window.dispatchEvent(new Event("scalecad-analytics-ready"));
  saveChoices({ ...allow, recordings: true, visitors: true });
  assert.equal(tab.getItem(owner), "11");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.utm_source, "first");
  saveChoices(NONE);
  assert.equal(tab.getItem(owner), null);
  assert.equal(tab.getItem(key), null);
  saveChoices(allow);
  localStorage.removeItem(CHOICES_KEY);
  localStorage.removeItem("scalecad_analytics_consent_v2");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: CHOICES_KEY }));
  stop();
  saveChoices(allow);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(requests.map(r => [r.id, r.body.analytics_consent]), [["11", true], ["11", false], ["11", true], ["11", false]]);
  for (const r of requests.slice(1)) assert.deepEqual(Object.keys(r.body), ["analytics_consent"]);
});

test("public pages sync only changes and another account never receives a tab's old campaign", (t) => {
  const { tab } = browser(t);
  const requests = profiles(t);
  saveChoices(allow);
  campaignForPage("?utm_campaign=old");
  const stop = bindAccountAnalytics(11, "site");
  assert.equal(requests.length, 0);
  assert.equal(tab.getItem(owner), "11");
  saveChoices(NONE);
  assert.deepEqual(requests, [{ id: "11", body: { analytics_consent: false } }]);
  saveChoices(allow);
  campaignForPage("?utm_campaign=previous");
  stop();
  const next = bindAccountAnalytics(22, "app");
  assert.equal(requests.at(-1)?.id, "22");
  assert.equal(requests.at(-1)?.body.utm_campaign, "");
  assert.equal(tab.getItem(owner), "22");
  campaignForPage("?utm_campaign=private");
  next();
  assert.equal(signupMetadata().utm_campaign, "");
  assert.equal(tab.getItem(owner), null);
  resetAccountAnalytics();
});

test("the optional profile route refuses absent and invalid account ids before forwarding", async t => {
  const requests = profiles(t);
  for (const id of ["", "0", "-1", " 1, 2", "1.3", "01", "9007199254740992", "12"]) {
    const headers = new Headers();
    if (id) headers.set("x-scalecad-account-id", id);
    const response = await POST(new Request("https://example.test/api/auth/profile", { method: "POST", headers, body: "{}" }));
    assert.equal(response.status, id === "12" ? 200 : 409);
  }
  assert.deepEqual(requests, [{ id: "12", body: {} }]);
});

test("unbound legacy campaigns cannot reach a new account and known public visits survive navigation", t => {
  const { tab, location } = browser(t, "?utm_source=current");
  tab.setItem(key, '{"utm_campaign":"legacy"}');
  saveChoices(allow);
  assert.equal(signupMetadata().utm_campaign, "");
  assert.equal(tab.getItem(owner), "public");
  location.search = "";
  const requests = profiles(t);
  const stop = bindAccountAnalytics(42, "app");
  assert.equal(requests[0].body.utm_source, "current");
  assert.equal(tab.getItem(owner), "42");
  stop();
  resetAccountAnalytics();
  assert.equal(tab.getItem(owner), null);
  assert.equal(tab.getItem(key), null);
});

test("a profile refusal retires this tab's campaign without identifying a stale user", async t => {
  const { tab, calls } = browser(t, "?utm_source=first");
  saveChoices(allow);
  const mock = t.mock.method(globalThis, "fetch", async () => new Response("{}", { status: 409 }));
  const stop = bindAccountAnalytics(11, "app");
  await new Promise<void>(resolve => setImmediate(resolve));
  window.dispatchEvent(new Event("scalecad-analytics-ready"));
  saveChoices(NONE);
  saveChoices(allow);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(tab.getItem(owner), null);
  assert.equal(tab.getItem(key), null);
  assert.deepEqual(calls, ["reset"]);
  stop();
});

test("two accounts in the same tab have independent first campaigns", (t) => {
  const { tab, location, calls } = browser(t);
  tab.setItem("unrelated", "kept");
  saveChoices(allow);
  campaignForPage("?utm_source=first&utm_campaign=Launch-2026");
  location.search = "?utm_source=other&utm_medium=social";
  assert.equal(signupMetadata().utm_source, "first");
  assert.equal(signupMetadata().utm_medium, "");
  identifyAccount(11);
  assert.equal(tab.getItem(owner), "11");
  resetAccountAnalytics();
  assert.equal(tab.getItem(key), null);
  assert.equal(tab.getItem("unrelated"), "kept");
  location.search = "?utm_source=second&utm_medium=email";
  const second = signupMetadata();
  assert.equal(second.utm_source, "second");
  assert.equal(second.utm_medium, "email");
  assert.equal(second.utm_campaign, "");
  identifyAccount(22);
  assert.deepEqual(calls, ["scalecad-user-11", "reset", "scalecad-user-22"]);
  assert.deepEqual(Object.keys(second).sort(), ["analytics_consent", "timezone", "utm_campaign", "utm_medium", "utm_source"]);
});

test("malformed, empty and non-string campaign fields do not block signup or reach the account", (t) => {
  const { tab } = browser(t, "?utm_source=Gr%C3%B6%C3%9Fe&utm_medium=mail");
  saveChoices(allow);
  for (const raw of ["", "{", "null", "42", '"x"', '[{"utm_source":"first"}]',
    '{"utm_source":{},"utm_medium":42,"utm_campaign":[true]}']) {
    tab.setItem(key, raw);
    const result = signupMetadata();
    assert.equal(result.utm_source, "Größe");
    assert.equal(result.utm_medium, "mail");
    assert.equal(result.utm_campaign, "");
  }
  tab.setItem(key, JSON.stringify({ utm_source: 42, utm_campaign: "測定具", utm_term: "private", email: "private" }));
  assert.deepEqual(campaignForPage(), { utm_campaign: "測定具" });
  assert.equal(tab.getItem(key), '{"utm_campaign":"測定具"}');
});

test("URL fields, credentials, ambiguous tags and oversized labels stay out of metadata and storage", (t) => {
  const { tab, location } = browser(t);
  saveChoices(allow);
  for (const text of ["https://example.test/?key=demo", "example.test", "name@example.test", "/s/private",
    "cv_live_fixture", "Bearer demo", "secret-example", "ghp_demo", "1234567890abcdef".repeat(2), "a".repeat(101)]) {
    location.search = "?utm_source=" + encodeURIComponent(text) + "&utm_medium=a&utm_medium=b&utm_term=ignored";
    assert.equal(signupMetadata().utm_source, "");
    assert.equal(signupMetadata().utm_medium, "");
    assert.equal(tab.getItem(key), null);
  }
});

test("no opt-in, withdrawal and Do Not Track erase the campaign and prevent identification", (t) => {
  const { tab, location, navigator, calls } = browser(t, "?utm_source=launch");
  assert.equal(signupMetadata().analytics_consent, false);
  assert.equal(tab.getItem(key), null);
  saveChoices(allow);
  assert.equal(signupMetadata().utm_source, "launch");
  saveChoices(NONE);
  assert.deepEqual(campaignForPage(location.search), {});
  assert.equal(tab.getItem(key), null);
  identifyAccount(11);
  saveChoices(allow);
  assert.equal(signupMetadata().utm_source, "launch");
  navigator.doNotTrack = "1";
  assert.equal(signupMetadata().utm_source, "");
  assert.equal(tab.getItem(key), null);
  track("signup_completed");
  assert.deepEqual(calls, []);
});

test("storage and SDK failures never prevent the next account from proceeding", (t) => {
  const { tab, location } = browser(t, "?utm_source=first");
  saveChoices(allow);
  assert.equal(signupMetadata().utm_source, "first");
  const fail = () => { throw Error("offline"); };
  sdk.identify = sdk.capture = sdk.reset = fail;
  tab.removeItem = tab.setItem = fail;
  identifyAccount(11);
  track("signup_completed");
  resetAccountAnalytics();
  location.search = "?utm_source=second";
  assert.equal(signupMetadata().utm_source, "second");
  tab.getItem = fail;
  assert.equal(signupMetadata().utm_source, "second");
  resetAccountAnalytics();
});

test("a fresh document ignores old campaigns it cannot remove from a read-only tab", (t) => {
  const { tab } = browser(t, "?utm_source=current");
  saveChoices(allow);
  tab.setItem(key, '{"utm_source":"previous"}');
  tab.setItem = tab.removeItem = () => {};
  assert.equal(signupMetadata().utm_source, "current");
  assert.deepEqual(campaignForPage(), {});
});

test("the deployment and page override a stored analytics choice before any SDK call", async (t) => {
  const { tab, calls, location } = browser(t, "?utm_source=private");
  saveChoices(allow);
  const policy = document.documentElement.dataset;
  for (const [processors, path] of [["off", "/app"], ["", "/"], ["on", "/app/decisions"], ["on", "/s/part"]]) {
    policy.processors = processors;
    location.pathname = path;
    track("saved_part_result_opened");
    identifyAccount(77);
    const metadata = signupMetadata(77);
    assert.equal(metadata.analytics_consent, false);
    assert.equal(metadata.utm_source, "");
    assert.equal(tab.getItem(key), null);
    assert.deepEqual(calls, []);
  }
  location.pathname = "/app";
  track("saved_part_result_opened");
  assert.deepEqual(calls, ["saved_part_result_opened"]);
});

test("a tracking-free document cannot withdraw the saved account preference", async (t) => {
  const { tab, calls, location } = browser(t, "?utm_source=private");
  const requests = profiles(t);
  saveChoices(allow);
  campaignForPage("?utm_source=public");
  for (const [processors, path] of [["off", "/app"], ["on", "/app/decisions"], ["off", "/app/decisions"]]) {
    document.documentElement.dataset.processors = processors;
    location.pathname = path;
    const stop = bindAccountAnalytics(11, "app");
    window.dispatchEvent(new Event("scalecad-analytics-ready"));
    window.dispatchEvent(Object.assign(new Event("storage"), { key: CHOICES_KEY }));
    assert.deepEqual(requests, []);
    assert.equal(tab.getItem(key), null);
    assert.deepEqual(calls, []);
    stop();
  }

  const stop = bindAccountAnalytics(11, "app");
  localStorage.removeItem(CHOICES_KEY);
  localStorage.removeItem("scalecad_analytics_consent_v2");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: CHOICES_KEY }));
  saveChoices(NONE);
  saveChoices(allow);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(requests, [{ id: "11", body: { analytics_consent: false } }]);
  assert.deepEqual(calls, []);
  stop();
});
