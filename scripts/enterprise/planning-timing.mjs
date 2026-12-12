import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { checkWorkspace } from "./workspace-browser.mjs";

await checkWorkspace(async ({ p, by, button, clickFor, link, rec, section, dir }) => {
  await p.setViewportSize({ width: 1280, height: 900 });
  await p.goto("/app/decisions/planning");
  const exercise = link(p, "Change a fixture used 100 times");
  await exercise.waitFor();
  const timings = [];
  for (let run = 0; run <= 5; run++) {
    const start = performance.now();
    await exercise.click();
    await section(p, "Fixture and affected uses").click();
    await by(p, "Fixture revision").fill("D");
    const result = await clickFor(p, "Run scenario", "/planning/preview");
    const scope = p
      .locator("dl.desk-facts div")
      .filter({ has: p.getByText("Affected uses", { exact: true }) });
    await scope.getByText(/link-99/).waitFor();
    const visible = await scope.locator("dd").innerText();
    const expected = Array.from({ length: 100 }, (_, n) => "link-" + n).sort();
    rec(
      "Exact 100-use revision D result",
      result.inputs.tooling.tool.revision === "D" &&
        JSON.stringify(result.report.sector.affected_uses) === JSON.stringify(expected) &&
        visible === expected.join(" · "),
    );
    if (run) timings.push(Math.round(performance.now() - start));
    await link(p, "Planning").last().click();
    await exercise.waitFor();
  }
  const median = [...timings].sort((a, b) => a - b)[2];
  fs.writeFileSync(dir + "/timings.json", JSON.stringify({ ms: timings, median, limit: 2000 }, null, 2));
  rec("Median correct visible result under two seconds", median <= 2000);
});
