import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as privacy from "../../lib/privacy-choices.ts";
import * as navigation from "../../lib/site/navigation.ts";
import * as labels from "../../lib/analytics-privacy.ts";
import * as campaign from "../../lib/campaign-attribution.ts";
import * as routes from "../../lib/app-routes.ts";
import { rb2bAllowed } from "../../lib/rb2b.ts";

const ts = createRequire(import.meta.url)("typescript");
function compile(path: string) {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
}
const shell = compile("./site-shell.tsx");
const analytics = compile("../analytics.tsx");
const client = compile("../../lib/analytics.ts");
const processors = compile("../../lib/processors.ts");

function capturePhase() {
  const clicks = new Set<(event: MouseEvent) => void>();
  const other = new EventTarget();
  return {
    addEventListener(type: string, fn: (event: MouseEvent) => void, capture: boolean) {
      if (type === "click" && capture) clicks.add(fn);
      else other.addEventListener(type, fn as EventListener);
    },
    removeEventListener(type: string, fn: (event: MouseEvent) => void, capture: boolean) {
      if (type === "click" && capture) clicks.delete(fn);
      else other.removeEventListener(type, fn as EventListener);
    },
    dispatchEvent(event: MouseEvent) {
      if (event.type === "click") clicks.forEach(fn => fn(event));
      else other.dispatchEvent(event);
    },
  };
}

// Deliver one nested icon click in browser order. The visitor script and analytics
// provider are inert substitutes. Navigation and measurement use the real handlers.
type Visit = { path?: string; user?: number | null; identity?: string; blocked?: boolean };
function visit(choices: privacy.PrivacyChoices | null, dnt = false, { path = "/platform", user, identity = "anonymous", blocked = false }: Visit = {}) {
  const events: unknown[][] = [];
  const jumps: string[] = [];
  const location = Object.assign(new URL(path, "https://scalecad.ai"), { assign: (url: string) => jumps.push(url) });
  const window = capturePhase();
  const document = Object.assign(capturePhase(), { documentElement: { dataset: { processors: blocked ? "off" : "on" } } });
  const session = { user: user ?? null, passwordSignup: true };
  const state: unknown[] = [];
  let index = 0;
  const effects: (() => void | (() => void))[] = [];
  const react = {
    createContext: () => ({}), useContext: () => session, useRef: (current: unknown) => ({ current }),
    useEffect: (effect: () => void) => effects.push(effect),
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => boolean) => snapshot(),
    useState(initial: unknown) {
      const i = index++;
      if (i === state.length) state.push(initial);
      return [state[i], (v: unknown) => { state[i] = v; }];
    },
  };
  type Capture = { event: string; properties: Record<string, unknown> };
  let beforeSend: (event: Capture) => Capture | null = () => null;
  let optedIn = false;
  const sdk = {
    __loaded: false,
    init(_token: string, config: { before_send: typeof beforeSend }) {
      beforeSend = config.before_send;
      sdk.__loaded = true;
    },
    get_distinct_id: () => identity,
    reset() { identity = "fresh"; optedIn = false; },
    opt_in_capturing() { optedIn = true; },
    capture(...args: unknown[]) { if (optedIn) events.push(args); },
  };
  const modules: Record<string, unknown> = {
    react, "react/jsx-runtime": createRequire(import.meta.url)("react/jsx-runtime"), "next/link": { default: "a" },
    "next/navigation": { usePathname: () => location.pathname }, "@/lib/site/navigation": navigation,
    "./campaign-attribution.ts": campaign,
    "@/lib/analytics-privacy": labels, "@/lib/app-routes": routes, "@/lib/rb2b": { rb2bAllowed, startVisitorTool: () => true },
    "posthog-js": { default: sdk },
    "@/lib/privacy-choices": {
      ...privacy, readChoices: () => choices,
      effectiveChoices: (value = choices) => privacy.effectiveChoices(value, dnt),
    },
  };
  modules["./privacy-choices.ts"] = modules["@/lib/privacy-choices"];
  class Anchor {
    href: string;
    props: Record<string, string>;
    constructor(props: Record<string, string>) { this.props = props; this.href = new URL(props.href, location).href; }
    hasAttribute(name: string) { return this.props[name] != null; }
  }
  class Icon {
    anchor: Anchor;
    constructor(anchor: Anchor) { this.anchor = anchor; }
    closest(selector: string) {
      return selector === "a[href]" || (selector === "a[data-site-signup]" && this.anchor.hasAttribute("data-site-signup")) ? this.anchor : null;
    }
  }
  function load(source: string) {
    const exports = {};
    runInNewContext(source, { exports, require: (name: string) => modules[name] ?? {}, window, document, location, HTMLAnchorElement: Anchor, Element: Icon, URL, Event });
    return exports;
  }
  const policy = load(processors) as typeof import("../../lib/processors");
  modules["./processors.ts"] = modules["@/lib/processors"] = policy;
  const lib = load(client) as typeof import("../../lib/analytics");
  modules["@/lib/analytics"] = lib;
  const release = user === undefined ? undefined : lib.bindAccountAnalytics(user ?? undefined, "site");
  const { Analytics } = load(analytics) as typeof import("../analytics");
  const { SiteCta } = load(shell) as typeof import("./site-shell");
  function mount() {
    index = 0;
    Analytics({ token: "fixture", blocked });
    const cleanups = effects.splice(0).map(run => run());
    return () => cleanups.forEach(cleanup => cleanup?.());
  }
  const initial = mount();
  initial();
  const cleanup = mount();
  const initialEvents = structuredClone(events);
  const unmount = () => { cleanup(); release?.(); };
  function click(button = 0) {
    events.length = 0;
    const { props } = SiteCta({});
    const event = Object.assign(new Event("click", { cancelable: true }), { button }) as MouseEvent;
    Object.defineProperty(event, "target", { value: new Icon(new Anchor(props)) });
    window.dispatchEvent(event);
    if (!event.cancelBubble) document.dispatchEvent(event);
    if (!event.cancelBubble) props.onClick?.(event);
    return structuredClone(events);
  }
  return { click, jumps, session, unmount, initialEvents, beforeSend, restrict: policy.restrictDocument, withdraw: () => { choices = null; } };
}

test("a restored identity is replaced before the first view and stale SDK events are dropped", () => {
  const identity = "scalecad-user-82";
  const page = visit({ ...privacy.NONE, analytics: true }, false, { path: "/", user: null, identity });
  assert.deepEqual(page.initialEvents.map(([name]) => name), ["$pageview"]);
  const capture = (distinct_id: string) => page.beforeSend({ event: "$autocapture", properties: { distinct_id } });
  assert.equal(capture(identity), null);
  assert.equal(capture("fresh")?.event, "$autocapture");
  page.withdraw();
  assert.equal(capture("fresh"), null);
  page.unmount();
});

test("only a known signed-out homepage visit enters the opt-in cohort", () => {
  const allow = { ...privacy.NONE, analytics: true };
  for (const [path, user] of [["/", null], ["/", 81], ["/", undefined], ["/platform", null]] as const) {
    const page = visit(allow, false, { path, user });
    const views = page.initialEvents.filter(([event]) => event === "$pageview");
    assert.equal(views.length, 1);
    const properties = views[0][1] as Record<string, unknown>;
    const expected = path === "/" && user === null ? "signed_out" : undefined;
    assert.equal(properties.status, expected);
    assert.equal(labels.cleanAnalyticsEvent({ event: "$pageview", properties })?.properties.status, expected);
    page.unmount();
  }
  for (const choices of [null, privacy.NONE, allow]) {
    const page = visit(choices, choices === allow, { path: "/", user: null });
    assert.deepEqual(page.initialEvents, []);
    page.unmount();
  }
});

test("a restricted document records neither a visit nor a signup action despite browser preferences", () => {
  const page = visit({ ...privacy.NONE, analytics: true, visitors: true }, false, { path: "/", user: null, blocked: true });
  assert.deepEqual(page.initialEvents, []);
  assert.deepEqual(page.click(), []);
  assert.deepEqual(page.jumps, []);
  page.unmount();
});

test("once a refresh restricts this document even a pending SDK callback drops the event", () => {
  const page = visit({ ...privacy.NONE, analytics: true }, false, { path: "/", user: null });
  const capture = () => page.beforeSend({ event: "$autocapture", properties: { distinct_id: "anonymous" } });
  assert(capture());
  page.restrict();
  assert.equal(capture(), null);
  assert.deepEqual(page.click(), []);
  page.unmount();
});

test("one create-account click survives the public visitor tool's required document change", () => {
  for (const visitors of [false, true]) {
    const page = visit({ ...privacy.NONE, analytics: true, visitors });
    const measured = page.click();
    assert.deepEqual(page.jumps, visitors ? ["https://scalecad.ai/signup"] : []);
    assert.deepEqual(measured, [["site_create_account_clicked", {}, { send_instantly: true }]], `visitors=${visitors}`);
    page.session.user = 3;
    assert.deepEqual(page.click(), []);
    page.session.user = null;
    page.session.passwordSignup = false;
    assert.deepEqual(page.click(), []);
    page.session.passwordSignup = true;
    page.withdraw();
    assert.deepEqual(page.click(), []);
    page.unmount();
  }
});

test("secondary clicks and clicks after unmount do not count", () => {
  const page = visit({ ...privacy.NONE, analytics: true, visitors: true });
  assert.deepEqual(page.click(2), []);
  page.unmount();
  assert.deepEqual(page.click(), []);
  assert.deepEqual(page.jumps, []);
});

test("visitor identification, unknown consent and Do Not Track never authorize signup measurement", () => {
  for (const page of [visit(null), visit({ ...privacy.NONE, visitors: true }), visit({ ...privacy.NONE, visitors: true, analytics: true }, true)]) {
    assert.deepEqual(page.click(), []);
    page.unmount();
  }
});
