import { createRequire } from "node:module";
const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const sharp = require("sharp");

// Sample the actual paint under visible text on gradients and translucent panels.
// Do not sample antialiased text pixels as the foreground. This covers the viewport only.
export const luminance = (rgb) =>
  rgb.slice(0, 3).reduce((acc, byte, i) => {
    const channel = byte / 255;
    return (
      acc + [0.2126, 0.7152, 0.0722][i] * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    );
  }, 0);
export async function visibleContrast(page) {
  const runs = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT);
    const result = [];
    while (walker.nextNode()) {
      const node = walker.currentNode,
        label = node.textContent.trim(),
        el = node.parentElement;
      if (
        !label ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        el.closest("button:disabled,[aria-disabled=true],.sr,[aria-hidden=true]")
      )
        continue;
      const style = getComputedStyle(el);
      const color = style.color.match(/[.\d]+/g)?.map(Number);
      if (!color || !style.color.startsWith("rgb")) continue;
      let opacity = color[3] ?? 1;
      for (let parent = el; parent; parent = parent.parentElement)
        opacity *= Number(getComputedStyle(parent).opacity);
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) {
        const x = Math.floor(box.left + box.width / 2),
          y = Math.floor(box.top + box.height / 2);
        if (!box.width || !box.height || !el.contains(document.elementFromPoint(x, y))) continue;
        result.push({ label: label.slice(0, 60), x, y, color: color.slice(0, 3), opacity });
      }
    }
    return result;
  });
  const style = await page.addStyleTag({ content: "main,main *{-webkit-text-fill-color:transparent!important}" });
  let png;
  try {
    png = await page.screenshot({ scale: "css" });
  } finally {
    await style.evaluate((el) => el.remove());
  }
  const { info, data } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return runs.map((run) => {
    const i = (run.y * info.width + run.x) * info.channels;
    const bg = [...data.subarray(i, i + 3)];
    const paint = run.color.map((byte, i) => byte * run.opacity + bg[i] * (1 - run.opacity));
    const a = luminance(paint),
      b = luminance(bg);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    return { ...run, bg, ratio: Math.floor(ratio * 100) / 100 };
  });
}
