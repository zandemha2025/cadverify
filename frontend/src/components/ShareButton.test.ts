import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const modules = createRequire(import.meta.url);
const ts = modules("typescript");
const fileName = "./ShareButton.tsx";
const { outputText } = ts.transpileModule(readFileSync(new URL(fileName, import.meta.url), "utf8"), {
  fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function button() {
  const state: unknown[] = [];
  let cursor = 0;
  const useState = (initial: unknown) => {
    const slot = cursor++;
    if (!(slot in state)) state[slot] = initial;
    return [state[slot], (value: unknown) => { state[slot] = value; }];
  };
  const imports: Record<string, unknown> = {
    react: { useState }, "react/jsx-runtime": modules("react/jsx-runtime"),
    "lucide-react": { Share2: "i" }, "@/components/ui/button": { Button: "button" },
    "@/components/ui/status-badge": { StatusBadge: "span" }, "./ShareModal": { default: "dialog" },
    "@/lib/api": {
      shareCostDecision: async () => ({ share_url: "/generated" }), unshareCostDecision: async () => {},
      shareAnalysis: async () => ({ share_url: "/analysis" }), unshareAnalysis: async () => {},
    },
  };
  const exports = {};
  runInNewContext(outputText, { exports, require: (k: string) => imports[k] ?? {} });
  const render = (exports as typeof import("./ShareButton")).default;
  return (props: Parameters<typeof render>[0]) => {
    cursor = 0;
    const [top, modal] = render(props).props.children;
    const controls = modules("react").Children.toArray(top.props.children);
    const click = (label: string) => controls.find((child: { props?: { children?: string } }) => child.props?.children === label)?.props.onClick;
    return {
      shared: controls.some((child: { props?: { label?: string } }) => child.props?.label === "Shared"),
      share: top.props.onClick,
      copy: click("Copy link"),
      revoke: click("Revoke"),
      modal: modal?.props,
    };
  };
}

for (const initial of ["/saved", null]) {
  test(`a retired cost link closes the modal and removes Copy without remounting (${initial ? "saved" : "created here"})`, async () => {
    const render = button();
    let url = initial;
    const view = () => render({
      kind: "cost", analysisId: "one", shareUrl: url,
      onShareChange: (next: string | null) => { url = next; },
    });
    if (initial) view().copy();
    else await view().share();
    assert.equal(view().modal.shareUrl, initial ?? "/generated");
    url = null;
    assert.equal(view().shared, false);
    assert.equal(view().modal, undefined);
    assert.equal(view().copy, undefined);
    assert.equal(view().revoke, undefined);
    await view().share();
    assert.equal(url, "/generated");
    view().modal.onClose();
    await view().revoke();
    assert.equal(url, null);
    assert.equal(view().shared, false);
  });
}

test("analysis sharing still creates and revokes its own link", async () => {
  const render = button();
  const view = () => render({ analysisId: "analysis" });
  await view().share();
  assert.equal(view().modal.shareUrl, "/analysis");
  view().modal.onClose();
  await view().revoke();
  assert.equal(view().shared, false);
});
