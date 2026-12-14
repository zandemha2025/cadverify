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
model_dir=$PWD
cp Release.tla Release.cfg release-view.mjs NamedRelease.tla NamedRelease.cfg named-view.mjs ReleaseAuthority.{tla,cfg} authority-view.mjs "$out"
cd "$out"
sed 's/EnforceReview = TRUE/EnforceReview = FALSE/' Release.cfg > Broken.cfg
tlc() {
    java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -config "$1" Release.tla
}
if tlc Broken.cfg > broken.log 2>&1; then echo "Control unexpectedly passed"; exit 1; fi
grep -F 'Invariant NoReleaseWithoutReview is violated' broken.log
sed 's/RetireLink = TRUE/RetireLink = FALSE/' Release.cfg > RetireLink.cfg
if tlc RetireLink.cfg > RetireLink.log 2>&1; then echo "Rollback control unexpectedly passed"; exit 1; fi
grep -F 'Invariant NoReleaseWithoutReview is violated' RetireLink.log
sed 's/CheckArchive = TRUE/CheckArchive = FALSE/' Release.cfg > CheckArchive.cfg
if tlc CheckArchive.cfg > CheckArchive.log 2>&1; then echo "Archive control unexpectedly passed"; exit 1; fi
grep -F 'Invariant NoReleaseWithoutReview is violated' CheckArchive.log
tlc Release.cfg > fixed.log 2>&1 || { cat fixed.log; exit 1; }
grep -F 'No error has been found' fixed.log
grep 'distinct states' fixed.log | tail -1
named_tlc() {
    java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -config "$1" NamedRelease.tla
}
for guard in CheckIdentity CheckAgain CheckDuplicate CheckTarget CheckSlot; do
    sed "s/$guard = TRUE/$guard = FALSE/" NamedRelease.cfg > "$guard.cfg"
    if named_tlc "$guard.cfg" > "$guard.log" 2>&1; then echo "Control $guard unexpectedly passed"; exit 1; fi
    grep -F 'Invariant NamedCurrentOnly is violated' "$guard.log"
done
named_tlc NamedRelease.cfg > named.log 2>&1 || { cat named.log; exit 1; }
grep -F 'No error has been found' named.log
grep 'distinct states' named.log | tail -1
authority_tlc() {
    java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -config "$1" ReleaseAuthority.tla
}
for guard in CheckReviewer CheckIssuer CheckCurrent CheckEvidence CheckPractice CheckSeen CheckGrant CheckRoute CheckExpiry CheckBinding; do
    sed "s/$guard = TRUE/$guard = FALSE/" ReleaseAuthority.cfg > "$guard.cfg"
    if authority_tlc "$guard.cfg" > "$guard.log" 2>&1; then echo "Control $guard unexpectedly passed"; exit 1; fi
    grep -F 'Invariant IndependentAndCurrent is violated' "$guard.log"
done
authority_tlc ReleaseAuthority.cfg > authority.log 2>&1 || { cat authority.log; exit 1; }
grep -F 'No error has been found' authority.log
grep 'distinct states' authority.log | tail -1
"$model_dir/prove-fabrication.sh" "$out" "$jar"
echo "Model evidence in $out"
