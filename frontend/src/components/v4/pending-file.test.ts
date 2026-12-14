import assert from "node:assert/strict";
import test from "node:test";
import { setPendingFile, setPendingLink, takePendingFile, takePendingLink } from "./pending-file.ts";

test("the top picker hands over one local review, never a check", () => {
  const part = new File(["local"], "خلية-支架.STEP");
  setPendingFile(part, "review");
  const next = takePendingFile();
  assert.equal(next?.file, part);
  assert.equal(next?.intent, "review");
  assert.equal(takePendingFile(), null);
});

test("the disclosed Home shortcut can run one part, but always reviews ZIP archives first", () => {
  for (const [filename, intent] of [["spacer.iges", "check"], ["gear.stl.gz", "check"], ["板.ZIP", "review"]]) {
    const part = new File(["local"], filename);
    setPendingFile(part, "check");
    const next = takePendingFile();
    assert.equal(next?.file, part);
    assert.equal(next?.intent, intent);
  }
});

test("a later choice replaces both an old link and an old file", () => {
  const old = new File(["1"], "first.stl");
  const fresh = new File(["2"], "second.stl");
  const url = "https://example.test/part";
  setPendingLink(url);
  setPendingFile(old, "check");
  setPendingFile(fresh, "review");
  assert.equal(takePendingFile()?.file, fresh);
  assert.equal(takePendingLink(), null);
  setPendingFile(old, "check");
  setPendingLink(url);
  assert.equal(takePendingFile(), null);
  assert.equal(takePendingLink(), url);
  assert.equal(takePendingLink(), null);
});
