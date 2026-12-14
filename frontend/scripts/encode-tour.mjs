// Create a silent, first-party walkthrough from the checked viewer frames.
// Run after prepare-tour.mjs, with the same source and output directories.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [source, out = fileURLToPath(new URL("../public/tour/", import.meta.url))] = process.argv.slice(2);
const sharp = createRequire(import.meta.url)("sharp");
sharp.concurrency(1);
sharp.cache(false);

const capture = JSON.parse(await readFile(join(source, "capture.json"), "utf8"));
assert.equal(capture.passed, true);
const images = new Map(capture.frames.map(frame => [frame.name, frame.sha256]));
async function shot(name) {
  const bytes = await readFile(join(source, name + ".png"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), images.get(name));
  return sharp(bytes);
}

const width = 1440, height = 810, fps = 12;
const cues = [
  ["Part inspection", ["How would", "you make", "this part?"], ["Start with a bearing", "housing. Turn it to inspect", "the outside and the bore."], 66],
  ["Design review", ["The sides", "could stick", "in a mold."], ["The purple walls have no", "taper. This face needs 2°", "to help it slide out."], 60],
  ["Machine fit", ["It fits the", "printer."], ["A run of 100 takes about", "113 machine hours. Is the", "printer free that long?"], 54],
  ["Order size", ["100 parts", "$14.37 each"], ["Filament printing on this", "printer, using typical rates."], 36],
  ["Order size", ["1,000 parts", "$13.49 each"], ["Estimated labor falls", "to $3.79 per part."], 30],
  ["Order size", ["10,000 parts", "$12.42 each"], ["Molding at $3.66 needs", "a redesign and a switch", "from PLA to polypropylene."], 60],
  ["Make or buy", ["Make $14.37", "Buy $15.89"], ["Back at 100 parts, compare", "your printer with a shop.", "These are estimates.", "Ask for a quote to confirm."], 72],
];

function svg(w, h, contents) {
  return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' + contents + '</svg>');
}

function lines(values, x, y, size, gap, color, weight = 400) {
  return values.map((value, i) => '<text x="' + x + '" y="' + (y + i * gap) +
    '" fill="' + color + '" font-size="' + size + '" font-family="Helvetica Neue, Arial, sans-serif" font-weight="' +
    weight + '">' + value + '</text>').join("");
}

function title(index) {
  const [name, heading, note] = cues[index];
  const step = [0, 1, 2, 3, 3, 3, 4][index];
  const marks = [0, 1, 2, 3, 4].map(i => '<rect x="' + (50 + i * 84) +
    '" y="747" rx="2" width="76" height="5" fill="' + (i <= step ? "#ff6026" : "#464945") + '"/>').join("");
  return svg(524, height,
    '<rect width="524" height="810" fill="#141715"/>' +
    '<path transform="translate(51 46)" d="M17 0L33 9V27L17 36L1 27V9ZM1 9L17 18L33 9M17 18V36" fill="none" stroke="white" stroke-width="3" stroke-linejoin="round"/>' +
    lines(["ScaleCAD"], 98, 76, 34, 0, "#fff", 700) +
    lines(["0" + (step + 1) + "   /   " + name], 50, 214, 26, 0, "#ff814c", 600) +
    lines(heading, 48, 311, 64, 71, "#fff", 700) +
    lines(note, 50, heading.length === 3 ? 537 : 481, 30, 42, "#e7e9e7") + marks);
}

async function scene(index, focus, bg = "#f5f6f8", extra = []) {
  const { data, info } = await focus.png().toBuffer({ resolveWithObject: true });
  assert(info.width <= width - 524 && info.height <= height);
  const left = Math.floor((width + 524 - info.width) / 2);
  const top = Math.floor((height - info.height) / 2);
  return sharp({ create: { width, height, channels: 3, background: bg } })
    .composite([{ input: data, left, top }, ...extra, { input: title(index), left: 0, top: 0 }])
    .removeAlpha().raw().toBuffer();
}

const encode = spawn("ffmpeg", [
  "-loglevel", "error", "-threads", "1", "-filter_threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24",
  "-s", width + "x" + height, "-r", String(fps), "-i", "pipe:0", "-an", "-c:v", "libx264",
  "-threads", "1", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
  "-y", join(out, "inside-scalecad.mp4"),
], { stdio: ["pipe", "ignore", "inherit"] });
const done = once(encode, "close");
let position = 0;
async function emit(image, count) {
  const data = await image;
  assert.equal(data.length, width * height * 3);
  for (let i = 0; i < count; i++) {
    if (!encode.stdin.write(data)) await once(encode.stdin, "drain");
  }
  position += count;
}
const asset = name => sharp(join(out, name + ".webp"));
const stamp = n => new Date(Math.round(1000 * n / fps)).toISOString().slice(11, 23);
const track = ["WEBVTT"];
try {
  for (const [index, [, heading, note, ticks]] of cues.entries()) {
    const start = position;
    if (index === 0) {
      await emit(scene(index, asset("process").resize(916)), 18);
      for (let frame = 0; frame < 36; frame++) {
        const raw = await shot("view-" + String(frame).padStart(2, "0"));
        await emit(scene(index, raw.extract({ left: 26, top: 25, width: 640, height: 640 })), 1);
      }
      await emit(scene(index, asset("inside")), 12);
    } else if (index === 1) {
      await emit(scene(index, asset("finding")), 36);
      const turned = await shot("location-0");
      await emit(scene(index, turned.extract({ left: 262, top: 330, width: 916, height: 658 })), 24);
    } else if (index === 2) {
      const build = asset("machine").resize(916);
      const mask = svg(530, 84, '<rect width="530" height="84" fill="#f5f6f8"/>');
      await emit(scene(index, build, "#f5f6f8", [{ input: mask, left: 524, top: 90 }]), ticks);
    } else if (index < 6) {
      const graph = await shot("cost-" + [100, 1000, 10000][index - 3]);
      await emit(scene(index, graph.extract({ left: 38, top: 436, width: 1370, height: 765 }).resize(894), "white"), ticks);
    } else {
      const panel = await shot("process");
      await emit(scene(index, panel.extract({ left: 1465, top: 150, width: 632, height: 517 }).resize(820), "white"), 44);
      await emit(scene(index, asset("process").resize(916)), ticks - 44);
    }
    assert.equal(position - start, ticks);
    const caption = heading.join(" ") + "\n" + note.join(" ");
    track.push(stamp(start) + " --> " + stamp(position) + "\n" + caption);
  }
} finally {
  encode.stdin.end();
}
assert.equal((await done)[0], 0);
await writeFile(join(out, "inside-scalecad.vtt"), track.join("\n\n") + "\n");
console.log(position + " frames, " + (position / fps) + " seconds");
