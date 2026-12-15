# syntax=docker/dockerfile:1.7
# =============================================================================
# Stage 1 - builder: install build tools + compile C extensions into a venv
# =============================================================================
FROM python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b AS builder

WORKDIR /build

# System deps for building C extensions (pymeshfix, scipy) + WeasyPrint build deps
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libgl1 \
    libglib2.0-0 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libcairo2 \
    libgdk-pixbuf-2.0-0 \
    libffi-dev \
    && rm -rf /var/lib/apt/lists/*

RUN apt-get update && apt-get install -y --no-install-recommends \
    xmlsec1 \
    libxmlsec1-dev \
    pkg-config \
    && rm -rf /var/lib/apt/lists/*

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
ENV PYTHONDONTWRITEBYTECODE=1

COPY requirements-prod.lock ./
RUN pip install --no-cache-dir --require-hashes -r requirements-prod.lock

# Download SAM-2 Hiera Small checkpoint (~150 MB)
# License: Apache-2.0 (Meta AI)
RUN mkdir -p /build/models
ADD --checksum=sha256:6d1aa6f30de5c92224f8172114de081d104bbd23dd9dc5c58996f0cad5dc4d38 \
    https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_small.pt \
    /build/models/sam2_hiera_small.pt

# Backport upstream fixes while Debian trixie packages are still affected.
# Pin the signed sid source index so routine mirror rotation cannot remove the build inputs.
# Compile against trixie. Only the source packages and their unpacking tools come from sid.
FROM python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b AS native-security
WORKDIR /build
RUN sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources \
    && printf '%s\n' 'deb-src [check-valid-until=no] https://snapshot.debian.org/archive/debian/20261210T000000Z/ sid main' > /etc/apt/sources.list.d/security-source.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends build-essential dpkg-dev fakeroot \
    && apt-get build-dep -y --no-install-recommends \
       expat=2.11.0-2 libx11=2:1.8.12-1 libxrender=1:0.9.12-1
ADD --checksum=sha256:55350bc82eeb09b0626bda68f590ebdeafc271b064b947e7cbd40e4924df2351 \
    https://github.com/libexpat/libexpat/commit/accaab524822d6191bc2ddbeeb7f01e0a56c37fc.patch /patches/expat.patch
ADD --checksum=sha256:dd9ecf20d2ca40c7ec3d8cdf3727c729f9fae3b6cc010e9436f152ae7cd6da31 \
    https://gitlab.freedesktop.org/xorg/lib/libx11/-/merge_requests/309.patch /patches/x11.patch
ADD --checksum=sha256:565e816e88ca223cebc6f833cfcfa63d20aaa22c8293d878bdd059910c4a66fc \
    https://gitlab.freedesktop.org/xorg/lib/libxrender/-/merge_requests/19.patch /patches/xrender.patch
# Use Debian's fixed unpacker before apt-get source reads any source archives.
ADD --checksum=sha256:c967c1a7632833faf4fad478d6ba3bfbe9e24f9b046810e140421cd6d6f6b034 \
    https://snapshot.debian.org/archive/debian/20261210T000000Z/pool/main/d/dpkg/dpkg-dev_1.23.12_all.deb /build/dpkg-dev_1.23.12_all.deb
ADD --checksum=sha256:9ab275eed9c584e4915fbca8e10aed9a30908f66b609768473497b8f3c103de8 \
    https://snapshot.debian.org/archive/debian/20261210T000000Z/pool/main/d/dpkg/libdpkg-perl_1.23.12_all.deb /build/libdpkg-perl_1.23.12_all.deb
RUN apt-get install -y --no-install-recommends /build/dpkg-dev_1.23.12_all.deb /build/libdpkg-perl_1.23.12_all.deb \
    && for package in dpkg-dev libdpkg-perl; do \
         test "$(dpkg-query -W -f='${Version}' "$package")" = 1.23.12 || exit 1; \
       done
COPY security/build-patched-debs.sh /build-patched-debs.sh
RUN sh /build-patched-debs.sh

# =============================================================================
# Runtime: slim image with only runtime deps + venv + app code
# =============================================================================
FROM python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b

WORKDIR /app

# Runtime-only system deps (no build-essential)
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglu1-mesa \
    libseccomp2 \
    libxcursor1 \
    libxfixes3 \
    libxft2 \
    libxinerama1 \
    libgomp1 \
    libglib2.0-0 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libpangoft2-1.0-0 \
    libcairo2 \
    libgdk-pixbuf-2.0-0 \
    libffi8 \
    xmlsec1 \
    libxmlsec1 \
    fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

# Security upgrades (2026-09-15): post-merge main gate run 35023827392 scanned the
# backend image at 94 HIGH/CRITICAL findings. 52 were fixable via trixie-security
# updates not yet rolled into the pinned python:3.12-slim base; this layer applies
# exactly those (openssl/libssl3t64 -> 3.5.7-1~deb13u2, perl-base ->
# 5.40.1-6+deb13u1, util-linux family -> 2.41.5-0+deb13u1, gzip -> 1.13-1+deb13u1,
# login -> 1:4.16.0-2+really2.41.5-0+deb13u1, libpcre2-8-0 -> 10.46-1~deb13u2).
# Round 2 (same day; post-merge gate run 35043081368, Trivy DB cache-trivy-2026-09-16):
# libsqlite3-0 -> 3.46.1-7+deb13u2 (CVE-2026-11822, CVE-2026-11824; fix published
# in trixie, verified resolvable at build time).
# Round 3 (same evening; gate run 35048087571, Trivy DB roll ~02:40Z):
# openssl-provider-legacy -> 3.5.7-1~deb13u2 (CVE-2026-14456; separate binary
# package from the openssl source, not covered by the round-1 openssl upgrade).
# The remaining unfixed CVEs (no published Debian fix) are pinned with
# justification in /.trivyignore. Base pin unchanged; apt resolves fixed versions
# from trixie-security at build time. Rootfs-equivalent proof attached to the PR.
# Require the 2026-09-29 OpenSSL fixes (CVE-2026-75804, CVE-2026-84782);
# invalidate the old cached layer and reject mirrors missing the fixed packages.
# Round 4 (2026-10-23): libbrotli1 -> 1.1.0-2+deb13u1 (CVE-2026-111497, critical
# brotli decoder buffer overflow). Debian published the trixie-security update
# carrying upstream fix da980636, so the base image's 1.1.0-2+b7 is simply
# upgraded here -- no source rebuild (the native-security stage builds only the
# packages Debian still leaves unfixed). The guard rejects a mirror still serving
# the vulnerable build.
# Round 5 (2026-11-14, gate run 43543866894, fresh Trivy DB): the base digest was
# refreshed and apt -> 3.0.4 (CVE-2026-109518) and zlib1g -> deb13u1
# (CVE-2026-76844) are upgraded here with guards, in case the rebuilt base
# predates them. expat is rebuilt from sid source 2.11.0-2 in the
# native-security stage (CVE-2026-113351; trixie is unfixed). Debian has no
# trixie fix for libsqlite3-0 CVE-2026-119374 (minor, <no-dsa>): it is a VEX
# not_affected statement in security/native-fixes.vex.json, because FTS5 never
# executes in this image.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libc6 \
    libc-bin \
    libzstd1 \
    openssl \
    libssl3t64 \
    perl-base \
    util-linux \
    bsdutils \
    libblkid1 \
    libmount1 \
    libsmartcols1 \
    libuuid1 \
    liblastlog2-2 \
    login \
    gzip \
    libpcre2-8-0 \
    libsqlite3-0 \
    openssl-provider-legacy \
    libbrotli1 \
    apt \
    zlib1g \
    && for package in libc6 libc-bin; do \
         dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$package")" ge '2.41-12+deb13u6' || exit 1; \
       done \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge '1.5.7+dfsg-1+deb13u1' \
    && for package in openssl libssl3t64 openssl-provider-legacy; do \
         dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$package")" ge '3.5.7-1~deb13u3' || exit 1; \
       done \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libbrotli1)" ge '1.1.0-2+deb13u1' || exit 1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' apt)" ge '3.0.4' || exit 1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' zlib1g)" ge '1:1.3.dfsg+really1.3.1-1+deb13u1' || exit 1 \
    && rm -rf /var/lib/apt/lists/*

# STEP ingestion (B4): the gmsh manylinux wheel (libgmsh.so, embedded
# OpenCASCADE kernel = the LIVE .step/.stp path in src/parsers/step_mesher.py)
# is dlopened at `import gmsh`. It links the FLTK GUI X-stack + OpenMP even
# though we only ever mesh headless (occ.importShapes + mesh.generate(2) are
# CPU-only, no X server / GLX context needed). The python:3.12-slim base ships
# none of these, so import died and is_step_supported() -> False -> the upload
# route 501'd on every STEP. `ldd libgmsh.so` inside the built image (CI run
# 28726614420) enumerated the full set of missing runtime .so's:
#   libGLU.so.1     -> libglu1-mesa
#   libXcursor.so.1 -> libxcursor1
#   libXfixes.so.3  -> libxfixes3
#   libXft.so.2     -> libxft2
#   libXinerama.so.1-> libxinerama1
#   libgomp.so.1    -> libgomp1  (GCC OpenMP; present in builder via
#                                 build-essential, absent from slim runtime)
# The named packages transitively pull libX11/libXrender/libXext/libfontconfig
# etc. Evidence chain: run 28726509921 (fail: libGLU) -> run 28726614420
# (fail: the 4 X libs + libgomp, all surfaced at once via ldd) -> this commit.

COPY --from=native-security /patched /tmp/patched
# Keep these packages' documentation too: slim's path exclusions otherwise
# leave their manifests incomplete and make the full dpkg integrity check fail.
RUN apt-get -o 'Dpkg::Options::=--path-include=/usr/share/*' \
    install -y --no-install-recommends /tmp/patched/*.deb \
    && rm -rf /tmp/patched
COPY security/check-native-fixes.py /usr/local/bin/check-native-fixes.py
RUN python /usr/local/bin/check-native-fixes.py

# Create non-root user (T-06A-01 mitigation)
RUN useradd --create-home --shell /bin/bash cadverify

# Copy venv from builder
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
ENV PYTHONDONTWRITEBYTECODE=1
# Two glibc malloc arenas instead of eight per CPU: the parse and price threads
# otherwise each keep their own heap, and the API and worker hold memory long
# after a check ends. Measured on the catalog path: peak 15-30% lower on top of
# compute_budget's malloc_trim (docs/BIG_FILES.md). Override per service if needed.
ENV MALLOC_ARENA_MAX=2
# Geometry work runs in bounded processes. Do not start another worker pool
# per process based on the CPU count of the host outside the container.
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1

# Containment envelope: untrusted-CAD analysis runs in a capped, killable
# child process (RLIMIT_AS below the instance's memory so a runaway allocation
# fails INSIDE the child as catchable MemoryError — or is watchdog-killed —
# instead of the cgroup OOM killer taking the whole instance). The 512MB API
# instance keeps ~200MB for the parent; the 4GB worker can afford more.
# Override per service with ANALYSIS_POOL_MEM_MB / ANALYSIS_POOL_RSS_MB.
# RSS watchdog (1100MB) is the real trip wire; RLIMIT_AS (3072) is a generous
# backstop against the runaway-allocation class only — thread-stack VA on
# Linux false-trips anything tighter (embree pthread_create EAGAIN on CI).
ENV CADVERIFY_ANALYSIS_POOL=1 \
    ANALYSIS_POOL_MEM_MB=3072 \
    ANALYSIS_POOL_RSS_MB=1100 \
    ANALYSIS_POOL_TIMEOUT_S=150

# Copy pre-baked SAM-2 model weights from builder
COPY --from=builder /build/models /app/models

# SAM-3D environment defaults
ENV SAM3D_MODEL_PATH=/app/models/sam2_hiera_small.pt
ENV SAM3D_CACHE_DIR=/data/blobs/sam3d_cache
ENV MESH_BLOB_DIR=/data/blobs/meshes

# Copy app code
COPY . .

# Copy compliance files (from repo root, placed in build context)
COPY NOTICE THIRD_PARTY_LICENSES.md /app/

# CVE-2026-91094 applies to the source unpacker. Enforce the runtime VEX claim after the last copy.
RUN packages="$(dpkg-query -W -f='${Package}\n')" \
    && printf '%s\n' "$packages" | grep -qx dpkg \
    && ! printf '%s\n' "$packages" | grep -Ex 'dpkg-dev|libdpkg-perl' \
    && ! command -v dpkg-source \
    && test ! -e /usr/share/perl5/Dpkg/Source

# Switch to non-root user
USER cadverify

EXPOSE 8000

# Web entrypoint (default). Worker overrides CMD to: arq src.jobs.worker.WorkerSettings
# Run alembic migrations before binding so a deploy never serves code whose
# schema is not yet applied (2026-09-12: #52 shipped without 0046_trial_plan;
# /auth/me/usage 503d until the DDL was applied by hand). A failed migration
# exits the container instead of binding. The worker keeps its dashboard CMD
# override (arq) and never runs this line.
# --no-server-header suppresses uvicorn's `server: uvicorn` banner (S6); the app
# middleware then stamps a neutral Server value.
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn main:app --host 0.0.0.0 --port 8000 --workers 1 --no-server-header"]
