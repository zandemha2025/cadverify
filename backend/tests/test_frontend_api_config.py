from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_frontend_uses_runtime_server_origin_and_same_origin_browser_routes():
    api_client = read("frontend/src/lib/api.ts")
    batch_client = read("frontend/src/lib/api/batch.ts")
    api_base = read("frontend/src/lib/api-base.ts")
    signup_page = read("frontend/src/app/(auth)/signup/page.tsx")
    signup_email_form = read("frontend/src/components/site/signup-email-form.tsx")
    login_page = read("frontend/src/app/(auth)/login/page.tsx")
    login_form = read("frontend/src/app/(auth)/login/login-form.tsx")
    safe_return_path = read("frontend/src/lib/safe-return-path.ts")

    assert "cadvrfy-api.fly.dev" not in api_base
    assert "NEXT_PUBLIC_API_BASE" not in api_base
    assert "process.env.API_BASE" in api_base
    assert 'export const API_BASE = "/api/proxy"' in api_base
    assert "`/api/public-share${normalizedPath}`" in api_base
    assert '.replace(/\\\\[rn]/g, "")' in api_base
    assert "process.env.NEXT_PUBLIC_API_URL" not in api_client
    assert "process.env.NEXT_PUBLIC_API_URL" not in batch_client
    assert "http://localhost:8000/api/v1" not in api_client
    assert "http://localhost:8000/api/v1" not in batch_client
    for auth_page in (signup_page, signup_email_form, login_form):
        assert "Continue with Google" not in auth_page
        assert "cf-turnstile" not in auth_page
        assert "startMagic" not in auth_page
        assert "/auth/google/start" not in auth_page
    # The site and both account forms follow the same server-side password settings.
    for form in (login_page, signup_page, read("frontend/src/components/site/site-session.tsx")):
        assert "passwordAccess(process.env)" in form
    assert "if (magicEnabled && !publicPasswordSignup)" in signup_page
    assert "<SignupEmailForm />" in signup_page
    assert 'fetch("/api/auth/magic/start"' in signup_email_form
    assert "TurnstileWidget" in signup_email_form
    assert "turnstileToken: token" in signup_email_form
    assert 'const next = safeLocalPath(useSearchParams().get("next"), "")' in signup_email_form
    assert "loginHrefForReturnPath(next)" in signup_email_form
    assert "...(next ? { next } : {})" in signup_email_form
    assert "Continue with enterprise SSO" in login_form
    assert "process.env.SSO_LOGIN_PATH" in login_page
    assert 'process.env.MAGIC_LINK_UI_ENABLED === "1"' in login_page
    assert "TURNSTILE_SITE_KEY" in login_page
    assert 'fetch("/api/auth/magic/start"' in login_form
    assert "TurnstileWidget" in login_form
    assert 'authLanding(params.get("next"))' in login_form
    assert "safeLocalPath(next, AUTH_HOME)" in read("frontend/src/lib/auth-landing.ts")
    assert "parsed.origin !== base.origin" in safe_return_path
    # Both the raw value and the URL parser's result must be a plain local path,
    # so a dot-segment like "/.//evil.example" can't become "//evil.example".
    assert '!path.startsWith("//")' in safe_return_path
    assert "!plainLocal(raw)" in safe_return_path
    assert "!plainLocal(out)" in safe_return_path
    assert "next.startsWith" not in login_form


def test_next_api_proxy_streams_large_uploads_and_blocks_redirects():
    proxy_route = read("frontend/src/app/api/proxy/[...path]/route.ts")
    body_helper = read("frontend/src/lib/proxy-request-body.ts")

    assert "req.arrayBuffer()" not in proxy_route
    assert "prepareProxyRequestBody(method, contentType, req.body)" in proxy_route
    assert "body: hasBody ? prepared.body : undefined" in proxy_route
    assert 'duplex?: "half"' in proxy_route
    assert 'if (prepared.streaming) init.duplex = "half"' in proxy_route
    assert 'redirect: "error"' in proxy_route
    assert "signal: req.signal" in proxy_route
    assert "MAX_BUFFERED_PROXY_JSON_BYTES = 1024 * 1024" in body_helper
    assert 'mime.endsWith("+json")' in body_helper
    assert "return { body: stream, streaming: true" in body_helper
    assert "reader.cancel" in body_helper
    assert 'code: "proxy_json_too_large"' in proxy_route
    for unsafe in ('segment.includes("/")', 'segment.includes("\\\\")', 'segment.includes("%")'):
        assert unsafe in proxy_route


def test_public_share_proxy_has_a_narrow_get_only_allowlist():
    public_route = read("frontend/src/app/api/public-share/[...path]/route.ts")
    # The allowlist itself lives in its own module (unit-tested in
    # public-share-paths.test.ts) since record and package links added CAD and
    # ZIP downloads; the route forwards nothing it refuses.
    paths = read("frontend/src/lib/public-share-paths.ts")

    assert "const BASE62_ID = /^[A-Za-z0-9]{12}$/" in paths
    assert 'if (path[0] !== "s") return false;' in paths
    assert 'path[3] === "download.zip"' in paths
    assert '/^[1-9]\\d{0,2}$/.test(path[4])' in paths
    assert 'import { BASE62, publicSharePath } from "@/lib/public-share-paths"' in public_route
    assert 'if (!publicSharePath(path)) {\n    return Response.json({ detail: "Not found" }, { status: 404 });' in public_route
    assert "export async function GET" in public_route
    # The ONE write the share surface accepts: a vendor's quote-back on a
    # part's link — method-scoped to that exact path shape, same IP signing,
    # everything else still read-only (tests/test_quote_back.py + the API's
    # own route-auth guard entry).
    assert "export async function POST" in public_route
    assert 'path[3] === "quote"' in public_route
    post_body = public_route.split("export async function POST")[1].split("export async function GET")[0]
    assert "publicSharePath" not in post_body  # the POST path is hand-scoped to the quote shape
    assert 'redirect: "error"' in public_route
    assert 'cache: "no-store"' in public_route
    assert 'headers.set("cache-control", "private, no-store")' in public_route
    # Only a plain attachment name passes through; no visitor cookie goes upstream.
    assert '/^attachment; filename="[A-Za-z0-9_.-]+"$/.test(disposition)' in public_route
    assert "Cookie" not in public_route and "cookie" not in public_route


def test_public_share_proxy_reaches_exactly_the_apis_public_share_routes():
    """Each shape the proxy forwards under /s is a public share route the API
    allowlists (and checks the link on), and none beyond them."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("gate", ROOT / "scripts/ci/check_route_auth.py")
    gate = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gate)
    public = {
        (module, path)
        for module in ("share.py", "cost_decisions.py", "rfq_packages.py")
        for method, path in gate.PUBLIC_ALLOWLIST[module]
        if method == "get"
    }
    assert public == {
        ("share.py", "/{short_id}"),
        ("cost_decisions.py", "/cost/{short_id}"),
        ("cost_decisions.py", "/cost/{short_id}/cad"),
        ("rfq_packages.py", "/pkg/{short_id}"),
        ("rfq_packages.py", "/pkg/{short_id}/download.zip"),
        ("rfq_packages.py", "/pkg/{short_id}/cad/{line}"),
    }
    doc = read("frontend/src/lib/public-share-paths.ts")
    for shown in ("(/s/{id})", "(/s/cost/{id})", "(/s/cost/{id}/cad)", "(/s/pkg/{id})",
                  "/s/pkg/{id}/download.zip", "/s/pkg/{id}/cad/{line}"):
        assert shown in doc


def test_deploy_configs_use_runtime_backend_origins():
    checked_files = [
        "docker-compose.yml",
        "cadverify-enterprise/docker-compose.yml",
        "charts/cadverify/templates/deployment-frontend.yaml",
        "infra/aws/ecs.tf",
        ".github/workflows/ci.yml",
        ".github/workflows/aws-commercial-promote.yml",
    ]

    combined = "\n".join(read(path) for path in checked_files)
    assert "NEXT_PUBLIC_API_URL" not in combined
    assert "NEXT_PUBLIC_API_BASE" not in combined
    assert "API_BASE" in combined
    aws_ecs = read("infra/aws/ecs.tf")
    assert "API_BASE                            = local.canonical_public_origin" in aws_ecs
    assert "API_ORIGIN                          = local.canonical_public_origin" in aws_ecs
    assert 'AUTH_PROXY_CLIENT_IP_SOURCE         = "cloudfront"' in aws_ecs
    assert "registry.fly.io" not in read(".github/workflows/ci.yml")
    assert not (ROOT / ".github/workflows/saas-promote.yml").exists()


def test_frontend_fails_closed_on_invalid_commercial_runtime_origin():
    instrumentation = read("frontend/instrumentation.ts")
    aws_ecs = read("infra/aws/ecs.tf")
    promotion = read("scripts/ops/aws-commercial-promote.sh")

    assert "assertProductionRuntimeConfig()" in instrumentation
    assert "PRODUCTION_PUBLIC_API_TLS_REQUIRED" in instrumentation
    assert 'parsed.protocol !== "https:"' in instrumentation
    assert 'parsed.origin !== raw' in instrumentation
    assert 'PRODUCTION_PUBLIC_API_TLS_REQUIRED  = "1"' in aws_ecs
    assert "API_BASE                            = local.canonical_public_origin" in aws_ecs
    assert '[[ "$AWS_PUBLIC_API_ORIGIN" == "$AWS_DASHBOARD_ORIGIN" ]]' in promotion


def test_first_party_auth_proxy_and_magic_exchange_are_production_gated():
    login_route = read("frontend/src/app/api/auth/login/route.ts")
    signup_route = read("frontend/src/app/api/auth/signup/route.ts")
    magic_start = read("frontend/src/app/api/auth/magic/start/route.ts")
    magic_exchange = read("frontend/src/app/api/auth/magic/exchange/route.ts")
    proxy_health = read("frontend/src/app/api/auth/proxy-health/route.ts")
    auth_proxy = read("frontend/src/lib/auth-proxy.ts")
    auth_proxy_ip = read("frontend/src/lib/auth-proxy-ip.ts")
    instrumentation = read("frontend/instrumentation.ts")
    aws_ecs = read("infra/aws/ecs.tf")
    aws_edge = read("infra/aws/edge.tf")
    magic_backend = read("backend/src/auth/magic_link.py")
    password_backend = read("backend/src/auth/password.py")
    deep_health = read("scripts/ops/aws-deep-health.mjs")

    for route in (login_route, signup_route, magic_start, magic_exchange, proxy_health):
        assert "signedAuthProxyHeaders" in route
    assert "requestClientIp" in auth_proxy
    assert 'req.headers.get("cloudfront-viewer-address")' in auth_proxy_ip
    assert 'case "cloudfront"' in auth_proxy_ip
    assert "x-forwarded-for" not in auth_proxy_ip.lower()
    assert 'AUTH_PROXY_CLIENT_IP_SOURCE         = "cloudfront"' in aws_ecs
    assert 'items = ["CloudFront-Viewer-Address"]' in aws_edge
    assert 'header_behavior = "allViewerAndWhitelistCloudFront"' in aws_edge
    assert 'new Set(["fly", "nginx", "cloudfront", "render"])' in instrumentation
    assert 'digest("base64url")' in auth_proxy
    assert "AUTH_PROXY_SECRET" in auth_proxy
    assert 'decoded.toString("base64") !== raw' in auth_proxy
    assert 'decoded.toString("base64") !== raw' in read("frontend/instrumentation.ts")
    assert "await setSession(data.session)" in magic_exchange
    assert "mint_once" not in magic_exchange
    assert "/settings/developer" not in magic_exchange
    assert "session: data.session" not in magic_exchange
    assert "/magic/verify#token=" in magic_backend
    assert "/magic/verify?token=" not in magic_backend
    assert "require_auth_proxy_if_enabled(request)" in magic_backend
    assert "require_auth_proxy_if_enabled(request)" in password_backend
    assert 'jsonProbe(`${dashboardOrigin}/api/auth/proxy-health`)' in deep_health
    assert '["auth_proxy", proxy.status === 200 && proxy.body?.ok === true' in deep_health


def test_oauth_state_cookie_is_short_lived_and_secure_in_production():
    main = read("backend/main.py")

    assert 'session_cookie="cv_oauth_state"' in main
    assert "max_age=15 * 60" in main
    assert 'same_site="lax"' in main
    assert "https_only=_is_production()" in main


def test_frontend_observability_scrubs_auth_and_disables_replay():
    client = read("frontend/instrumentation-client.ts")
    server = read("frontend/sentry.server.config.ts")
    scrubber = read("frontend/src/lib/sentry-scrub.ts")

    assert "replaysOnErrorSampleRate: 0" in client
    assert "sendDefaultPii: false" in client
    assert "sendDefaultPii: false" in server
    # Browser callbacks also evaluate policy at delivery time, after any navigation.
    for callback in ("beforeSend", "beforeSendTransaction"):
        assert f"{callback}: (event) => permitted() ? filterSentryEvent(event) : null" in client
        assert f"{callback}: filterSentryEvent" in server
    assert "inEnabledDocument() && !trackingFreePath(location.pathname)" in client
    assert "scrubSentryEvent(event)" in scrubber
    assert "beforeBreadcrumb: () => null" in client
    assert "beforeBreadcrumb: () => null" in server
    # Functional checks for password redaction and SDK payloads run in the frontend suite.
    assert 'value: "Application error"' in scrubber


def test_regulated_frontend_hides_password_setup_form():
    page = read("frontend/src/app/(app)/settings/security/page.tsx")
    password_form = read(
        "frontend/src/app/(app)/settings/security/security-settings-client.tsx"
    )

    assert "process.env.AUTH_MODE" in page
    assert 'authMode === "password" || authMode === "hybrid"' in page
    assert "Password setup is disabled in this environment." in page
    assert 'fetch("/api/auth/password/initialize"' not in page
    assert 'fetch("/api/auth/password/initialize"' in password_form


def test_regulated_ingress_preserves_next_share_pages_and_release_requires_ci():
    ingress = read("charts/cadverify/templates/ingress.yaml")
    release = read(".github/workflows/regulated-release.yml")

    assert "- path: /s\n" not in ingress
    assert "actions: read" in release
    assert "gh run list" in release
    assert '--commit "$GITHUB_SHA"' in release
    assert "--status success" in release


def test_regulated_promotion_proves_distinct_staging_and_production_boundaries():
    deploy = read(".github/workflows/regulated-deploy.yml")
    promote = read(".github/workflows/regulated-promote.yml")

    assert "AWS_GOVCLOUD_ACCOUNT_ID" in deploy
    assert "CADVERIFY_BOUNDARY_ENVIRONMENT" in deploy
    assert "aws sts get-caller-identity" in deploy
    assert "aws eks describe-cluster" in deploy
    assert "boundary_fingerprint" in deploy
    assert "FORBIDDEN_BOUNDARY_FINGERPRINT" in deploy
    assert "needs.deploy-staging.outputs.boundary_fingerprint" in promote


def test_auth_route_responses_are_not_cacheable():
    for path in (
        "frontend/src/app/api/auth/login/route.ts",
        "frontend/src/app/api/auth/signup/route.ts",
        "frontend/src/app/api/auth/magic/start/route.ts",
        "frontend/src/app/api/auth/magic/exchange/route.ts",
        "frontend/src/app/api/auth/password/initialize/route.ts",
        "frontend/src/app/api/auth/logout/route.ts",
    ):
        assert '"cache-control": "no-store"' in read(path)


def test_frontend_uses_nonce_csp_for_sensitive_pages():
    proxy = read("frontend/src/proxy.ts")
    layout = read("frontend/src/app/layout.tsx")
    login = read("frontend/src/app/(auth)/login/page.tsx")
    turnstile = read("frontend/src/components/auth/turnstile-widget.tsx")

    assert "Content-Security-Policy" in proxy
    assert "'strict-dynamic'" in proxy
    assert "'nonce-${nonce}'" in proxy
    assert "frame-ancestors 'none'" in proxy
    assert "https://challenges.cloudflare.com" in proxy
    assert "Strict-Transport-Security" in proxy
    assert "X-Content-Type-Options" in proxy
    assert "Permissions-Policy" in proxy
    assert "await connection()" in layout
    assert "nonce={nonce}" in layout
    assert 'headers()).get("x-nonce")' in login
    assert "nonce={nonce}" in login
    assert "mountTurnstile(container.current, { siteKey, nonce, theme }" in turnstile
    loader = read("frontend/src/components/auth/turnstile.ts")
    assert "load(nonce)" in loader
    assert "script.nonce = nonce" in loader
    assert loader.index("script.nonce = nonce") < loader.index("document.head.append(script)")


def test_public_docs_use_live_urls_and_route_shims_exist():
    docs = read("frontend/src/app/docs/page.tsx")
    reference = read("frontend/src/app/(site)/api-reference/page.tsx")
    scalar_route = read("frontend/src/app/scalar/route.ts")

    assert 'redirect("/api-reference")' in docs
    assert "publicApiOrigin()" in reference
    assert "POST /api/v1/validate" in reference
    for hardcoded in ("cadvrfy-api.fly.dev", "https://api.cadverify.com", "localhost"):
        assert hardcoded not in reference
    for retired in ("pricing", "developers", "sample"):
        assert not (ROOT / f"frontend/src/app/(site)/{retired}/page.tsx").exists()
        assert f'"/{retired}"' not in read("frontend/src/app/sitemap.ts")

    assert '"/api-reference/fusion"' in reference
    assert "no public installer" in read("frontend/src/app/(site)/api-reference/fusion/page.tsx")
    # /scalar sends people to the API's own interactive docs at the deployment's
    # public API address, only when the API says it serves them (off by default
    # in a release); otherwise to the in-app API reference, never a dead link.
    api_docs = read("frontend/src/lib/api-docs.ts")
    assert 'backendUrl("/docs")' in api_docs and "res.status === 200" in api_docs
    assert "const origin = publicApiOrigin();" in scalar_route
    assert "if (origin && (await apiDocsServed())) redirect(`${origin}/docs`);" in scalar_route
    assert 'redirect("/api-reference");' in scalar_route
    assert (ROOT / "frontend/src/app/(site)/api-reference/page.tsx").exists()
    for hardcoded in ("cadvrfy-api.fly.dev", "https://api.cadverify.com", "localhost"):
        assert hardcoded not in scalar_route

    # Legacy URLs now resolve via next.config redirects (the physical shim pages
    # were removed when auth moved to the (auth)/(app) route groups and API keys
    # were demoted to Settings -> Developer). Assert the redirect shims exist.
    next_config = read("frontend/next.config.ts")
    assert '"/auth/signup"' in next_config and '"/signup"' in next_config
    assert '"/dashboard/keys"' in next_config
    assert '"/dashboard/analyses/:id"' in next_config
    assert '"/analyses/:id"' in next_config
    assert '"/settings/developer"' in next_config
