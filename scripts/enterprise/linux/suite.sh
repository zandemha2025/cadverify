#!/usr/bin/env bash
# Run a committed revision in a disposable, loopback-only network namespace.
set -euo pipefail
if (( $# < 1 || $# > 3 )) || [[ $# == 3 && $3 != --smoke ]]; then
    echo "Usage: $0 NEW_OUTPUT_DIR [REVISION [--smoke]]" >&2
    exit 2
fi
umask 077
mkdir -- "$1"
out=$(cd "$1" && pwd -P)
cd "$(git rev-parse --show-toplevel)"
sha=$(git rev-parse --verify --end-of-options "${2:-HEAD}^{commit}")
mode=${3:-full}
runner=$(docker image inspect --format '{{.Id}}' scalecad-local-qa:arm64)
postgres=postgres:16@sha256:ca0bd484cb98bf4b24eb1010e73fb3fcbd6714d240fbc1a10eea5b7dbecb641d
cache=redis:7-alpine@sha256:ff02b58f971e7d7d156a1267e283fcbbeee91773b6aa36c49dac28ecfe28eadf
test "$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Config.User}}' "$runner")" = 'linux/arm64 cadverify'
printf '%s\n' "$sha" > "$out/sha"
printf '%s\n' "$mode" "$runner" "$postgres" "$cache" > "$out/platform"
tag=sc-qa-$(openssl rand -hex 8)
pg=
redis=
cleanup() {
    docker stop -t 8 "$tag-suite" >/dev/null 2>&1 || true
    if [[ -n "$redis" ]]; then docker stop -t 8 "$redis" >/dev/null; fi
    if [[ -n "$pg" ]]; then docker stop -t 8 "$pg" >/dev/null; fi
}
trap cleanup EXIT
# There are no published ports, bind mounts, host configs or shared volumes.
POSTGRES_PASSWORD=$(openssl rand -hex 24)
export POSTGRES_PASSWORD
pg=$(docker run --pull never -d --name "$tag-pg" --rm --network none -e POSTGRES_PASSWORD \
  -e POSTGRES_USER=proof -e POSTGRES_DB=proof --shm-size=256m "$postgres" \
  -c listen_addresses=127.0.0.1 -c shared_buffers=96MB)
redis=$(docker run --pull never -d --name "$tag-cache" --rm --network "container:$pg" "$cache" \
  redis-server --bind 127.0.0.1 --save "" --appendonly no)
docker exec "$pg" sh -ec 'for i in $(seq 1 100); do
    pg_isready -h 127.0.0.1 -U proof -d proof >/dev/null && exit 0
    sleep 0.2
done; exit 1'
docker exec "$redis" redis-cli ping | grep -x PONG
export DATABASE_URL=postgresql://proof:$POSTGRES_PASSWORD@localhost:5432/proof
echo "Checking $sha in $mode mode. Private log in $out/test.log"
git archive --format=tar "$sha" | docker run -i --pull never --rm --name "$tag-suite" \
    --network "container:$pg" --cpus 4 --memory 5000m --shm-size=384m \
    -e DATABASE_URL -e REDIS_URL=redis://localhost:6379 "$runner" /bin/bash -ec '
set -o pipefail
test "$(id -u)" != 0
cd /tmp
mkdir suite
cd suite
tar -xf -
cmp /qa/requirements-test.txt backend/requirements-test.txt
python scripts/enterprise/linux/prepare.py --verify /qa/native.lock
cd backend
export PYTHONPATH=. RATE_LIMIT_DISABLED=1 SIGNUP_RATE_LIMIT_DISABLED=1 CADVERIFY_ENFORCE_SKIP_POLICY=1
python -V
python -c "import gmsh, numpy, shapely, trimesh; print(gmsh.__version__, numpy.__version__, shapely.__version__, shapely.geos_version_string, trimesh.__version__)"
python -m pip check
python -m alembic upgrade head
python -m alembic downgrade base
python -m alembic upgrade head
python -m alembic heads
echo migrations-ok
bash ../scripts/ops/postgres-restore-drill.sh
echo restore-ok
if [[ $1 == --smoke ]]; then
    python -m pytest -q --tb=short -ra tests/test_assembly_ingest.py tests/test_bom_api.py
    echo smoke-passed
else
    rc=0
    python -m pytest -q --tb=short -ra || rc=1
    python -m pytest -q ../integrations/fusion360/tests/ --tb=short || rc=1
    exit "$rc"
fi
' suite "$mode" 2>&1 | python3 -uc '
import os, sys
secret = os.environ["POSTGRES_PASSWORD"].encode()
for line in sys.stdin.buffer:
    sys.stdout.buffer.write(line.replace(secret, b"[private]"))
' > "$out/test.log"
tail -8 "$out/test.log"
printf '%s\n' "$mode" > "$out/passed"
