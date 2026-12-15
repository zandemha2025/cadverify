import assert from "node:assert/strict";
import test from "node:test";

import {
  checkGuideLines,
  guidePrice,
  reconcileSuccessfulUploadAborts,
  recoverableUploadAbortKey,
  redactRequestUrl,
} from "./training-guide-e2e.mjs";

const appUrl = "http://127.0.0.1:3001";
const signedPartUrl =
  "http://127.0.0.1:5001/bucket/direct-uploads/org/upload/batch.zip" +
  "?uploadId=provider-secret&partNumber=1&AWSAccessKeyId=test&Signature=secret";

test("training-guide diagnostics redact every provider query credential", () => {
  assert.equal(
    redactRequestUrl(signedPartUrl),
    "http://127.0.0.1:5001/bucket/direct-uploads/org/upload/batch.zip",
  );
  assert.equal(redactRequestUrl("not a URL"), "<invalid-url>");
});

test("only exact multipart upload and completion requests are recoverable aborts", () => {
  const partKey = recoverableUploadAbortKey("PUT", signedPartUrl, appUrl);
  assert.match(partKey, /^multipart-part\|/);
  assert.equal(recoverableUploadAbortKey("GET", signedPartUrl, appUrl), null);
  assert.equal(
    recoverableUploadAbortKey(
      "PUT",
      "http://127.0.0.1:5001/bucket/direct-uploads/org/upload/batch.zip?partNumber=1",
      appUrl,
    ),
    null,
  );
  assert.match(
    recoverableUploadAbortKey(
      "POST",
      `${appUrl}/api/proxy/uploads/01KXTESTUPLOAD000000000000/complete`,
      appUrl,
    ),
    /^multipart-complete\|/,
  );
  assert.equal(
    recoverableUploadAbortKey(
      "POST",
      "http://127.0.0.1:5001/api/proxy/uploads/01KXTESTUPLOAD000000000000/complete",
      appUrl,
    ),
    null,
  );
});

test("an aborted upload passes diagnostics only with the same request's 2xx receipt", () => {
  const key = recoverableUploadAbortKey("PUT", signedPartUrl, appUrl);
  const pending = [{
    key,
    evidence: {
      method: "PUT",
      url: redactRequestUrl(signedPartUrl),
      error: "net::ERR_ABORTED",
    },
  }];

  const recovered = reconcileSuccessfulUploadAborts(pending, new Map([[key, 200]]));
  assert.equal(recovered.expected.length, 1);
  assert.equal(recovered.expected[0].recoveredStatus, 200);
  assert.deepEqual(recovered.failures, []);

  const unmatched = reconcileSuccessfulUploadAborts(
    pending,
    new Map([[`${key}|different-request`, 200]]),
  );
  assert.deepEqual(unmatched.expected, []);
  assert.equal(unmatched.failures.length, 1);
  assert.match(unmatched.failures[0].reason, /no exact matching successful HTTP response/);
  assert.doesNotMatch(JSON.stringify(unmatched), /Signature=|AWSAccessKeyId=/);
});

test("the guide checks each printed line and price to the precision of the saved estimate", () => {
  assert.equal(guidePrice(30), "$30.00");
  assert.equal(guidePrice(3.1284), "$3.1284");
  assert.equal(guidePrice(3.8), "$3.80");
  assert.equal(guidePrice(0.004), "$0.004");
  assert.throws(() => guidePrice(NaN));
  const estimate = { process: "mjf", quantity: 1000, unit_cost_usd: 3.1284 };
  const rows = ["0.0321", "0.1811", "0.6125", "2.3027"].map((line_usd) => ({ line_usd, unit_cost_usd: "3.1284" }));
  checkGuideLines(rows, estimate);
  for (const wrong of [{ unit_cost_usd: "3.13" }, { line_usd: "0.032" }, { line_usd: "" }]) {
    assert.throws(() => checkGuideLines([{ ...rows[0], ...wrong }, ...rows.slice(1)], estimate));
  }
  assert.throws(() => checkGuideLines([], estimate));
});
