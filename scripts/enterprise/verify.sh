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
palette=""
if [[ ${2:-all} != api ]]; then palette="$out/fusion"; fi
run() {
    env -i PATH="$PATH" HOME="$HOME" PYTHONPATH=. DB_POOL=null DATABASE_URL="$DATABASE_URL" \
        OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 \
        SOURCE_ARTIFACT_BLOB_DIR="$scratch/blobs" RATE_LIMIT_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 \
        FUSION_PALETTE_PROOF_DIR="$palette" LANG=en_US.UTF-8 "$python" "$@"
}
git rev-parse HEAD >"$out/base.txt"
cd backend
run -m alembic upgrade head >"$out/migrate.log" 2>&1
run -B ../scripts/enterprise/check_release_guard.py "$scratch" | tee "$out/control.log"
run -m pytest -q tests/test_rfq_cad_limits.py tests/test_rfq_package_service.py \
    tests/test_part_specs_api.py tests/test_supplier_decision_basis.py \
    tests/test_rfq_release_pg.py tests/test_rfq_supplier_copy_pg.py tests/test_supplier_links_pg.py \
    tests/test_rfq_packages_api.py tests/test_stored_weldment_quotes.py tests/test_weldment_bids_pg.py \
    tests/test_import_quality_reviews.py tests/test_usage_price_scope.py \
    tests/test_release_programs_pg.py tests/test_release_quality_pg.py tests/test_release_watch_pg.py \
    tests/test_queue_pg.py tests/test_usages_pg.py tests/test_usage_preview_pg.py tests/test_usage_transition_pg.py tests/test_org_gate_toctou_pg.py \
    tests/test_supplier_evidence_pg.py tests/test_buyer_comparison_pg.py tests/test_supplier_access_lifecycle_pg.py \
    tests/test_supplier_integrity_pg.py tests/test_supplier_retry_pg.py tests/test_confidence_sources.py \
    tests/test_supplier_study.py tests/test_supplier_holdout_gate.py tests/test_commercial_legacy_pg.py tests/test_commercial_report_pg.py \
    tests/test_planning_*.py tests/test_quality_cases_pg.py tests/test_quality_version_pg.py tests/test_engineering_checks_pg.py \
    tests/test_import_assurance.py tests/test_import_assurance_pg.py tests/test_import_retry.py \
    tests/test_import_worksheet.py tests/test_import_worksheet_pg.py tests/test_import_practice_pg.py \
    tests/test_import_staging.py tests/test_import_staging_pg.py tests/test_import_reconciliation.py tests/test_fusion_exports_pg.py \
    tests/test_identity_lifecycle_pg.py tests/test_tenant_controls_pg.py tests/test_restricted_continuity_pg.py tests/test_retention_deletion_pg.py \
    tests/test_data_deletion_pg.py tests/test_account_deletion_pg.py tests/test_tenant_audit_pg.py \
    tests/test_audit.py tests/test_audit_csv_spreadsheet_safe.py tests/test_sentry_leak.py \
    tests/test_tenant_processors.py tests/test_tenant_workload_pg.py tests/test_workload_lifecycle_pg.py \
    tests/test_processor_policy_pg.py \
    tests/test_assembly_geometry.py tests/test_assembly_identity.py tests/test_assembly_analysis.py::test_as1_interference_fasteners_vs_brackets_plate \
    tests/test_actuals_history_pg.py tests/test_actuals_legacy_import.py tests/test_commercial_lineage_pg.py tests/test_adjustment_trace.py \
    tests/test_assembly_route_prices.py tests/test_actuals_api.py tests/test_groundtruth_api.py tests/test_frontend_api_config.py \
    tests/test_pressure_upload_pg.py tests/test_pressure_referral.py tests/test_pressure_screen.py tests/test_route_scope.py \
    tests/test_share_replace_pg.py tests/test_quote_back.py tests/test_part_context_api.py tests/test_outbound_copies_pg.py | tee "$out/api.log"
grep -Eq '^[0-9]+ passed in' "$out/api.log"
run ../scripts/enterprise/weldment_controls.py "$out"
run ../scripts/enterprise/planning_controls.py "$out"
if [[ ${2:-all} == api ]]; then exit 0; fi
test -s "$out/fusion/results.json"
run ../scripts/enterprise/drive.py "$scratch" "$out"
