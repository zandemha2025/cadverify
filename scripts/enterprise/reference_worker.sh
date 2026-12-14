#!/usr/bin/env bash
# The default replays a parser snapshot. --candidate exercises the code in the built image.
set -euo pipefail
: "${WORKER_IMAGE:?Use a trusted locally built worker image with Python and /app/src}"
candidate=false
if [[ ${1:-} == --candidate ]]; then
  candidate=true
  shift
fi
archive=${1:?Pass the local NIST ZIP path}
shift
test -f "$archive"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
snapshot="$scratch/proof"
mkdir -m 755 "$snapshot"
cp "$archive" "$snapshot/PMI.zip"
revision=$(git rev-parse --verify --end-of-options "${WORKER_REVISION:-HEAD}^{commit}")
files=(scripts/enterprise/{reference_corpus,nist}.py backend/tests/reference-corpus/manifest.json)
mounts=(-v "$snapshot:/proof:ro")
if [[ "$candidate" == true ]]; then
  [[ $# == 0 && "$revision" == "${GITHUB_SHA:?Use the workflow checkout}" && "$revision" == "$(git rev-parse HEAD)" ]]
  git archive "$revision" backend/src "${files[@]}" scripts/enterprise/reference_receipt.py | tar -xf - -C "$snapshot"
  mounts+=(-e "REFERENCE_TREE=$(git rev-parse "$revision^{tree}")" -e GITHUB_RUN_ID -e GITHUB_RUN_ATTEMPT)
  command=(/proof/scripts/enterprise/reference_receipt.py --worker)
else
  git archive "$revision" backend/src | tar -xf - -C "$snapshot"
  for file in "${files[@]}"; do
    mkdir -p "$snapshot/$(dirname "$file")"
    cp "$file" "$snapshot/$file"
  done
  mounts+=(-v "$snapshot/backend/src:/app/src:ro")
  command=(/proof/scripts/enterprise/reference_corpus.py /proof/PMI.zip "$@")
fi
chmod a+r "$snapshot/PMI.zip"
image=$(docker image inspect --format '{{.Id}}' "$WORKER_IMAGE")
printf 'Parser revision %s, worker image %s\n' "$revision" "$image" >&2
docker run --rm --pull never --platform "${WORKER_PLATFORM:-linux/amd64}" --network none \
  --read-only --tmpfs /tmp:rw,nodev,nosuid --cpus=2 --memory=4g --pids-limit=180 \
  -e HOME=/tmp -e PYTHONPATH=/app -e PARSE_POOL_WORKERS=1 \
  -e OPENBLAS_NUM_THREADS=1 -e OMP_NUM_THREADS=1 -e MKL_NUM_THREADS=1 \
  -e REFERENCE_PARSER_REVISION="$revision" -e REFERENCE_WORKER_IMAGE="$image" \
  "${mounts[@]}" --entrypoint python "$image" -B "${command[@]}"
