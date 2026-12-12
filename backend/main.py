"""ScaleCad — Manufacturing Validation API."""

from __future__ import annotations

import asyncio
import base64
import logging
import os
import re
import threading
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

from fastapi import FastAPI
from fastapi.exceptions import HTTPException, RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.middleware.gzip import GZipMiddleware
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from starlette.middleware.sessions import SessionMiddleware

import structlog

from sqlalchemy.exc import TimeoutError as DBPoolTimeout

from src.api.errors import (
    db_pool_busy_handler,
    structured_http_error_handler,
    structured_validation_error_handler,
)
from src.api.health import router as health_router
from src.api.deployment_facts import router as deployment_facts_router
from src.api.history import router as history_router
from src.api.middleware import RequestIDMiddleware
from src.api.metrics import MetricsMiddleware, router as metrics_router
from src.api.security_headers import SecurityHeadersMiddleware
from src.api.pdf import router as pdf_router
from src.api.batch_router import router as batch_router
from src.api.uploads import router as uploads_router
from src.api.link_import import router as link_import_router
from src.api.checks import router as checks_router
from src.api.jobs_router import router as jobs_router
from src.api.reconstruct_router import router as reconstruct_router
from src.api.admin_routes import router as admin_router
from src.api.routes import router
from src.api.cost_decisions import public_cost_share_router, router as cost_decisions_router
from src.api.rfq_packages import public_package_router, router as rfq_packages_router
from src.api.supplier_evidence import router as supplier_evidence_router
from src.api.catalog import router as catalog_router
from src.api.rate_library import router as rate_library_router
from src.api.shop_library import router as shop_library_router
from src.api.material_library import router as material_library_router
from src.api.governance import router as governance_router
from src.api.notifications import router as notifications_router
from src.api.integrations import router as integrations_router
from src.api.scim import mount_scim
from src.api.part_context import router as part_context_router
from src.api.usages import router as usages_router
from src.api.planning import router as planning_router
from src.api.imports import router as imports_router
from src.api.fusion import router as fusion_router
from src.api.quality import router as quality_router
from src.api.engineering import router as engineering_router
from src.api.tenant_controls import router as tenant_controls_router
from src.services.tenant_ingress import TenantIngress
from src.services.tenant_processors import destination_allowed
from src.api.part_preview import router as part_preview_router
from src.api.part_fixes import router as part_fixes_router
from src.api.part_revisions import router as part_revisions_router
from src.api.part_recheck import router as part_recheck_router
from src.api.part_orientation import router as part_orientation_router
from src.api.data_control import parts_router as data_control_parts_router
from src.api.data_control import router as data_control_router
from src.api.identity import router as identity_router
from src.api.groundtruth import router as groundtruth_router
from src.api.actuals import router as actuals_router
from src.api.manifest import router as manifest_router
from src.api.bom import router as bom_router
from src.api.machine_inventory import router as machine_inventory_router
from src.api.org_routes import router as org_router
from src.api.designs import router as designs_router
from src.api.billing import router as billing_router, webhook_router as billing_webhook_router
from src.api.share import public_share_router, share_router
from src.auth.keys_api import router as keys_router
from src.auth.magic_link import router as magic_router
from src.auth.oauth import router as oauth_router
from src.auth.oidc import oidc_provider_enabled, router as oidc_router
from src.auth.password import router as password_router
from src.auth.password_reset import router as password_reset_router
from src.auth.phone_verify import router as phone_router
from src.auth.saml import router as saml_router
from src.auth.rate_limit import limiter, rate_limit_handler
from src.auth.scrubbing import scrub_processor, sentry_before_send
from src.obs.safe_logger import SafePrintLoggerFactory


def _parse_origins(raw: str) -> list[str]:
    return [o.strip() for o in raw.split(",") if o.strip()]


# Default CORS regex: the one deployment-owned dashboard origin only.
# Override via CORS_ORIGIN_REGEX for an explicit, reviewed set of origins.
# When the local labeling tool is enabled (LABELING_ENABLED=1) the regex also
# allows localhost/127.0.0.1 origins so the /label viewer can stream STLs from
# the local backend (CAD stays on localhost). An explicit CORS_ORIGIN_REGEX env
# always wins.
def _labeling_enabled() -> bool:
    """LABELING_ENABLED=1, honoured only outside a released build.

    The labeling tool's corpus routes have no authentication (they are meant
    for one operator on localhost), so a released process never mounts them or
    widens CORS for them, whatever the environment says.
    """
    if os.getenv("LABELING_ENABLED") != "1":
        return False
    from src.config.production import is_production

    return not is_production()


LABELING_ENABLED = _labeling_enabled()


def _default_cors_regex() -> str:
    patterns: list[str] = []
    dashboard_origin = os.getenv("DASHBOARD_ORIGIN", "").strip().rstrip("/")
    try:
        parsed = urlsplit(dashboard_origin)
    except ValueError:
        parsed = None
    if (
        parsed is not None
        and parsed.scheme in {"http", "https"}
        and parsed.netloc
        and not parsed.path
        and not parsed.query
        and not parsed.fragment
    ):
        patterns.append(re.escape(dashboard_origin))
    if LABELING_ENABLED:
        patterns.append(r"https?://(?:localhost|127\.0\.0\.1)(?::\d+)?")
    return rf"^(?:{'|'.join(patterns)})$" if patterns else r"(?!)"


_DEFAULT_CORS_REGEX = _default_cors_regex()
CORS_ORIGIN_REGEX = os.getenv("CORS_ORIGIN_REGEX", _DEFAULT_CORS_REGEX)
LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()


def _is_production() -> bool:
    """True when RELEASE names a real deployment (not a dev/test/local build)."""
    return os.getenv("RELEASE", "dev").strip().lower() not in {
        "",
        "dev",
        "development",
        "local",
        "test",
        "ci",
    }


def _magic_link_configured() -> bool:
    """True when the magic-link trio (Resend send + HMAC signing + redirect
    target) is present, independent of AUTH_MODE. This is what lets a
    password-only launch (AUTH_MODE=password, no Google) still offer
    magic-link: the router mounts on config, not on provider mode."""
    return bool(
        os.getenv("RESEND_API_KEY", "").strip()
        and os.getenv("MAGIC_LINK_SECRET", "").strip()
        and os.getenv("DASHBOARD_ORIGIN", "").strip()
    )


def _magic_link_enabled() -> bool:
    """Single source of truth for whether /auth/magic/* should mount.

    True when:
      - MAGIC_LINK_ENABLED explicitly overrides it (either direction), or
      - AUTH_MODE already implies it (google/hybrid — unchanged legacy
        behavior), or
      - the magic-link config trio is present (see _magic_link_configured),
        so AUTH_MODE=password + Resend/HMAC/DASHBOARD_ORIGIN creds gets
        magic-link WITHOUT needing Google credentials at all.
    """
    override = os.getenv("MAGIC_LINK_ENABLED")
    if override is not None:
        return override.strip().lower() in ("1", "true", "yes", "on")
    auth_mode = os.getenv("AUTH_MODE", "google")
    return auth_mode in ("google", "hybrid") or _magic_link_configured()


def _magic_link_requires_valid_secrets() -> bool:
    """Whether boot must fail closed unless magic-link secrets are complete.

    Every enabled production provider must be complete at startup. A Google or
    hybrid deployment that does not want email links must explicitly set
    ``MAGIC_LINK_ENABLED=0``; leaving an enabled router half-configured would
    turn the first customer request into a 500.
    """
    return _is_production() and _magic_link_enabled()


def _assert_production_secrets() -> None:
    """Fail closed in production if auth secrets are still at dev defaults (S5).

    Mirrors the DASHBOARD_SESSION_SECRET fail-closed pattern (refuse to run
    without a real secret), but as a startup guard so a misconfigured deploy
    crashes loudly instead of silently signing sessions with a well-known key.
    Secret enforcement cannot be disabled in a released process. Local/test
    builds remain unaffected.
    """
    if not _is_production():
        return
    if os.getenv("SECRET_ENFORCEMENT_ENABLED", "1") == "0":
        raise RuntimeError(
            "SECRET_ENFORCEMENT_ENABLED cannot be disabled in a production build"
        )
    session_secret = os.getenv("SESSION_SECRET", "").strip()
    if not session_secret or session_secret == "dev-only":
        raise RuntimeError(
            "SESSION_SECRET is unset or 'dev-only' in a production build "
            f"(RELEASE={os.getenv('RELEASE')!r}); refusing to start."
        )
    dashboard_session_secret = os.getenv("DASHBOARD_SESSION_SECRET", "").strip()
    try:
        decoded_dashboard_session_secret = base64.b64decode(
            dashboard_session_secret, validate=True
        )
    except Exception as exc:
        raise RuntimeError(
            "DASHBOARD_SESSION_SECRET must be base64 and decode to >=32 bytes "
            f"in a production build (RELEASE={os.getenv('RELEASE')!r}); "
            "refusing to start."
        ) from exc
    if len(decoded_dashboard_session_secret) < 32:
        raise RuntimeError(
            "DASHBOARD_SESSION_SECRET must decode to >=32 bytes in a "
            f"production build (RELEASE={os.getenv('RELEASE')!r}); refusing to start."
        )
    auth_mode = os.getenv("AUTH_MODE", "google")
    allowed_auth_modes = {"password", "google", "saml", "oidc", "hybrid"}
    if auth_mode not in allowed_auth_modes:
        raise RuntimeError(
            f"AUTH_MODE={auth_mode!r} is not supported in production; "
            f"expected one of {sorted(allowed_auth_modes)}."
        )
    if auth_mode in ("google", "hybrid"):
        for var in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"):
            if os.getenv(var, "dummy").strip() in ("", "dummy"):
                raise RuntimeError(
                    f"{var} is unset or the 'dummy' default in a production "
                    f"build with AUTH_MODE={auth_mode}; refusing to start."
                )
    # Magic-link is decoupled from Google (a password+magic-link launch must
    # boot without any Google creds). Whenever magic-link is actually being
    # used (see _magic_link_requires_valid_secrets), the trio must be
    # present and MAGIC_LINK_SECRET valid, or a missing value that would
    # otherwise 500 the first /auth/magic/start call instead fails the
    # boot, same fail-closed pattern as DASHBOARD_SESSION_SECRET.
    if _magic_link_requires_valid_secrets():
        magic_link_secret = os.getenv("MAGIC_LINK_SECRET", "").strip()
        try:
            decoded_magic_link_secret = base64.b64decode(
                magic_link_secret, validate=True
            )
        except Exception as exc:
            raise RuntimeError(
                "MAGIC_LINK_SECRET must be base64 and decode to >=32 bytes "
                f"in a production build (RELEASE={os.getenv('RELEASE')!r}) "
                "with magic-link enabled; refusing to start."
            ) from exc
        if len(decoded_magic_link_secret) < 32:
            raise RuntimeError(
                "MAGIC_LINK_SECRET must decode to >=32 bytes in a production "
                f"build (RELEASE={os.getenv('RELEASE')!r}) with magic-link "
                "enabled; refusing to start."
            )
        for var in ("RESEND_API_KEY", "RESEND_FROM", "DASHBOARD_ORIGIN"):
            if not os.getenv(var, "").strip():
                raise RuntimeError(
                    f"{var} is unset in a production build "
                    f"(RELEASE={os.getenv('RELEASE')!r}) with magic-link "
                    "enabled; refusing to start."
                )


def _assert_production_operations() -> None:
    """Compatibility wrapper used by startup tests and the API entrypoint."""
    from src.config.production import assert_production_operations

    assert_production_operations()


def _assert_production_identity_config() -> None:
    """Validate provider-specific production configuration before serving."""
    from src.auth.oidc import assert_production_oidc_settings
    from src.auth.saml import assert_production_saml_settings
    from src.auth.sso_org import assert_sso_org_configured

    assert_production_saml_settings()
    assert_production_oidc_settings()
    # SSO group mappings and SAML account linking need the IdP's owning org.
    assert_sso_org_configured()


_assert_production_secrets()
_assert_production_operations()
_assert_production_identity_config()

logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("cadverify")

# structlog configured with scrub_processor as the penultimate step (before
# JSONRenderer) so cv_live_* + Authorization headers never reach stdout/Sentry.
structlog.configure(
    processors=[
        structlog.contextvars.merge_contextvars,
        structlog.processors.add_log_level,
        structlog.processors.TimeStamper(fmt="iso"),
        scrub_processor,
        structlog.processors.JSONRenderer(),
    ],
    wrapper_class=structlog.make_filtering_bound_logger(
        getattr(logging, LOG_LEVEL, logging.INFO)
    ),
    # A service can outlive the terminal that launched it.  Keep a revoked or
    # closed stdout sink from turning successful application work into a 500.
    logger_factory=SafePrintLoggerFactory(),
    cache_logger_on_first_use=True,
)

if destination_allowed("crash") and os.getenv("SENTRY_DSN"):
    import sentry_sdk

    sentry_sdk.init(
        dsn=os.environ["SENTRY_DSN"],
        before_send=sentry_before_send,
        send_default_pii=False,
        release=os.getenv("RELEASE", "dev"),
        environment=os.getenv("DEPLOYMENT_ENVIRONMENT", "development"),
    )


def _prewarm_enabled() -> bool:
    """Pre-warm the parse pool at startup so the FIRST costed request doesn't pay
    the ~0.7s/worker cold-start tax (spawn + trimesh/gmsh import + gmsh runtime
    init). Default ON for a real server; auto-OFF under pytest so test app boots
    don't spawn a process pool. ``PARSE_POOL_PREWARM`` env overrides either way."""
    import sys

    raw = os.getenv("PARSE_POOL_PREWARM")
    if raw is not None:
        return raw.strip().lower() in ("1", "true", "yes", "on")
    return "pytest" not in sys.modules


def _spawn_parse_pool_prewarm() -> threading.Thread:
    """Kick off parse-pool pre-warm on a daemon thread so it NEVER delays
    readiness or blocks the event loop, and so a warmup failure can't crash boot
    (``prewarm`` is itself best-effort). Fire-and-forget."""
    from src.parsers import parse_pool

    def _run() -> None:
        try:
            parse_pool.prewarm(block=True)
        except Exception:  # belt-and-suspenders: startup must never crash on warmup
            logger.warning("parse pool pre-warm thread errored", exc_info=True)

    thread = threading.Thread(target=_run, name="parse-pool-prewarm", daemon=True)
    thread.start()
    return thread


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("ScaleCad starting | cors_regex=%s", CORS_ORIGIN_REGEX)
    from src.parsers import parse_pool

    parse_pool.startup()
    prewarm_thread = None
    if _prewarm_enabled():
        logger.info("parse pool pre-warm: enabled (backgrounded, non-blocking)")
        prewarm_thread = _spawn_parse_pool_prewarm()
    try:
        yield
    finally:
        logger.info("ScaleCad stopping")

        # Audit rows commit with their protected mutations, so there is no
        # detached compliance queue to drain. Stop CAD workers, release pooled
        # DB connections, then flush tracing. Every cleanup is isolated so one
        # failing subsystem cannot prevent the remaining shutdown contract.
        try:
            parse_pool.shutdown(kill=True, final=True)
            if prewarm_thread is not None:
                await asyncio.to_thread(prewarm_thread.join, 1.0)
                if prewarm_thread.is_alive():
                    logger.warning("parse pool pre-warm did not stop within 1s")
        except Exception:
            logger.exception("failed to stop parse pool")
        try:
            from src.jobs.arq_backend import close_arq_pool

            await close_arq_pool()
        except Exception:
            logger.exception("failed to close ARQ enqueue pool")
        try:
            from src.auth.redis_util import close_registered_redis_clients

            await close_registered_redis_clients()
        except Exception:
            logger.exception("failed to close auth Redis pools")
        try:
            from src.db.engine import dispose_engine

            await dispose_engine()
        except Exception:
            logger.exception("failed to dispose database engine")
        try:
            from src.obs.tracing import shutdown_tracing

            await asyncio.to_thread(shutdown_tracing)
        except Exception:
            logger.exception("failed to flush tracing")


from src.config.api_docs import fastapi_docs_kwargs, log_docs_state, mount_scalar

app = FastAPI(
    title="ScaleCAD API",
    description="Manufacturing validation for STEP and STL files",
    version="0.2.0",
    lifespan=lifespan,
    # /docs, /redoc and /openapi.json: off in a release unless API_DOCS_ENABLED=1.
    **fastapi_docs_kwargs(),
)

# OpenTelemetry tracing — OPT-IN and OFF by default. setup_tracing() returns
# immediately (importing nothing, changing nothing) unless OTEL_TRACING_ENABLED
# is truthy or OTEL_EXPORTER_OTLP_ENDPOINT is set, so an unconfigured deploy is
# byte-identical and pays zero cost. When enabled it auto-instruments incoming
# requests and exports via OTLP (endpoint set) or a console exporter. The manual
# stage spans on the costed path live in src/api/routes.py; the tracer no-ops
# them when this did not activate. See src/obs/tracing.py.
from src.obs.tracing import setup_tracing

if destination_allowed("tracing") and setup_tracing(app):
    logger.info("OpenTelemetry tracing ENABLED")

# Check controlled uploads before a multipart parser receives any source bytes.
app.add_middleware(TenantIngress)
app.add_middleware(RequestIDMiddleware)

# Prometheus request instrumentation (enterprise observability). Times every
# request and records cadverify_http_requests_total / _request_duration_seconds
# labelled by the matched route TEMPLATE (bounded cardinality) + status. Additive
# and no-op when prometheus-client is absent; no behaviour change to any route.
app.add_middleware(MetricsMiddleware)

# Rate limiting (slowapi). Must be wired before routers are included so the
# middleware sees every request. See src/auth/rate_limit.py for the key_func.
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, rate_limit_handler)
app.add_exception_handler(HTTPException, structured_http_error_handler)
app.add_exception_handler(StarletteHTTPException, structured_http_error_handler)
app.add_exception_handler(RequestValidationError, structured_validation_error_handler)
# Every DB connection taken for the pool's whole wait: 503 server_busy with
# Retry-After, never a 500 (capacity report C7).
app.add_exception_handler(DBPoolTimeout, db_pool_busy_handler)
app.add_middleware(SlowAPIMiddleware)

# CORS: exact deployment-owned origin by default; no wildcard preview domains.
# Explicit allow_headers (no wildcard); allow_credentials=False (stateless API,
# dashboard session lives on a different subdomain).
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=CORS_ORIGIN_REGEX,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS", "PATCH"],
    allow_headers=["Authorization", "Content-Type", "X-Request-ID", "X-Part-Check-ID"],
    allow_credentials=False,
    max_age=600,
)
app.add_middleware(GZipMiddleware, minimum_size=1024)

# authlib OAuth state/nonce persistence requires Starlette SessionMiddleware.
# Scoped to /auth endpoints only via per-cookie SameSite=lax + backend origin.
app.add_middleware(
    SessionMiddleware,
    secret_key=os.environ.get("SESSION_SECRET", "dev-only"),
    session_cookie="cv_oauth_state",
    max_age=15 * 60,
    same_site="lax",
    https_only=_is_production(),
)

# Security response headers (S6) — added LAST so it is the outermost user
# middleware and stamps every response (incl. CORS preflights, rate-limit 429s,
# and error responses) on the way out. Off-switch: SECURITY_HEADERS_ENABLED=0.
app.add_middleware(SecurityHeadersMiddleware)

app.include_router(router, prefix="/api/v1")
app.include_router(batch_router)
# Before the uploads router, whose GET /{direct_upload_id} would take "from-link".
app.include_router(link_import_router)
app.include_router(uploads_router)
# Big files: a part uploaded straight to storage, checked on the worker.
app.include_router(checks_router)
app.include_router(reconstruct_router)
app.include_router(jobs_router, prefix="/api/v1")
app.include_router(history_router, prefix="/api/v1/analyses", tags=["history"])
app.include_router(share_router, prefix="/api/v1/analyses")
app.include_router(pdf_router, prefix="/api/v1/analyses")
app.include_router(public_share_router, prefix="/s")
# Cost-decision persistence surface (Phase 2 gap #3): list/detail/export/share/compare
app.include_router(cost_decisions_router, prefix="/api/v1/cost-decisions")
app.include_router(public_cost_share_router, prefix="/s")
app.include_router(public_package_router, prefix="/s")
# RFQ/supplier evidence packages: downloadable, local packages built from saved
# decisions; no live supplier send or supplier-network claim.
app.include_router(rfq_packages_router, prefix="/api/v1/rfq-packages")
app.include_router(supplier_evidence_router, prefix="/api/v1/supplier-evidence", tags=["supplier-evidence"])
# Catalog read surface (W1 step 4): the org-scoped parts×decisions grid.
app.include_router(catalog_router, prefix="/api/v1/catalog", tags=["catalog"])
# Governed rate-library (W4 slice 1): versioned, effective-dated rate-card asset.
app.include_router(
    rate_library_router, prefix="/api/v1/rate-library", tags=["rate-library"]
)
# Governed shop-library (W4 slice 2): versioned, effective-dated, per-slug
# shop-profile asset (DB successor to data/shop_profiles/*.json).
app.include_router(
    shop_library_router, prefix="/api/v1/shop-library", tags=["shop-library"]
)
# Governed materials-library (W4 slice 3): versioned, effective-dated materials
# catalog that overrides the base rate card's material_prices for the org.
app.include_router(
    material_library_router,
    prefix="/api/v1/material-library",
    tags=["material-library"],
)
# Governance (W4 governance zone): change-request -> review -> publish flow over
# the governed rate-card / shop-profile libraries (approval publishes the draft).
app.include_router(
    governance_router, prefix="/api/v1/governance", tags=["governance"]
)
# Durable workflow inbox (P5): first-class rows emitted beside domain mutations.
app.include_router(
    notifications_router, prefix="/api/v1/notifications", tags=["notifications"]
)
# Offline integration apparatus (P6): connector registry plus run ledger for
# SAP/PLM/ground-truth CSV dry-runs and imports.
app.include_router(
    integrations_router, prefix="/api/v1/integrations", tags=["integrations"]
)
# Declared part-context (W3.5 rung-1): user-declared program/assembly/volume so
# the portfolio roll-up can state an honest $/year.
app.include_router(
    part_context_router, prefix="/api/v1/part-context", tags=["part-context"]
)
app.include_router(usages_router, prefix="/api/v1/usages", tags=["usages"])
app.include_router(planning_router, prefix="/api/v1/planning", tags=["planning"])
app.include_router(imports_router, prefix="/api/v1/imports", tags=["imports"])
app.include_router(fusion_router, prefix="/api/v1")
app.include_router(quality_router, prefix="/api/v1/quality")
app.include_router(engineering_router, prefix="/api/v1")
app.include_router(tenant_controls_router, prefix="/api/v1/tenant-controls", tags=["tenant-controls"])
# Stored-source 3D view: the org's own kept CAD, tessellated for the browser in
# the analysis face space. Org-scoped, never the raw bytes, never a check.
app.include_router(part_preview_router, prefix="/api/v1/parts", tags=["parts"])
# Fixes ScaleCAD makes itself on a copy of the stored source (pilot, like
# mesh repair): per-finding can-fix flags, apply + re-check, fixed-file download.
app.include_router(part_fixes_router, prefix="/api/v1/parts", tags=["parts"])
app.include_router(part_revisions_router, prefix="/api/v1/parts", tags=["parts"])
# Re-check a saved part from its kept source: no upload, no check.
app.include_router(part_recheck_router, prefix="/api/v1/parts", tags=["parts"])
# Ways to lay a stored part down, compared by the check's own rules. Never a check.
app.include_router(part_orientation_router, prefix="/api/v1/parts", tags=["parts"])
# Data control: delete a part (with its stored file and results) or the whole
# organization, with a receipt; the caller's share links and their status.
app.include_router(data_control_parts_router, prefix="/api/v1/parts", tags=["parts"])
app.include_router(data_control_router, prefix="/api/v1", tags=["data-control"])
# Confirmed part identity (identity Slice 1): the human-in-the-loop seam that turns
# a retrieved SUGGESTION into a USER-asserted identity on the org's corpus row.
app.include_router(
    identity_router, prefix="/api/v1/identity", tags=["identity"]
)
app.include_router(
    groundtruth_router, prefix="/api/v1/ground-truth", tags=["ground-truth"]
)
# Your actuals (validation moment): mapped import, accuracy against your actuals,
# calibration apply/undo, and the pilot report.
app.include_router(actuals_router, prefix="/api/v1/actuals", tags=["actuals"])
# Parts-manifest bulk onboarding (Aramco GAP 3): declared inventory registry +
# honest geometry-coverage headline — a THIRD part identity (declared part_id),
# separate from geometry-derived catalog parts and cost records.
app.include_router(
    manifest_router, prefix="/api/v1/manifest", tags=["manifest"]
)
# BOM/assembly hierarchy (customer-context Slice 3): the persisted multi-level
# parent->child tree a part's total rolls up (handle -> door assembly -> vehicle).
# Two honest sources (a parsed STEP assembly's real edges; a declared BOM CSV/JSON)
# feed the rolled-up annual volume as an INPUT to the analysis; NO tree → the flat
# declared volume, byte-identical. Org-scoped; never fabricates a hierarchy.
app.include_router(bom_router, prefix="/api/v1/bom", tags=["bom"])
# Machine-inventory (verification-thesis crux): org-owned machine capability
# registry + shop-level secondary ops. USER-declared; absent inventory is
# byte-identical (purely additive). The pure matcher (Phase B) consumes the
# hydrated MachineCap/ShopCaps from this org-scoped model.
#
# Mounted under /api/v1/machine-inventory (NOT /api/v1/machines): the latter is
# already claimed by the global AM reference-catalog GET in src/api/routes.py.
# Starlette is first-match-wins, so sharing the prefix made this org-scoped LIST
# unreachable — the reference catalog shadowed it. Keep these prefixes distinct.
app.include_router(
    machine_inventory_router,
    prefix="/api/v1/machine-inventory",
    tags=["machine-inventory"],
)
# Org membership lifecycle (§32): create/invite/accept/members/role/switch — the
# multi-user seam on top of 0009's tenancy isolation. Org-scoped; single-org
# callers are byte-identical (the whole isolation matrix is unchanged).
app.include_router(org_router, prefix="/api/v1/orgs", tags=["orgs"])
# ScaleCad Design Studio: validated operation plans -> immutable STEP/STL
# revisions. Generation runs on the existing worker plane; no generated source
# code is ever executed.
app.include_router(designs_router, prefix="/api/v1/designs", tags=["designs"])
# Self-serve Pro billing (Stripe Checkout + portal) and its signed webhook.
# Off unless the STRIPE_* settings are present.
app.include_router(billing_router, prefix="/api/v1/billing", tags=["billing"])
app.include_router(billing_webhook_router, prefix="/billing")
# SMS phone verification for free accounts (Twilio Verify); gating is opt-in
# via SMS_VERIFICATION_REQUIRED.
app.include_router(phone_router, prefix="/api/v1/account/phone", tags=["account"])
from src.api.preferences import router as preferences_router  # noqa: E402
app.include_router(preferences_router, prefix="/api/v1/account/preferences", tags=["account"])
# SCIM 2.0 enterprise provisioning. Mounted at the IdP-standard path rather
# than under /api/v1 so Okta/Entra can target it directly, and only where single
# sign-on is in use (AUTH_MODE saml/oidc/hybrid) or SCIM_ENABLED=1; a password
# deployment does not serve /scim/v2 at all. Logs which way it went.
mount_scim(app)
# Email + password auth (signup/login/logout/me). Mounted UNCONDITIONALLY — it
# is the primary login method that works end-to-end locally with zero external
# infra, independent of AUTH_MODE.
app.include_router(password_router, prefix="/auth")
app.include_router(password_reset_router, prefix="/auth")

# AUTH_MODE gating: password | saml | google | hybrid (default: google)
AUTH_MODE = os.getenv("AUTH_MODE", "google")

if AUTH_MODE in ("google", "hybrid"):
    app.include_router(oauth_router, prefix="/auth")

# Magic-link mounts whenever it is ENABLED (see _magic_link_enabled), not
# merely when AUTH_MODE is google/hybrid. This is what lets AUTH_MODE=password
# offer magic-link (RESEND_API_KEY + MAGIC_LINK_SECRET + DASHBOARD_ORIGIN all
# set, or MAGIC_LINK_ENABLED=1 forces it) without needing Google OAuth at all
# — the production launch config. google/hybrid keep mounting it exactly as
# before (unconditionally), so that behavior is unchanged.
if _magic_link_enabled():
    app.include_router(magic_router, prefix="/auth")

if AUTH_MODE in ("saml", "hybrid"):
    app.include_router(saml_router, prefix="/auth")
# OIDC RP (Okta/Entra/Ping) — Authorization Code + PKCE landing in the SAME
# session/org/group model as SAML. Dedicated oidc mode always mounts it; legacy
# hybrid mode mounts it only when the operator intentionally supplies OIDC
# coordinates, so existing Google+SAML hybrid deployments do not gain a broken
# optional login path or a new startup requirement.
if oidc_provider_enabled(AUTH_MODE):
    app.include_router(oidc_router, prefix="/auth")
app.include_router(admin_router)
app.include_router(keys_router)
app.include_router(health_router)
# Where data lives, from this deployment's own configuration (public pages read it).
app.include_router(deployment_facts_router, prefix="/api/v1")
# Prometheus scrape target. Unauthenticated by design (scrapers carry no API
# key) and gated by METRICS_ENABLED; scrape it over a private network / ingress
# allowlist in production. Listed in scripts/ci/check_route_auth.py's public
# allowlist.
app.include_router(metrics_router)

# Cycle 4 local labeling tool (dev-gated, prod-safe). Mounted ONLY under
# LABELING_ENABLED=1 outside a released build (RELEASE names a deployment), so
# the corpus/label surface never ships to production and no CAD egresses.
# Routes are localhost-only (no API key/role — see corpus_router).
def _mount_labeling_tool(target: FastAPI) -> bool:
    """Mount the corpus routes when the local labeling tool is on; never in a release."""
    if os.getenv("LABELING_ENABLED") == "1" and not _labeling_enabled():
        logger.warning(
            "LABELING_ENABLED=1 ignored in a production build (RELEASE=%r): "
            "the unauthenticated corpus routes are not mounted.",
            os.getenv("RELEASE"),
        )
        return False
    if not _labeling_enabled():
        return False
    from src.api.corpus_router import router as corpus_router

    target.include_router(corpus_router)
    logger.info("Labeling tool ENABLED — corpus routes mounted at /api/v1/corpus")
    return True


_mount_labeling_tool(app)


# Scalar API docs alongside /docs and /redoc, under the same release rule.
mount_scalar(app)
log_docs_state()
