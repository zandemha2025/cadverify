#!/usr/bin/env bash
# Called by prove.sh with a fresh evidence directory and the checked TLC jar.
set -euo pipefail
out=${1:?Use scripts/enterprise/prove.sh}
jar=${2:?Pass the verified TLC jar}
cd "$(dirname "$0")"
cp Fabrication.{tla,cfg} fabrication-view.mjs "$out"
cd "$out"
fabrication_tlc() {
    java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -config "$1" Fabrication.tla
}
for guard in CheckGrade CheckAssembly CheckManifest CheckBreakdown CheckAmount CheckOperations CheckFresh; do
    sed "s/$guard = TRUE/$guard = FALSE/" Fabrication.cfg > "$guard.cfg"
    if fabrication_tlc "$guard.cfg" > "$guard.log" 2>&1; then
        echo "Control $guard unexpectedly passed" >&2
        exit 1
    fi
    grep -F 'Invariant ExactAssemblyOnly is violated' "$guard.log"
done
fabrication_tlc Fabrication.cfg > fabrication.log 2>&1 || { cat fabrication.log; exit 1; }
grep -F 'No error has been found' fabrication.log
grep -F '0 states left on queue' fabrication.log | tail -1
