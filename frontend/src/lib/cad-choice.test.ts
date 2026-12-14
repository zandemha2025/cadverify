import test from "node:test";
import assert from "node:assert/strict";
import { cadChoiceIssue } from "./cad-choice.ts";
import { CAD_MAX_BYTES } from "./upload-limit.ts";

test("only a supported, nonempty CAD file within the upload limit can begin a check", () => {
  for (const name of ["part.STL", "براکت.STEP", "部品.stp", "part.IGES", "part.igs", "part.step.gz", "parts.zip"]) {
    assert.equal(cadChoiceIssue({ name, size: CAD_MAX_BYTES }), null);
  }
  assert.match(cadChoiceIssue({ name: "fixture.stl", size: 0 }) ?? "", /empty/);
  assert.match(cadChoiceIssue({ name: "fixture.stp", size: CAD_MAX_BYTES + 1 }) ?? "", /2 GB/);
  for (const name of ["", "part.step.txt", "部品." + "z".repeat(250), "ملف.pdf"]) {
    const issue = cadChoiceIssue({ name, size: 1 });
    assert.match(issue ?? "", /STEP, STL or IGES/);
    assert(!name || !issue?.includes(name), "Unsupported names stay out of the message");
  }
});
