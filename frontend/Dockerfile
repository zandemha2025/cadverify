FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ENV NEXT_TELEMETRY_DISABLED=1

# Next.js inlines NEXT_PUBLIC_* references into the CLIENT (browser) bundle at
# `next build` time -- verified empirically against this exact build (grepping
# the compiled .next/static output). Setting NEXT_PUBLIC_SENTRY_DSN later as a
# `fly secrets set` runtime value has NO effect on browser-side Sentry; it
# only affects server-side code, which reads process.env live. So this must be
# a build ARG threaded through to a build-time ENV, not left to runtime. Empty
# default preserves the no-op-when-unset behavior (Sentry.init(...).enabled is
# `!!NEXT_PUBLIC_SENTRY_DSN` in instrumentation-client.ts / sentry.server.config.ts).
ARG NEXT_PUBLIC_SENTRY_DSN=""
ENV NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN
ARG NEXT_PUBLIC_SENTRY_RELEASE="dev"
ENV NEXT_PUBLIC_SENTRY_RELEASE=$NEXT_PUBLIC_SENTRY_RELEASE
# Next embeds the source revision in the web response headers during build.
ARG NEXT_PUBLIC_BUILD_SHA
# The v4 product screens (/app) are a build-time switch too; empty keeps them off.
ARG NEXT_PUBLIC_UI_V4=""
ENV NEXT_PUBLIC_UI_V4=$NEXT_PUBLIC_UI_V4
RUN npm run build
RUN npm prune --omit=dev

FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/.next ./.next
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/next.config.ts ./next.config.ts

RUN mkdir -p /app/.next/cache && chown -R node:node /app

# Package installation belongs in the builder. Start Next directly so the
# runtime does not retain npm's separately vulnerable dependency tree.
# 2026-11-14: musl 1.2.6-r3 (CVE-2026-107891) and zlib 1.3.2-r1
# (CVE-2026-85091) added; the base digest was refreshed the same day, so
# these upgrades are belt-and-braces against a stale mirror.
RUN apk upgrade --no-cache libcrypto3 libssl3 musl zlib busybox busybox-binsh ssl_client \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /root/.npm

USER node

EXPOSE 3000

CMD ["node", "node_modules/next/dist/bin/next", "start"]
