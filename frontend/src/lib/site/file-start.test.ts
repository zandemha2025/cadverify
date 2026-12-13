import test from "node:test";
import assert from "node:assert/strict";
import { FORM_MAX_BYTES } from "../upload-limit.ts";
import { fileIssue, startStep } from "./file-start.ts";

test("a ready account checks the file, a visitor goes directly to the available sign-in method", () => {
  assert.equal(startStep(true, false, false), "check");
  assert.equal(startStep(true, true, true), "check");
  assert.equal(startStep(false, true, true), "create");
  assert.equal(startStep(false, true, false), "create");
  assert.equal(startStep(false, false, true), "email");
  assert.equal(startStep(false, false, false), "managed");
});

test("a drop never silently picks one file from a group", () => {
  const file = { name: "弁 STEP ١٩.IGS", size: FORM_MAX_BYTES };
  assert.match(fileIssue([]) ?? "", /one file/i);
  assert.match(fileIssue([file, file]) ?? "", /one file/i);
  assert.equal(fileIssue([file]), null);
});

test("the first check explains what needs fixing without echoing a private file name", () => {
  const file = { name: "customer.step", size: 1 };
  for (const ext of ["STEP", "stp", "sTL", "iges", "IGS"]) {
    assert.equal(fileIssue([{ ...file, name: "part." + ext }]), null);
  }
  assert.match(fileIssue([{ ...file, size: 0 }]) ?? "", /empty/);
  assert.match(fileIssue([{ ...file, size: FORM_MAX_BYTES + 1 }]) ?? "", /100 MB/);
  const issue = fileIssue([{ ...file, name: "customer.step.txt" }]);
  assert.match(issue ?? "", /STEP, STL or IGES/);
  assert.doesNotMatch(issue ?? "", /customer/);
});

test("an existing account can continue to the workspace for a large part", () => {
  const large = [{ name: "housing.stp", size: FORM_MAX_BYTES + 1 }];
  assert.match(fileIssue(large, true) ?? "", /workspace/i);
  assert.doesNotMatch(fileIssue(large, true) ?? "", /sign in/i);
  assert.match(fileIssue([{ ...large[0], size: 3 * 1024 ** 3 }], true) ?? "", /2 GB/);
});
