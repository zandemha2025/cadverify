#!/usr/bin/env bash
# Isolate both the process environment and the database. Never reuse a running stack.
set -euo pipefail
cd "$(dirname "$0")/../.."
python=${PYTHON:-"$PWD/backend/.venv/bin/python"}
if [[ ! -x "$python" ]]; then echo "Set PYTHON to the absolute path of the backend environment's Python." >&2; exit 1; fi
out=${1:-$(mktemp -d /tmp/scalecad-proof.XXXXXX)}
mkdir -p "$out"
out=$(cd "$out" && pwd)
if [[ -n "$(ls -A "$out")" ]]; then echo "Choose a new evidence directory." >&2; exit 1; fi
scratch=$(mktemp -d /tmp/scalecad-verify.XXXXXX)
echo "Evidence in $out"
cleanup() {
    if [[ -f "$scratch/db/postmaster.pid" ]]; then
        pg_ctl -D "$scratch/db" -m fast -w stop >/dev/null || return 1
    fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT
umask 077
initdb -U proof -A trust -D "$scratch/db" -E UTF8 --locale=C >"$scratch/init.log"
pg_ctl -D "$scratch/db" -o "-k $scratch -h ''" -l "$scratch/pg.log" -w start
export DATABASE_URL="postgresql+asyncpg://proof@/postgres?host=$scratch"
run() {
    env -i PATH="$PATH" HOME="$HOME" PYTHONPATH=. DB_POOL=null DATABASE_URL="$DATABASE_URL" \
        SOURCE_ARTIFACT_BLOB_DIR="$scratch/blobs" RATE_LIMIT_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 \
        LANG=en_US.UTF-8 "$python" "$@"
}
git rev-parse HEAD >"$out/base.txt"
cd backend
run -m alembic upgrade head >"$out/migrate.log" 2>&1
run -B ../scripts/enterprise/check_release_guard.py "$scratch" | tee "$out/control.log"
run -m pytest -q tests/test_rfq_cad_limits.py tests/test_rfq_package_service.py \
    tests/test_part_specs_api.py tests/test_rfq_packages_api.py tests/test_supplier_decision_basis.py \
    tests/test_rfq_release_pg.py tests/test_rfq_supplier_copy_pg.py tests/test_supplier_links_pg.py \
    tests/test_share_replace_pg.py tests/test_quote_back.py tests/test_part_context_api.py tests/test_outbound_copies_pg.py | tee "$out/api.log"
grep -Eq '^[0-9]+ passed in' "$out/api.log"
if [[ ${2:-all} == api ]]; then exit 0; fi
run ../scripts/enterprise/drive.py "$scratch" "$out"
