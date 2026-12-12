#!/usr/bin/env bash
# Run the local parser atop a cached Linux worker image, with immutable evidence inputs.
set -euo pipefail
: "${WORKER_IMAGE:?Use a trusted locally built worker image with Python and /app/src}"
archive=${1:?Pass the local NIST ZIP path}
shift
test -f "$archive"
snapshot=$(mktemp -d)
trap 'rm -rf -- "$snapshot"' EXIT
cp "$archive" "$snapshot/PMI.zip"
revision=$(git rev-parse --verify --end-of-options "${WORKER_REVISION:-HEAD}^{commit}")
image=$(docker image inspect --format '{{.Id}}' "$WORKER_IMAGE")
git archive "$revision" backend/src | tar -xf - -C "$snapshot"
printf 'Parser revision %s, worker image %s\n' "$revision" "$image" >&2
mounts=(-v "$snapshot/backend/src:/app/src:ro")
for file in scripts/enterprise/{reference_corpus,nist}.py backend/tests/reference-corpus/manifest.json; do
  mkdir -p "$snapshot/$(dirname "$file")"
  cp "$file" "$snapshot/$file"
  mounts+=(-v "$snapshot/$file:/proof/$file:ro")
done
mounts+=(-v "$snapshot/backend/src/parsers/fixtures/prewarm-cube.step:/proof/backend/src/parsers/fixtures/prewarm-cube.step:ro")
docker run --rm --pull never --platform "${WORKER_PLATFORM:-linux/amd64}" --network none \
  --read-only --tmpfs /tmp:rw,nodev,nosuid --cpus=2 --memory=4g --pids-limit=180 \
  -e HOME=/tmp -e PYTHONPATH=/app -e PARSE_POOL_WORKERS=1 \
  -e OPENBLAS_NUM_THREADS=1 -e OMP_NUM_THREADS=1 -e MKL_NUM_THREADS=1 \
  -e REFERENCE_PARSER_REVISION="$revision" -e REFERENCE_WORKER_IMAGE="$image" \
  -v "$snapshot/PMI.zip:/proof/PMI.zip:ro" "${mounts[@]}" --entrypoint python "$image" \
  -B /proof/scripts/enterprise/reference_corpus.py /proof/PMI.zip "$@"
