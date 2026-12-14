"""Drive the actual ordering script with no network, Git repository access or provider CLI."""
from pathlib import Path
import subprocess
import sys

import pytest


SCRIPT = Path(__file__).resolve().parents[2] / "deploy_prod.sh"
TARGET = "a" * 40

# Bash sources these functions before the script. PATH contains only Python.
FAKES = r"""
dirname() { echo "${1%/*}"; }
git() {
  case "$1" in
    fetch|cat-file|merge-base) return 0 ;;
    rev-parse) echo "$TARGET" ;;
    log) echo fixture ;;
    *) exit 98 ;;
  esac
}
sleep() {
  if [[ "$SCENARIO" == lag && ! -e "$TRACE-retried" ]]; then : > "$TRACE-retried"
  else SECONDS=$((SECONDS + 3601)); fi
}
render() {
  if [[ "$1" == whoami ]]; then return 0; fi
  local service sha="$OLD" extra= id="$3"
  case "$3" in
    "$WORKER_SERVICE") service=worker ;;
    "$API_SERVICE") service=api ;;
    "$WEB_SERVICE") service=web ;;
    *) exit 98 ;;
  esac
  if [[ "$2" == create ]]; then
    [[ "$4" == --commit && "$5" == "$TARGET" && "$6" == --wait && "$7" == --confirm ]] || exit 98
    echo "deploy-$service" >> "$TRACE"
    : > "$TRACE-$service"
    return 0
  fi
  [[ "$2" == list ]] || exit 98
  if [[ "$SCENARIO" == invalid-anchor ]]; then echo '[]'; return; fi
  if [[ -f "$TRACE-$service" ]]; then
    sha=$TARGET
    echo "live-$service" >> "$TRACE"
    case "$SCENARIO:$service" in
      old-worker:worker) sha=$OLD ;;
      partial-worker:worker) sha=${TARGET:0:9} ;;
      wrong-service:worker) id=$WEB_SERVICE ;;
      ambiguous:worker) extra=',{"id":"dep-duplicate","status":"live"}' ;;
      pending:worker) extra=',{"id":"dep-pending","status":"queued"}' ;;
      rollback:worker) if [[ -f "$TRACE-web" ]]; then sha=$OLD; fi ;;
    esac
  fi
  printf '[{"serviceId":"%s","id":"dep-%s","status":"live","commit":{"id":"%s"}}%s]' "$id" "$service" "$sha" "$extra"
}
curl() {
  local sha=$TARGET status=200 worker=ok db=true cache=true health=ok
  case "$*" in
    *"/health"*)
      case "$SCENARIO" in
        stale-api) sha=$OLD ;;
        api-unhealthy) worker=unknown ;;
        degraded) health=degraded ;;
        db-failure) db=false ;;
        redis-failure) cache=false ;;
        redirect) status=302 ;;
        lag) if [[ ! -f "$TRACE-first" ]]; then sha=$OLD; : > "$TRACE-first"; fi ;;
      esac
      echo "health-$sha" >> "$TRACE"
      printf '{"build_id":"%s","version":"%s","status":"%s","postgres":%s,"async":{"worker":"%s","redis":%s}}' "$sha" "$sha" "$health" "$db" "$worker" "$cache"
      if [[ "$*" == *'http_code'* ]]; then printf '\n%s' "$status"; fi ;;
    *"/login"*)
      echo login >> "$TRACE"
      if [[ "$*" != *'dump-header'* && "$*" != *'-D '* ]]; then echo 200; return; fi
      printf 'HTTP/2 103\r\nX-ProofShape-Build: %s\r\n\r\n' "$TARGET"
      case "$SCENARIO" in
        stale-web) sha=$OLD ;;
        error-web) status=503 ;;
      esac
      printf 'HTTP/2 %s\r\n' "$status"
      if [[ "$SCENARIO" == duplicate ]]; then printf 'X-ProofShape-Build: %s\r\n' "$OLD"; fi
      if [[ "$SCENARIO" != missing ]]; then printf 'x-proofSHAPE-build: %s\r\n' "$sha"; fi
      printf '\r\n'
      if [[ "$SCENARIO" == broken-stream ]]; then return 23; fi ;;
    *) exit 98 ;;
  esac
}
"""


def run_release(tmp_path, scenario):
    (tmp_path / "python3").symlink_to(sys.executable)
    shim = tmp_path / "fakes"
    shim.write_text(FAKES)
    trace = tmp_path / "events"
    trace.touch()
    result = subprocess.run(
        ["/bin/bash", str(SCRIPT)],
        env={"BASH_ENV": str(shim), "PATH": str(tmp_path), "TRACE": str(trace),
             "TARGET": TARGET, "OLD": "b" * 40, "SCENARIO": scenario, "PYTHONDONTWRITEBYTECODE": "1"},
        capture_output=True, text=True, timeout=8,
    )
    return result.returncode, trace.read_text().splitlines()


def test_api_serves_the_new_commit_before_web_and_login_proves_the_build(tmp_path):
    code, events = run_release(tmp_path, "lag")
    assert code == 0
    assert events.index("deploy-worker") < events.index("live-worker") < events.index("deploy-api")
    assert events.index("health-" + "b" * 40) < events.index("health-" + TARGET) < events.index("deploy-web")
    assert events.index("deploy-web") < events.index("login")


def test_missing_rollback_record_stops_before_a_write(tmp_path):
    code, events = run_release(tmp_path, "invalid-anchor")
    assert code != 0 and not events


@pytest.mark.parametrize("case", ["old-worker", "ambiguous", "pending", "partial-worker", "wrong-service"])
def test_unconfirmed_worker_never_reaches_api(tmp_path, case):
    code, events = run_release(tmp_path, case)
    assert code != 0 and "deploy-worker" in events and "deploy-api" not in events


@pytest.mark.parametrize("case", ["stale-api", "api-unhealthy", "degraded", "redirect", "db-failure", "redis-failure"])
def test_unverified_api_never_reaches_web(tmp_path, case):
    code, events = run_release(tmp_path, case)
    assert code != 0 and "deploy-api" in events and "deploy-web" not in events


@pytest.mark.parametrize("case", ["stale-web", "error-web", "duplicate", "missing", "rollback", "broken-stream"])
def test_http_success_alone_never_certifies_the_release(tmp_path, case):
    code, events = run_release(tmp_path, case)
    assert code != 0 and "deploy-web" in events
