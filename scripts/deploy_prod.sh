#!/usr/bin/env bash
# See docs/operations/production-deploys.md for the maintenance and recovery steps.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
exec python3 -B scripts/enterprise/release_render.py "$@"
