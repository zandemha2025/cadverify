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

function capturePhase() {
  const clicks = new Set<(event: MouseEvent) => void>();
  return {
    addEventListener(type: string, fn: (event: MouseEvent) => void, capture: boolean) {
      if (type === "click" && capture) clicks.add(fn);
    },
    removeEventListener(type: string, fn: (event: MouseEvent) => void, capture: boolean) {
      if (type === "click" && capture) clicks.delete(fn);
    },
    dispatchEvent(event: MouseEvent) {
      if (event.type === "click") clicks.forEach(fn => fn(event));
    },
  };
}

// Deliver one nested icon click in browser order. The visitor script and analytics
// provider are inert substitutes. Navigation and measurement use the real handlers.
function visit(choices: privacy.PrivacyChoices | null, dnt = false) {
  const events: unknown[][] = [];
  const jumps: string[] = [];
  const location = Object.assign(new URL("https://scalecad.ai/platform"), { assign: (url: string) => jumps.push(url) });
  const window = capturePhase();
  const document = capturePhase();
  const session = { user: null as number | null, passwordSignup: true };
  const state: unknown[] = [];
  let index = 0;
  const effects: (() => void | (() => void))[] = [];
  const react = {
    createContext: () => ({}), useContext: () => session, useRef: (current: unknown) => ({ current }),
    useEffect: (effect: () => void) => effects.push(effect),
    useState(initial: unknown) {
      const i = index++;
      if (i === state.length) state.push(initial);
      return [state[i], (v: unknown) => { state[i] = v; }];
    },
  };
  const modules: Record<string, unknown> = {
    react, "react/jsx-runtime": createRequire(import.meta.url)("react/jsx-runtime"), "next/link": { default: "a" },
    "next/navigation": { usePathname: () => location.pathname }, "@/lib/site/navigation": navigation,
    "./campaign-attribution.ts": campaign,
    "@/lib/analytics-privacy": labels, "@/lib/app-routes": routes, "@/lib/rb2b": { rb2bAllowed, startVisitorTool: () => true },
    "posthog-js": { default: { __loaded: true, capture: (...args: unknown[]) => events.push(args) } },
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
  modules["@/lib/analytics"] = load(client);
  const { Analytics } = load(analytics) as typeof import("../analytics");
  const { SiteCta } = load(shell) as typeof import("./site-shell");
  function mount() {
    index = 0;
    Analytics({ token: "fixture" });
    const cleanups = effects.splice(0).map(run => run());
    return () => cleanups.forEach(cleanup => cleanup?.());
  }
  const initial = mount();
  initial();
  const unmount = mount();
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
  return { click, jumps, session, unmount, withdraw: () => { choices = null; } };
}

test("one create-account click survives the public visitor tool's required document change", () => {
  for (const visitors of [false, true]) {
    const page = visit({ ...privacy.NONE, analytics: true, visitors });
    const measured = page.click();
    assert.deepEqual(page.jumps, visitors ? ["https://scalecad.ai/signup"] : []);
    assert.deepEqual(measured, [["site_create_account_clicked", {}]], `visitors=${visitors}`);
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
