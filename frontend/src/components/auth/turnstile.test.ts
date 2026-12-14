import assert from "node:assert/strict";
import { test } from "node:test";
import { mountTurnstile, type ChallengePhase } from "./turnstile.ts";

type Script = { nonce?: string; src: string; onload(): void; onerror(): void; remove(): void };
type Challenge = {
  size: string;
  callback(token: string): void;
  "expired-callback"(): void;
  "timeout-callback"(): void;
  "error-callback"(): void;
};

test("a blocked challenge recovers in place and retired callbacks cannot submit stale tokens", async (t) => {
  const scripts: Script[] = [];
  const removed: string[] = [];
  const widgets: Challenge[] = [];
  const updates: [string | null, ChallengePhase][] = [];
  const api = {
    render(_: HTMLElement, options: Challenge): string | undefined {
      widgets.push(options);
      return String(widgets.length);
    },
    remove(id: string) { removed.push(id); },
  };
  const browser = { turnstile: undefined as typeof api | undefined };
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  });
  Object.assign(globalThis, {
    window: browser,
    document: {
      createElement: () => ({ remove() {} }),
      head: { append: (script: Script) => scripts.push(script) },
    },
  });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const start = () => mountTurnstile({ clientWidth: 236 } as HTMLElement,
    { siteKey: "fixture", nonce: "document-nonce", theme: "light" },
    (token, phase) => updates.push([token, phase]));
  const first = start();
  assert.equal(scripts[0].nonce, "document-nonce");
  scripts[0].onerror();
  await flush();
  assert.deepEqual(updates.at(-1), [null, "failed"]);
  first();
  const abandoned = start();
  const retry = start();
  abandoned();
  assert.equal(scripts.length, 2, "A retry loads once, even across a form switch");
  assert.equal(scripts[1].src, scripts[0].src);
  browser.turnstile = api;
  scripts[1].onload();
  await flush();
  assert.equal(widgets.length, 1);
  assert.equal(widgets[0].size, "compact");
  widgets[0].callback("first-answer");
  assert.deepEqual(updates.at(-1), ["first-answer", "ready"]);
  widgets[0]["expired-callback"]();
  assert.deepEqual(updates.at(-1), [null, "expired"]);
  widgets[0].callback("late-answer");
  assert.deepEqual(updates.at(-1), [null, "expired"]);
  retry();
  const last = start();
  await flush();
  assert.equal(scripts.length, 2, "Reuse the loaded API after expiry");
  widgets[1].callback("fresh-answer");
  widgets[0]["error-callback"]();
  assert.deepEqual(updates.at(-1), ["fresh-answer", "ready"]);
  widgets[1]["error-callback"]();
  assert.deepEqual(updates.at(-1), [null, "failed"]);
  last();
  const pending = start();
  await flush();
  widgets[2]["timeout-callback"]();
  assert.deepEqual(updates.at(-1), [null, "expired"]);
  pending();
  assert.deepEqual(removed, ["1", "2", "3"]);
  browser.turnstile = { ...api, render: () => undefined };
  const rejected = start();
  await flush();
  assert.deepEqual(updates.at(-1), [null, "failed"], "An empty widget gets a visible retry");
  rejected();
});
