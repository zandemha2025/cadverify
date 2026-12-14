// Run with the directory downloaded from the CI recording. The raw screenshots
// stay out of public/. Inspect the frames and displayed numbers before publishing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sharp = createRequire(import.meta.url)("sharp");
sharp.concurrency(1);
sharp.cache(false);

const [source, out = fileURLToPath(new URL("../public/tour/", import.meta.url))] = process.argv.slice(2);
const capture = JSON.parse(await readFile(join(source, "capture.json"), "utf8"));
assert.equal(capture.passed, true, "Use a completed recording");
assert.match(capture.commit, /^[0-9a-f]{40}$/);
assert.equal(capture.part.volume, 66244.3);
const frames = new Map(capture.frames.map(({ name, sha256 }) => [name, sha256]));
assert.equal(frames.size, capture.frames.length);
const turns = Array.from({ length: 36 }, (_, i) => "view-" + String(i).padStart(2, "0"));
assert.equal(new Set(turns.map(name => frames.get(name))).size, 36);
for (const [quantity, unit, minimum, conditional] of [[100, "14.37", "14.37", false], [1000, "13.49", "13.49", false], [10000, "12.42", "3.66", true]]) {
  const result = capture.results.find(row => row.amount === quantity);
  assert.equal(result.conditional, conditional);
  assert.equal(result.lowestDisplayed, "$" + minimum);
  assert.ok(result.selected.includes("Filament printing · $" + unit + " each"));
}

async function frame(name) {
  const bytes = await readFile(join(source, name + ".png"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), frames.get(name), name);
  return sharp(bytes);
}

async function save(img, name, quality = 90) {
  await img.webp({ quality, effort: 5 }).toFile(join(out, name + ".webp"));
}

async function region(name, left, top, width, height) {
  const base = await frame(name);
  const meta = await base.metadata();
  assert.equal(meta.width, 2160);
  assert.equal(meta.height, 1350);
  return base.extract({ left, top, width, height });
}

async function canvas(name) {
  const img = await frame(name);
  const { width, height } = await img.metadata();
  assert.ok(Math.abs(width - 690) <= 2 && Math.abs(height - 690) <= 2);
  const side = 640;
  return img.extract({ left: Math.floor((width - side) / 2), top: Math.floor((height - side) / 2), width: side, height: side });
}

await mkdir(out, { recursive: true });
await save((await frame("process")).resize(1728), "process");
await save(await canvas(turns[0]), "housing", 92);
await save(await canvas("inside"), "inside", 92);

const tile = 464;
const cells = [];
for (const [index, name] of turns.entries()) {
  cells.push({
    input: await (await canvas(name)).resize(tile).png().toBuffer(),
    left: tile * (index % 6),
    top: tile * Math.floor(index / 6),
  });
}
const scene = { width: tile * 6, height: tile * 6, channels: 3, background: "#f4f5f7" };
await save(sharp({ create: scene }).composite(cells), "rotation", 82);
for (const [name, output] of [["process", "part"], ["finding-0", "finding"]]) {
  await save((await region(name, 255, 332, 918, 602)).resize(900), output);
}
await save((await region("shop", 0, 225, 1422, 972)).resize(1100), "machine");
for (const quantity of [100, 1000, 10000]) {
  const name = "cost-" + quantity;
  await save((await region(name, 39, 562, 1365, 637)).resize(1200), name, 94);
}
console.log("Prepared the bearing housing tour from " + capture.commit);
