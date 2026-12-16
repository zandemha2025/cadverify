import assert from "node:assert/strict";
import test from "node:test";
import { batchEntryNote, batchPrompt, canStartBatch, catalogAccess } from "../many/catalog-model.ts";
import { storedZip } from "../many/catalog-zip.ts";
import { classifyFiles } from "./part-choice.ts";

const allowance = (remaining: number) => catalogAccess({
  catalog: { eligible: true, phone_verification_required: false, cap: 7, remaining, used: 7 - remaining, reserved: 0 },
});

test("the first choice counts CAD entries in one ZIP and keeps the original file for review", async () => {
  const entries = ["二.stl", "parts/A.stp", "__MACOSX/._A.stp", "notes.txt"].map(name => ({
    name, data: new Blob(["fixture"]),
  }));
  const zip = new File([await storedZip(entries)], "組立.zip");
  const choice = await classifyFiles([zip]);
  assert.ok(choice.kind === "many");
  assert.equal(choice.parts, 2);
  assert.equal(choice.files.length, 1);
  assert.equal(choice.files[0], zip);
  const one = new File([await storedZip(entries.slice(1))], "one.zip");
  assert.deepEqual(await classifyFiles([one]), { kind: "ok", name: "one.zip" });
  assert.equal((await classifyFiles([new File([], "empty.zip")])).kind, "bad");
  const loose = await classifyFiles([zip, one]);
  assert.ok(loose.kind === "many");
  assert.equal(loose.parts, undefined);
  assert.match(batchPrompt(allowance(7), loose.files.length), /2 files selected/);
});

test("no batch handoff when the account can only check a single part", () => {
  const personal = catalogAccess({ catalog: { eligible: false } });
  for (const a of [personal, allowance(0), catalogAccess(null), { kind: "loading" } as const]) {
    assert.equal(canStartBatch(a), false);
    assert.match(batchPrompt(a, 1, 2), /2 CAD files.*Unzip it and choose one part/);
    assert.doesNotMatch(batchEntryNote(a), /50/);
    assert.match(batchPrompt(a, 3), /3 files selected.*Choose one part/);
  }
  for (const a of [allowance(7), catalogAccess({ plan: "pilot" })]) {
    assert.equal(canStartBatch(a), true);
    assert.match(batchPrompt(a, 1, 2), /2 CAD files.*before uploading/);
  }
  assert.match(batchEntryNote(allowance(7)), /7 free/);
  assert.match(batchEntryNote(allowance(5)), /5 of 7/);
});
