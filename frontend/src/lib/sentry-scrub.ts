import type { Event as SentryEvent } from "@sentry/nextjs";
import { routeLabel } from "./analytics-privacy.ts";
import { trackingFreePath } from "./privacy-choices.ts";

function publicRoute(raw: string) {
  try {
    const route = new URL(raw.replace(/^[A-Z]+\s+/, ""), "https://example.invalid");
    const path = decodeURIComponent(route.pathname);
    if (trackingFreePath(path) || path === "/api" || path.startsWith("/api/")) return null;
    return routeLabel(path);
  } catch {
    return null;
  }
}

function scriptLocation(raw?: string) {
  if (raw) {
    try {
      const path = new URL(raw, "https://example.invalid").pathname;
      if (/^\/_next\/static\/chunks\/[a-f0-9]{8,64}\.js$/.test(path)) return path;
    } catch {
      // A native stack frame may have no usable URL.
    }
  }
  return "application";
}

const ERRORS = new Set([
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AggregateError",
  "AbortError",
  "NetworkError",
]);

// Allow only the metadata needed to group and time errors. SDK fields such as
// spans, stack variables and breadcrumbs can contain request bodies or CAD text.
export function scrubSentryEvent(event: SentryEvent): SentryEvent {
  const { event_id, timestamp, start_timestamp, level, platform, release, environment, type, request, transaction } =
    event;
  const safe: SentryEvent = { event_id, timestamp, start_timestamp, level, platform, release, environment, type };
  const page = event.tags?.page;
  if (typeof page === "string" && page && routeLabel(page) === page) safe.tags = { page };
  if (request)
    safe.request = { method: request.method, url: request.url ? (publicRoute(request.url) ?? undefined) : undefined };
  if (transaction) safe.transaction = publicRoute(transaction) ?? undefined;
  const trace = event.contexts?.trace;
  if (trace) {
    const { trace_id, span_id, parent_span_id, status } = trace;
    safe.contexts = { trace: { trace_id, span_id, parent_span_id, status } };
  }
  const values = event.exception?.values;
  if (values?.length) {
    safe.exception = {
      values: values.slice(-5).map((error) => ({
        type: error.type && ERRORS.has(error.type) ? error.type : "Error",
        value: "Application error",
        stacktrace: {
          frames: error.stacktrace?.frames?.slice(-40).map(({ filename, lineno, colno }) => ({
            filename: scriptLocation(filename),
            lineno,
            colno,
          })),
        },
      })),
    };
  } else if (event.message || event.logentry) safe.message = "Application error";
  return safe;
}

/** Check the original request too, even after navigating to another page. */
export function filterSentryEvent<K extends SentryEvent["type"]>(
  event: SentryEvent & { type: K },
): (SentryEvent & { type: K }) | null {
  const { request, transaction } = event;
  if ((request?.url && !publicRoute(request.url)) || (transaction && !publicRoute(transaction))) return null;
  // Server reports do not reliably carry a signed-in tenant's processor policy.
  if (
    request?.cookies ||
    Object.keys(request?.headers ?? {}).some((key) => /^(cookie|authorization|x-api-key)$/i.test(key))
  )
    return null;
  return { ...scrubSentryEvent(event), type: event.type };
}
