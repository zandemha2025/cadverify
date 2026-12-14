#!/usr/bin/env bash
# Roll out one ScaleCAD revision on Render. See docs/operations/production-deploys.md.
# The worker must support the current schema. The new web requires the new API.
#
# Usage:
#   scripts/deploy_prod.sh              # deploy origin/main tip
#   scripts/deploy_prod.sh <sha>        # deploy an explicit commit
#
# Requires git, curl, Python 3 and an authenticated Render CLI.

set -euo pipefail

API_SERVICE=srv-daibaifqj5pc739cvas0
WORKER_SERVICE=srv-dajgag0ae00c739s91h0
WEB_SERVICE=srv-daiqvcrm8hqs73duucd0
API_HEALTH=https://cadverify-api.onrender.com/health
WEB_URL=https://scalecad.ai/login
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

log() { printf '[deploy_prod] %s\n' "$*"; }
die() { printf '[deploy_prod] FAIL: %s\n' "$*" >&2; exit 1; }

command -v render >/dev/null 2>&1 || die "Render CLI not found (brew install render-cli)"
render whoami >/dev/null 2>&1 || die "Render CLI not authenticated (render login)"

cd "$REPO_ROOT"
git fetch origin main --quiet

SHA="$(git rev-parse --verify --end-of-options "${1:-origin/main}^{commit}")" || die "Cannot resolve target commit"
[[ "$SHA" =~ ^[a-f0-9]{40}$ ]] || die "Expected a full commit ID"
if ! git merge-base --is-ancestor "$SHA" origin/main; then
  die "refusing: ${SHA} is not on origin/main"
fi
log "target commit: ${SHA} ($(git log -1 --format=%s "$SHA"))"

live_deploy() {
  render deploys list "$1" -o json 2>/dev/null | python3 -c '
import json, re, sys
finished = {"live", "deactivated", "canceled", "build_failed", "update_failed", "pre_deploy_failed"}
try:
    rows = json.load(sys.stdin)
    if not isinstance(rows, list) or any(row["status"] not in finished for row in rows):
        sys.exit(1)
    live, = (row for row in rows if row["status"] == "live")
    if live.get("serviceId", sys.argv[1]) != sys.argv[1]:
        sys.exit(1)
    sha = live["commit"]["id"]
    if not re.fullmatch(r"dep-[a-z0-9]+", live["id"]) or not re.fullmatch(r"[a-f0-9]{40}", sha):
        sys.exit(1)
    print(live["id"], "@", sha)
except (ValueError, TypeError, KeyError):
    sys.exit(1)
' "$1"
}

record_anchor() {
  local current
  current="$(live_deploy "$2")" || die "Cannot identify one stable live $1 deploy before rollout"
  log "  $1: $current"
}

on_target() {
  local current
  current="$(live_deploy "$1")" || return 1
  [[ "${current##* }" == "$SHA" ]]
}

deploy_one() {
  local name="$1" id="$2"
  log "deploying ${name} -> ${SHA:0:9}"
  render deploys create "$id" --commit "$SHA" --wait --confirm >/dev/null \
    || die "${name} deploy failed; rollback via the anchors above"
}

api_ready() {
  curl -q -fs --max-time 20 -H 'Cache-Control: no-cache' --write-out '\n%{http_code}' "$API_HEALTH" |
    python3 -c '
import json, sys
body, _, status = sys.stdin.read().rpartition("\n")
try:
    h = json.loads(body)
except ValueError:
    sys.exit(1)
ok = (
    status == "200" and isinstance(h, dict)
    and h.get("build_id") == h.get("version") == sys.argv[1]
    and h.get("status") == "ok"
    and h.get("postgres") is True
    and isinstance(h.get("async"), dict)
    and h["async"].get("redis") is True
    and h["async"].get("worker") == "ok"
)
sys.exit(0 if ok else 1)
' "$SHA"
}

web_ready() {
  # Only the final GET response counts, excluding interim or proxy headers.
  curl -q -fs --max-time 30 -H 'Cache-Control: no-cache' --dump-header - --output /dev/null "$WEB_URL" |
    python3 -c '
import sys
from email.parser import BytesHeaderParser
block = sys.stdin.buffer.read().replace(b"\r\n", b"\n").strip().split(b"\n\n")[-1]
status, _, fields = block.partition(b"\n")
if not status.startswith(b"HTTP/") or status.split()[1:2] != [b"200"]:
    sys.exit(1)
headers = BytesHeaderParser().parsebytes(fields)
builds = headers.get_all("X-ProofShape-Build", [])
sys.exit(0 if not headers.defects and builds == [sys.argv[1]] else 1)
' "$SHA"
}

wait_for() {
  local label="$1" deadline=$((SECONDS + $2 * 60))
  shift 2
  log "verifying $label"
  while (( SECONDS < deadline )); do
    if "$@"; then return 0; fi
    sleep 10
  done
  die "$label did not verify ${SHA:0:9}. Check the live deploys before rollback."
}

backend_ready() {
  api_ready && on_target "$WORKER_SERVICE" && on_target "$API_SERVICE"
}

log "rollback anchors (web first if rollback is needed)"
record_anchor web "$WEB_SERVICE"
record_anchor api "$API_SERVICE"
record_anchor worker "$WORKER_SERVICE"

deploy_one worker "$WORKER_SERVICE"
wait_for "live worker commit" 10 on_target "$WORKER_SERVICE"
deploy_one api "$API_SERVICE"
# A completed build can precede the switch of public API traffic.
wait_for "worker, API and served /health" 60 backend_ready
deploy_one web "$WEB_SERVICE"
wait_for "served web build at /login" 10 web_ready
on_target "$WEB_SERVICE" && backend_ready || die "Live builds or API health changed during the web rollout"
log "OK: worker, API and web verified on ${SHA}"
