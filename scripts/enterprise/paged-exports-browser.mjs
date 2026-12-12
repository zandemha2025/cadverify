// Run in the disposable workspace. The assembler itself receives no network or database credentials.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(
  async ({ p, rec, button, txt, clickFor, req, view, captureViewport, noClip, zoom }) => {
    const tool = fileURLToPath(new URL("./assemble_export.py", import.meta.url));
    const work = mkdtempSync(join(tmpdir(), "sc-pages-"));
    const folder = join(work, "export");
    const file = (name) => join(folder, name);
    const page = (n) => file("page-" + n + ".csv");
    const collect = (...args) => spawnSync(process.env.PYTHON, ["-I", "-S", tool, ...args, folder], {
      env: { HOME: work, PATH: process.env.PATH, LANG: "en_US.UTF-8" },
      encoding: "utf8",
      timeout: 15000,
    });
    const outputs = () => readdirSync(folder).filter((name) => name.startsWith("review-"));
    const expectStop = (pattern) => {
      const attempt = collect();
      return attempt.status === 2 && pattern.test(attempt.stderr) && !outputs().length;
    };

    try {
      rec("Offline example works without a backend account", collect("--example").status === 0);
      renameSync(file(outputs()[0]), join(work, "first-review"));
      const original = [1, 2, 3].map((n) => readFileSync(page(n), "utf8"));
      renameSync(page(3), join(work, "pending"));
      rec("Interruption after page two produces no import", expectStop(/Missing page 3 of 3/));
      writeFileSync(page(3), original[2].replace("part 81", "altered"));
      rec("Wrong byte hash holds the handoff", expectStop(/SHA-256 mismatch on page 3/));
      writeFileSync(page(3), original[0]);
      writeFileSync(page(1), original[2]);
      rec("Swapped files are held before preview", expectStop(/mismatch on page 1/));
      writeFileSync(page(1), original[0]);
      writeFileSync(page(3), original[2]);
      const manifest = file("page-hashes.csv");
      const [head, ...lines] = readFileSync(manifest, "utf8").trimEnd().split("\r\n");
      writeFileSync(manifest, [head, ...lines.reverse(), ""].join("\r\n"));
      const controls = file("controls.csv");
      const cursor = "معاينة · " + "取引明細".repeat(32);
      writeFileSync(controls, readFileSync(controls, "utf8").replace(/local-\d{4}-\d\d-\d\d/, cursor));
      rec("Corrected pages assemble in source order", collect().status === 0 && outputs().length === 1);
      const result = file(outputs()[0]);
      const receipt = JSON.parse(readFileSync(join(result, "receipt.json"), "utf8"));
      const csv = join(result, "import.csv");
      const data = readFileSync(csv);
      const hash = createHash("sha256").update(data).digest("hex");
      rec("CSV bytes match the original page bodies in order", data.toString() ===
        original.map((raw, i) => i ? raw.slice(raw.indexOf("\r\n") + 2) : raw).join("") &&
        hash === receipt.sha256 && receipt.physical_rows === 101 && receipt.fields.expected_rows === 100);
      rec("Repeating collection reuses one immutable handoff", collect().status === 0 && outputs().length === 1);

      const offline = await p.context().browser().newContext({ viewport: { width: 1280, height: 900 } });
      const review = await offline.newPage();
      const requests = [];
      review.on("request", (r) => { if (!r.url().startsWith("file:")) requests.push(r.resourceType()); });
      await review.goto(pathToFileURL(join(result, "review.html")).href);
      await txt(review, "Fictional practice data").waitFor();
      const values = await review.locator("dl > div").evaluateAll((items) =>
        Object.fromEntries(items.map((item) => [item.querySelector("dt").textContent, item.querySelector("dd").textContent])),
      );
      rec("The private review carries the exact count, cursor and file hash",
        values.Cursor === cursor && values["Expected rows"] === "100" &&
        await txt(review, hash).isVisible());
      await review.keyboard.press("Tab");
      await review.keyboard.press("Enter");
      await txt(review, "000001").waitFor();
      rec("Keyboard opens the leading-zero source preview", await review.locator("details").evaluate((d) => d.open));
      const fit = async (width, direction = "ltr") => {
        await noClip(review, width, direction);
        const clipping = await review.locator("main,section,dd,summary,ul,li").evaluateAll((items) =>
          items.filter((node) => node.scrollWidth > node.clientWidth + 1)
            .map((node) => [node.tagName, node.scrollWidth, node.clientWidth]));
        if (clipping.length) {
          console.log("Receipt overflow", width, direction, clipping);
          await view(review, "clipping", true);
        }
        rec("Local receipt text fits at " + width + " " + direction, !clipping.length);
      };
      await fit(1440);
      await view(review, "review", true);
      await fit(320, "rtl");
      await view(review, "review-rtl", true);
      await fit(390);
      await fit(768);
      rec("Opening the receipt made no network requests", !requests.length);
      await offline.close();

      await p.goto("/app/decisions/imports");
      await txt(p, "No imports yet").waitFor();
      await button(p, "New import").click();
      await p.getByRole("combobox", { name: /^Source/ }).selectOption({ label: values.Source });
      await p.getByLabel(/^Choose file/).setInputFiles(csv);
      await p.getByText("This example uses fictional records").waitFor();
      const fill = (name, value) => p.getByRole("textbox", { name }).fill(value);
      await fill(/^Exported at/, values["Exported at"]);
      await fill(/^Cursor/, values.Cursor);
      await fill(/^Allowed facilities/, values["Allowed facilities"]);
      await p.getByRole("spinbutton", { name: /^Expected rows/ }).fill(values["Expected rows"]);
      await p.getByRole("checkbox", { name: /This export includes/ }).check();
      await view(p, "source-controls");
      const preview = () => clickFor(p, "Preview import", "/imports/preview", 201);
      const first = await preview();
      await txt(p, "Reconciliation").waitFor();
      rec("The signed preview retains the practice label and exact CSV hash",
        first.training && first.file_sha256 === hash && first.cursor === cursor && first.external_writes === 0);
      rec("The preview counts 100 source keys and one duplicate",
        first.counts.received === 101 && first.counts.accepted === 100 &&
        first.counts.duplicates === 1 && !first.counts.rejected && !first.active);
      const tail = (await req(p, "imports/" + first.id + "/rows?offset=99&limit=2")).data.rows;
      rec("The last duplicate still references the exact source key and revision",
        tail.length === 2 && tail.every((r) => r.key === "000100" && r.normalized.revision === "0001") &&
        tail[0].digest === tail[1].digest && tail[1].status === "duplicate");
      const identity = p.locator("summary").filter({ hasText: "File identity and settings" });
      await identity.focus();
      await identity.press("Enter");
      rec("The operator can compare the local file hash on screen", await txt(p, hash).first().isVisible());
      await identity.press("Enter");
      const { after } = await zoom(2);
      const notice = txt(p, "Fictional sample.");
      await notice.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await p.waitForFunction(() => document.fonts.status === "loaded");
      const zoomIsReadable = await notice.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.top > 0 && box.bottom < innerHeight &&
          document.documentElement.scrollWidth <= innerWidth &&
          element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      });
      const frame = await captureViewport(p, "zoom");
      rec("The signed review fits native 200% zoom", after.width <= 640 && zoomIsReadable &&
        Math.abs(frame.width - after.width * after.density) <= 1 &&
        Math.abs(frame.height - after.height * after.density) <= 1);
      await zoom(1);
      await button(p, "Edit and preview again").click();
      const replay = await preview();
      await txt(p, "Reconciliation").waitFor();
      const history = (await req(p, "imports")).data.imports;
      rec("Replay reuses exactly one unpublished practice snapshot",
        replay.id === first.id && replay.digest === first.digest && history.length === 1 &&
        history[0].id === first.id && history[0].training && !history[0].active);
      await view(p, "replay");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
  { desktopZoom: true },
);
