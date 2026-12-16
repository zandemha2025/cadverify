import assert from "node:assert/strict";
import test from "node:test";
import { cleanAnalyticsEvent, routeLabel, publicReplayAllowed, analyticsSurface } from "./analytics-privacy.ts";

test("analytics excludes credentials, CAD identifiers, URL queries and free text", () => {
  const event = cleanAnalyticsEvent({ event: "$pageview", properties: {
    $current_url: "https://scalecad.ai/reset-password#token=secret",
    $referrer: "https://example.com/search?q=private", password: "Private1",
    filename: "secret-part.step", $pathname: "/analyses/private-id",
    $browser: "Chrome", $set: { email: "private@example.com" },
  }});
  assert.equal(event?.properties.$current_url, "https://scalecad.ai/reset-password");
  assert.equal(event?.properties.$referrer, "https://example.com/");
  assert.equal(event?.properties.$pathname, "/analyses/:id");
  assert.equal(JSON.stringify(event).includes("secret"), false);
  assert.equal(JSON.stringify(event).includes("private"), false);
  assert.equal(event?.properties.$browser, "Chrome");
});

test("replays are restricted to public pages without query strings or fragments", () => {
  assert.equal(publicReplayAllowed("/pilot", "", ""), true);
  for (const path of ["/", "/pricing", "/developers", "/sample", "/login", "/signup", "/forgot-password", "/reset-password", "/verify", "/s/token"]) {
    assert.equal(publicReplayAllowed(path, "", ""), false);
  }
  assert.equal(publicReplayAllowed("/", "?token=secret", ""), false);
  assert.equal(routeLabel("/api/proxy/analyses/customer-part-id/pdf"), "/api/proxy/analyses/:id/:id");
});

test("error telemetry redacts messages and private stack filenames", () => {
  const result = cleanAnalyticsEvent({ event: "$exception", properties: {
    $exception_list: [{ type: "TypeError", value: "private customer-part.step Password1", stacktrace: { frames: [{ filename: "https://scalecad.ai/customer-part.step?token=secret", lineno: 12, colno: 3, function: "privateName" }] } }],
  }});
  assert(!JSON.stringify(result).match(/private|customer-part|Password1|secret/));
  assert(JSON.stringify(result).includes("TypeError"));
});

test("SDK heatmap coordinates survive only for public pages", () => {
  const coordinates = { "https://scalecad.ai/pilot": [{ x: 10, y: 20, type: "click" }] };
  const mixed = { ...coordinates, "https://scalecad.ai/": [{ x: 1, y: 4, type: "click" }] };
  const event = (url: string) => cleanAnalyticsEvent({ event: "$pageleave", properties: { $current_url: url, $heatmap_data: mixed } });
  assert.deepEqual(event("https://scalecad.ai/pilot")?.properties.$heatmap_data, coordinates);
  assert.equal(event("https://scalecad.ai/")?.properties.$heatmap_data, undefined);
  assert.equal(event("https://scalecad.ai/pilot?code=private")?.properties.$heatmap_data, undefined);
  assert.equal(event("https://scalecad.ai/verify")?.properties.$heatmap_data, undefined);
});


test("page duration and scroll depth survive without private route identifiers", () => {
  const event = cleanAnalyticsEvent({ event: "$pageleave", properties: {
    $prev_pageview_duration: 12.5, $prev_pageview_max_content_percentage: 0.8,
    $prev_pageview_pathname: "/analyses/customer-id", $prev_pageview_title: "private-part.step",
  }});
  assert.equal(event?.properties.$prev_pageview_duration, 12.5);
  assert.equal(event?.properties.$prev_pageview_max_content_percentage, 0.8);
  assert.equal(event?.properties.$prev_pageview_pathname, "/analyses/:id");
  assert(!JSON.stringify(event).match(/customer-id|private-part/));
});


test("scrubbing preserves the public SDK ingestion token, never account tokens", () => {
  const clean = (token: string) => cleanAnalyticsEvent({ event: "$pageview", properties: { token, access_token: "private-session", $process_person_profile: false } });
  assert.equal(clean("phc_publicProject123")?.properties.token, "phc_publicProject123");
  assert.equal(clean("private-session")?.properties.token, undefined);
  assert.equal(clean("phc_publicProject123")?.properties.access_token, undefined);
  assert.equal(clean("phc_publicProject123")?.properties.$process_person_profile, false);
});

test("the homepage and workflow pages count as site visits even where recording is disabled", () => {
  for (const path of ["/", "/platform", "/method", "/teams/sourcing", "/security", "/pilot", "/dpa"]) {
    assert.equal(analyticsSurface(path), "site");
  }
  assert.equal(publicReplayAllowed("/", "", ""), false);
  assert.equal(publicReplayAllowed("/teams/sourcing", "", ""), false);
  assert.equal(analyticsSurface("/app/part/private"), "app");
  assert.equal(analyticsSurface("/signup"), "app");
});

test("SDK campaign and profile defaults cannot override this tab's filtered attribution", () => {
  const event = {
    event: "$identify",
    $set: { email: "previous@example.test" },
    $set_once: { $initial_utm_source: "previous" },
    properties: {
      distinct_id: "scalecad-user-22",
      utm_source: "previous",
      utm_medium: "https://example.test/?token=fixture",
      utm_term: "previous",
      $initial_utm_campaign: "previous",
    },
  };
  const actual = cleanAnalyticsEvent(event, {
    utm_source: "second", utm_campaign: "ديسمبر", utm_medium: "name@example.test", utm_term: "previous",
  });
  assert.deepEqual(actual, {
    event: "$identify",
    properties: { distinct_id: "scalecad-user-22", utm_source: "second", utm_campaign: "ديسمبر" },
  });
  assert.deepEqual(cleanAnalyticsEvent(event)?.properties, { distinct_id: "scalecad-user-22" });
  const replay = cleanAnalyticsEvent({ ...event, event: "$snapshot" });
  assert.deepEqual(replay?.properties, { distinct_id: "scalecad-user-22" });
  assert.equal(event.properties.utm_source, "previous");
});

test("the isolated browser proof cannot enable test events for a live project or a live host", async () => {
  const { isolatedMeasurement } = await import("./analytics-privacy.ts");
  const key = "phc_CIOnly" + "a".repeat(36);
  assert.equal(isolatedMeasurement("127.0.0.1", key), true);
  for (const host of ["scalecad.ai", "localhost", "127.0.0.1.example", "", "www.scalecad.ai"])
    assert.equal(isolatedMeasurement(host, key), false);
  for (const invalid of ["", "phc_CIOnly", "phc_" + "a".repeat(36), key + "x"])
    assert.equal(isolatedMeasurement("127.0.0.1", invalid), false);
});
