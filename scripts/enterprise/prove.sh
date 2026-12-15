#!/usr/bin/env bash
# Run the bounded model and a deliberately broken copy. No production resources.
set -euo pipefail
cd "$(dirname "$0")"
out=${1:-$(mktemp -d /tmp/scalecad-model.XXXXXX)}
mkdir -p "$out"
out=$(cd "$out" && pwd)
if [[ -n "$(ls -A "$out")" ]]; then echo "Choose a new evidence directory." >&2; exit 1; fi
jar=${TLA2TOOLS:-"$HOME/.cache/scalecad/tla2tools-1.7.4.jar"}
if [[ ! -f "$jar" ]]; then
    jar="$out/tla2tools.jar"
    curl -fsSL --retry 2 --max-time 90 https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar -o "$jar"
fi
echo "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88  $jar" | shasum -a 256 -c -
cp Release.tla Release.cfg release-view.mjs "$out"
cd "$out"
sed 's/EnforceReview = TRUE/EnforceReview = FALSE/' Release.cfg > Broken.cfg
tlc() {
    java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -config "$1" Release.tla
}
for control in Broken CheckTerms CheckArchive; do
    if [[ "$control" == Broken ]]; then
        log=broken.log
    else
        sed "s/$control = TRUE/$control = FALSE/" Release.cfg > "$control.cfg"
        log="$control.log"
    fi
    if tlc "$control.cfg" > "$log" 2>&1; then echo "$control unexpectedly passed"; exit 1; fi
    grep -F 'Invariant NoReleaseWithoutReview is violated' "$log"
done
tlc Release.cfg > fixed.log 2>&1 || { cat fixed.log; exit 1; }
grep -F 'No error has been found' fixed.log
grep 'distinct states' fixed.log | tail -1
echo "Model evidence in $out"
