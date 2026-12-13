#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
python=${PYTHON:-"$PWD/backend/.venv/bin/python"}
[[ -x "$python" && "$python" == /* ]] || { echo "Set PYTHON to the absolute path to your backend Python" >&2; exit 1; }
out=$(mktemp -d /tmp/sc-planning-proof.XXXXXX)
scratch=$(mktemp -d /tmp/sc-planning-db.XXXXXX)
echo "Evidence in $out"
cleanup() {
    if [[ -f "$scratch/db/postmaster.pid" ]]; then
        pg_ctl -D "$scratch/db" -m fast -w stop >/dev/null || return 1
    fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT
git rev-parse HEAD >"$out/base.txt"
initdb -U proof -A trust -D "$scratch/db" -E UTF8 --locale=C >"$scratch/init.log"
pg_ctl -D "$scratch/db" -o "-k $scratch -h ''" -l "$scratch/pg.log" -w start
run() {
    env -i PATH="$PATH" HOME="$scratch" TMPDIR="$scratch" PYTHONPATH=".:${EXTRA_PYTHONPATH:-}" DB_POOL=null \
        DATABASE_URL="postgresql+asyncpg://proof@/postgres?host=$scratch" SOURCE_ARTIFACT_BLOB_DIR="$scratch/blobs" \
        RATE_LIMIT_DISABLED=1 PYTHONDONTWRITEBYTECODE=1 LANG=en_US.UTF-8 "$python" "$@"
}
run -m unittest discover -s scripts/enterprise -p 'test_lab.py' 2>&1 | tee "$out/lab.log"
run scripts/enterprise/planning_benchmark.py "$@" >"$out/timing.json"
cd backend
run -m alembic upgrade 0067_planning >"$out/migrate.log" 2>&1
run -m alembic downgrade 0066_part_usages >>"$out/migrate.log" 2>&1
run -m alembic upgrade 0069_import_staging >>"$out/migrate.log" 2>&1
run -m alembic downgrade 0068_supplier_evidence >>"$out/migrate.log" 2>&1
run -m alembic upgrade 0073_quality_cases >>"$out/migrate.log" 2>&1
run -m alembic downgrade 0072_fusion_exports >>"$out/migrate.log" 2>&1
run -m alembic upgrade head >>"$out/migrate.log" 2>&1
run -m pytest -q -s tests/test_planning_api_pg.py tests/test_planning_integrity_pg.py tests/test_planning_engine.py tests/test_planning_starters.py tests/test_planning_acceptance.py tests/test_planning_decisions.py tests/test_planning_industry.py tests/test_planning_portfolio.py tests/test_planning_exchange_pg.py \
    tests/test_planning_dated_cash.py tests/test_planning_calendar_site.py tests/test_planning_tool_life.py \
    tests/test_planning_weekly_demand.py tests/test_planning_tool_calendar.py \
    tests/test_planning_transfer_record.py tests/test_planning_tool_bid.py \
    tests/test_planning_industrial.py tests/test_planning_industrial_pg.py \
    tests/test_planning_footwear.py tests/test_planning_footwear_pg.py \
    tests/test_planning_pilot.py tests/test_planning_pilot_pg.py tests/test_planning_pilot_sources.py \
    tests/test_import_staging.py tests/test_import_staging_pg.py tests/test_import_reconciliation.py \
    tests/test_import_assurance.py tests/test_import_assurance_pg.py tests/test_import_retry.py \
    tests/test_import_worksheet.py tests/test_import_worksheet_pg.py \
    tests/test_quality_cases_pg.py tests/test_quality_version_pg.py | tee "$out/tests.log"
grep -Eq '^[0-9]+ passed in' "$out/tests.log"
