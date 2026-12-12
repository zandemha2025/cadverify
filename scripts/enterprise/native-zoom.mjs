// Exercise desktop browser zoom on a throwaway Chromium profile. No host permissions.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { isLoopbackOrigin } from "../e2e/local-admin-api-key.mjs";

export async function nativeZoom(chromium, baseURL) {
  assert(isLoopbackOrigin(baseURL));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-zoom-"));
  const ext = path.join(dir, "extension");
  fs.mkdirSync(ext);
  fs.writeFileSync(
    path.join(ext, "manifest.json"),
    JSON.stringify({
      name: "ScaleCAD zoom proof",
      manifest_version: 3,
      background: { service_worker: "zoom.js" },
      version: "1.0",
    }),
  );
  fs.writeFileSync(path.join(ext, "zoom.js"), "chrome.runtime.onInstalled.addListener(() => {});");
  let context;
  async function close() {
    try {
      await context?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  try {
    context = await chromium.launchPersistentContext(path.join(dir, "profile"), {
      baseURL,
      channel: "chromium",
      headless: true,
      viewport: null,
      reducedMotion: "reduce",
      args: ["--window-size=1280,900", "--disable-extensions-except=" + ext, "--load-extension=" + ext],
    });
    const page = context.pages()[0];
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 10000 }));
    const size = () =>
      page.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
        density: devicePixelRatio,
        scale: visualViewport.scale,
      }));
    async function zoom(factor) {
      assert([1, 2].includes(factor));
      assert.equal(new URL(page.url()).origin, baseURL);
      const before = await size();
      const [from, to] = await worker.evaluate(async (factor) => {
        const [tab] = await chrome.tabs.query({ active: true });
        const from = await chrome.tabs.getZoom(tab.id);
        await chrome.tabs.setZoom(tab.id, factor);
        return [from, await chrome.tabs.getZoom(tab.id)];
      }, factor);
      assert.equal(to, factor);
      const target = (before.width * from) / to;
      await page.waitForFunction((goal) => Math.abs(innerWidth - goal) <= 1, target, { timeout: 5000 });
      const after = await size();
      assert.equal(after.scale, 1);
      assert(Math.abs(after.density - (before.density * to) / from) < 0.01);
      return { from, to, before, after };
    }
    return { page, zoom, close };
  } catch (error) {
    await close();
    throw error;
  }
}
