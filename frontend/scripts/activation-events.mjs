import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";

// Interpret the SDK's serialized requests in memory. Never write the payloads.
export function decodeEvents(buffer) {
  assert(buffer?.length, "Missing event body");
  const plain = buffer[0] === 31 && buffer[1] === 139
    ? gunzipSync(buffer, { maxOutputLength: 4 * 1024 * 1024 })
    : buffer;
  const text = plain.toString("utf8");
  const payload = text.startsWith("data=")
    ? Buffer.from(new URLSearchParams(text).get("data"), "base64").toString("utf8")
    : text;
  const decoded = JSON.parse(payload);
  const events = Array.isArray(decoded) ? decoded : decoded?.batch ?? [decoded];
  assert(Array.isArray(events) && events.length &&
    events.every(item => typeof item?.event === "string" && item.properties), "Unexpected event format");
  return events;
}

// A good total can still mix one visitor's signup with another person's result.
// Batches can arrive out of order. Verify the SDK's actual identity handoff.
export function verifyConversion(events, privateValues, { base, consentedAt, focusedAt }) {
  const serialized = JSON.stringify(events);
  assert(!privateValues.some(value => value && serialized.includes(value)), "Private data in telemetry");
  assert(!events.some(e => e.event === "$snapshot"), "Recording without permission");
  assert(Number.isSafeInteger(consentedAt) && consentedAt > 0 &&
    events.every(row => Date.parse(row.timestamp) >= consentedAt), "Event before consent or missing time");
  const one = (name, match = () => true) => {
    const found = events.filter(e => e.event === name && match(e.properties));
    assert(found.length === 1, "Expected one " + name);
    return found[0];
  };
  const home = one("$pageview", p => p.surface === "site" && p.$pathname === "/" && p.status === "signed_out");
  const click = one("site_create_account_clicked");
  const signup = one("signup_completed");
  const opened = one("saved_part_result_opened");
  const visitor = home.properties.distinct_id;
  const member = opened.properties.distinct_id;
  assert(visitor && member && visitor !== member && click.properties.distinct_id === visitor, "Wrong visitor at account entry");
  assert(signup.properties.auth_provider === "password" && [visitor, member].includes(signup.properties.distinct_id), "Wrong signup");
  const link = one("$identify").properties;
  assert(link.$anon_distinct_id === visitor && link.distinct_id === member, "Unexpected identity link");
  const syncs = events.filter(row => row.event === "account_context_synced");
  assert(syncs.length && syncs.every(row => row.properties.distinct_id === member), "Missing or unrelated account update");
  for (const row of [home, click, signup, opened, ...syncs]) {
    assert(row.properties.$current_url?.startsWith(base + "/"), "Event missing its site origin");
  }
  const [visited, clicked, created, answered] = [home, click, signup, opened].map(row => Date.parse(row.timestamp));
  assert(visited <= clicked && clicked <= created, "Signup preceded the visit or click");
  assert(Number.isSafeInteger(focusedAt) && created <= focusedAt && focusedAt <= answered,
    "Focus must follow signup and precede activation");
  return { signedOutVisits: 1, accountClicks: 1, passwordSignups: 1, joined: true, resultsOpened: 1 };
}
