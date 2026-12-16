import assert from "node:assert/strict";
import { test } from "node:test";
import { liveRecordLink, retiredRecordLink, redactRecordLinks } from "./record-link-validation.mjs";

const origin = "https://example.test";
const issued = {
  is_public: true, share_status: "active", share_url: "/s/cost/fixture-X_1",
  share_created_at: "2026-12-10T00:00:00Z", share_expires_at: "2026-12-17T00:00:00Z",
  share_end_date_added: false, share_ended_at: null,
  share_shows: { include_cad: false, include_cost: false },
};

test("the visible link is the one just created without CAD or cost", () => {
  const url = origin + issued.share_url;
  assert(liveRecordLink(issued, url, origin));
  assert(!liveRecordLink(issued, url + "other", origin));
  assert(!liveRecordLink(issued, url, "https://another.test"));
  for (const field of ["include_cad", "include_cost"]) {
    assert(!liveRecordLink({ ...issued, share_shows: { ...issued.share_shows, [field]: true } }, url, origin));
  }
  assert(!redactRecordLinks(`input="${url}" anchor=${issued.share_url}`).includes("fixture-X_1"));
});

test("the review reply and every private reader agree on the same closed record and time", () => {
  const patch = {
    id: "one", approval_status: "unreviewed", approved_at: null,
    is_public: false, share_status: "off", share_url: null,
    share_created_at: issued.share_created_at, share_expires_at: issued.share_expires_at,
    share_ended_at: "2026-12-10T00:01:00Z", share_end_date_added: false,
  };
  const detail = { ...patch, share_shows: issued.share_shows };
  assert(retiredRecordLink("one", issued, patch, detail, detail));
  for (const change of [
    { id: "other" }, { approval_status: "approved" }, { is_public: true }, { share_status: "active" },
    { share_url: issued.share_url }, { share_url: undefined }, { share_ended_at: null },
    { share_created_at: undefined }, { share_end_date_added: undefined }, { share_expires_at: null },
    { share_ended_at: "2026-12-10T00:02:00Z" },
  ]) {
    assert(!retiredRecordLink("one", issued, { ...patch, ...change }, detail));
    assert(!retiredRecordLink("one", issued, patch, detail, { ...detail, ...change }));
  }
  assert(!retiredRecordLink("one", issued, detail, detail));
  assert(!retiredRecordLink("one", issued, patch, undefined));
});
