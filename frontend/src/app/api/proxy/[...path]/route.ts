/**
 * Same-origin authed proxy for the whole platform.
 *
 * The browser calls `/api/proxy/<path>` (same-origin → the first-party
 * `dash_session` cookie is sent automatically). This handler forwards the call
 * to the backend `/api/v1/<path>` with `Cookie: dash_session=<token>`, so every
 * data call (validate, cost, analyses, batch, corpus, reconstruct meshes, PDFs,
 * CSVs) is authenticated by the session — no API key in the browser, and it
 * works cross-origin in production where a direct browser→backend cookie would
 * not be sent. Status + body + rate-limit headers are relayed verbatim so the
 * client's structured-error handling (e.g. 400 GEOMETRY_INVALID, 429) is
 * preserved.
 *
 * Request and response bodies are streamed. This is required for multi-GB batch
 * uploads: buffering here would bypass the backend's bounded streaming design
 * and exhaust the frontend process before the backend could reject the upload.
 */
import { type NextRequest } from "next/server";
import { uploadPlanOrigin } from "@/lib/direct-upload-csp";
import { backendUrl } from "@/lib/api-base";
import { getSessionToken } from "@/lib/session";
import { prepareProxyRequestBody } from "@/lib/proxy-request-body";
import { ACCOUNT_HEADER, WORKSPACE_HEADER } from "@/lib/workspace-binding";
import { e2eFaultHeaders } from "@/lib/e2e-fault-headers";

export const dynamic = "force-dynamic";

const RELAY_HEADERS = [
  "content-type",
  "content-disposition",
  "content-length",
  "cache-control",
  "x-scalecad-workspace-changed",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "retry-after",
  "server-timing",
  // Preview-mesh provenance (honest decimation readout for the Verify stage).
  "x-mesh-original-faces",
  "x-mesh-preview-faces",
  "x-mesh-decimated",
  "x-mesh-source",
  "x-mesh-face-space",
  "x-mesh-face-hash",
  // Assembly provenance lets the browser prove that a successful rendered
  // response contains the complete binary payload even after WebGL consumes it.
  "x-assembly-kind",
  "x-assembly-parts",
  "x-assembly-glb-bytes",
  // Immutable Design Studio STEP evidence used by the Verify handoff.
  "x-geometry-sha256",
];

async function handle(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> }
): Promise<Response> {
  const { path } = await ctx.params;
  if (
    path.length === 0 ||
    path.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        segment.includes("\0") ||
        segment.includes("/") ||
        segment.includes("\\") ||
        segment.includes("%") ||
        segment.includes("?") ||
        segment.includes("#"),
    )
  ) {
    return Response.json({ detail: "Not found" }, { status: 404 });
  }
  const token = await getSessionToken();
  // Do not start piping an upload when the first-party session is absent. If
  // the API rejects a streamed request before consuming it, Node/Undici can
  // surface a transport-level `expected non-null body source` failure instead
  // of the API's useful 401. Failing here is also cheaper: an anonymous caller
  // cannot make the frontend read or forward any CAD bytes.
  if (!token) {
    return Response.json(
      {
        detail: {
          code: "dashboard_auth_required",
          message: "Dashboard session required.",
        },
      },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }
  const endpoint = path.join("/");
  const target = backendUrl(`/api/v1/${endpoint}${req.nextUrl.search}`);

  const method = req.method;
  const hasBody = method !== "GET" && method !== "HEAD";

  // A tab left open across the upgrade has the *current* cookie but no
  // expected workspace. Reject the dashboard's check requests before reading
  // the file or forwarding its name. The classic batch client uses browser-.
  const dashboardCheck = method === "POST" && (
    (path[0] === "validate" && (path[1] === "fit" || path[1] === "repair" || req.headers.has("x-part-check-id"))) ||
    (path[0] === "uploads" && path.length === 2 && (
      path[1] === "from-link" ||
      (path[1] === "multipart" && req.headers.get("idempotency-key")?.startsWith("part-"))
    )) ||
    path[0] === "catalog-runs" ||
    endpoint === "identity/library/onboard" ||
    endpoint === "manifest/import" ||
    // Earlier package forms attached CAD by default. Require the updated UI.
    (path[0] === "rfq-packages" && path.length === 1)
  );
  if (dashboardCheck && (!req.headers.get(ACCOUNT_HEADER)?.trim() || !req.headers.get(WORKSPACE_HEADER)?.trim())) {
    return Response.json({
      detail: {
        code: "workspace_changed",
        message: "Reload this page and check your account and workspace before continuing.",
      },
    }, { status: 409, headers: { "x-scalecad-workspace-changed": "1", "cache-control": "no-store" } });
  }

  const headers: Record<string, string> = {
    Cookie: `dash_session=${token}`,
  };
  // These are preconditions from the open tab. The API derives both
  // identities from the verified session and membership, never these values.
  for (const name of [ACCOUNT_HEADER, WORKSPACE_HEADER]) {
    const value = req.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  if (method === "POST" && path[0] === "validate") {
    const checkId = req.headers.get("x-part-check-id");
    if (checkId) headers["x-part-check-id"] = checkId;
  }
  const contentType = req.headers.get("content-type");
  if (contentType) headers["content-type"] = contentType;
  // Browser multipart initiation and reconstruction submission are idempotent
  // across response loss/reload. Relay the user-supplied identifier only to
  // those exact endpoints; it never becomes a general-purpose forwarded header.
  const acceptsIdempotencyKey =
    method === "POST" &&
    ((path.length === 2 && path[0] === "uploads" && path[1] === "multipart") ||
      (path.length === 1 && path[0] === "reconstruct"));
  if (acceptsIdempotencyKey) {
    const idempotencyKey = req.headers.get("idempotency-key");
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  }
  // Secret-gated, record-scoped release-evidence faults for local runs. The
  // backend ignores both headers unless its non-public E2E token matches; in a
  // release neither side honours them, so they are never forwarded there.
  Object.assign(headers, e2eFaultHeaders(req.headers));

  const prepared = await prepareProxyRequestBody(method, contentType, req.body);
  if (prepared.tooLarge) {
    return Response.json(
      {
        detail: {
          code: "proxy_json_too_large",
          message: "This JSON request is too large.",
        },
      },
      { status: 413 },
    );
  }

  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers,
    body: hasBody ? prepared.body : undefined,
    cache: "no-store",
    redirect: "error",
    signal: req.signal,
  };
  if (prepared.streaming) init.duplex = "half";
  const res = await fetch(target, init);

  const relayed = new Headers();
  const origin = uploadPlanOrigin(method, path, res.status, process.env.DIRECT_UPLOAD_ORIGIN, process.env.RELEASE);
  if (origin) relayed.set("X-ScaleCAD-Upload-Origin", origin);
  for (const h of RELAY_HEADERS) {
    // Fetch decodes compression, so its original byte count no longer frames
    // the response body. Preserve lengths for unencoded downloads only.
    if (h === "content-length" && res.headers.has("content-encoding")) continue;
    const v = res.headers.get(h);
    if (v) relayed.set(h, v);
  }
  // The standalone recovery form bypasses page middleware. If its policy
  // changes, keep the form usable without allowing scripts or inline styles.
  if (
    (method === "GET" || method === "POST") &&
    path.join("/") === "tenant-controls/recovery" &&
    /^text\/html(?:;|$)/i.test(res.headers.get("content-type") ?? "")
  ) {
    const policy = res.headers.get("content-security-policy") ?? "";
    const expected = /^default-src 'none'; style-src 'nonce-[\w-]{32}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'$/;
    relayed.set("content-security-policy", expected.test(policy)
      ? policy
      : "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  }
  // API-key create/rotate returns a short-lived, path-scoped reveal cookie.
  // Relay only that named cookie on the key-management route; never forward
  // arbitrary backend cookies through the general-purpose data proxy.
  const revealCookie = res.headers.get("set-cookie");
  if (
    path[0] === "keys" &&
    method === "POST" &&
    revealCookie?.startsWith("cv_mint_once=")
  ) {
    relayed.append("set-cookie", revealCookie);
  }
  // Fetch forbids response bodies on 204/205/304 and HEAD. Passing the backend's
  // empty ReadableStream through anyway makes Chromium report ERR_ABORTED even
  // though the mutation succeeded (observed on Design Studio archive).
  const noBody = method === "HEAD" || [204, 205, 304].includes(res.status);
  // Relay the DECODED body uncompressed and never set Content-Encoding here.
  // Since Next.js 16.4.6, `next start` gzips route-handler responses itself
  // (type-gated, streamed chunk-wise). A handler that pre-compresses gets its
  // Content-Encoding dropped and the body gzipped AGAIN — the browser decoded
  // one layer and every res.json() in the app failed on the remaining gzip
  // bytes (observed as the Verify upload dying between probeAssembly and
  // /validate). Compression for compressible types (buyer-15's big part
  // records on phones) is now the framework's layer, not this proxy's.
  const body = noBody ? null : res.body;
  return new Response(body, {
    status: res.status,
    headers: relayed,
  });
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
