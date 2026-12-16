#!/usr/bin/env bash
# Consume the exact models and configurations checked by prove.sh on the runner.
set -euo pipefail
proof=$(cd "${1:?Pass the proof directory}" && pwd)
chart=${2:?Pass the absolute path to PStack statechart}
[[ $chart == /* && -x $chart ]] || { echo "Statechart must be an executable absolute path." >&2; exit 1; }
cd "$proof"
export TLA2TOOLS=${TLA2TOOLS:-"$proof/tla2tools.jar"}
echo "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88  $TLA2TOOLS" | shasum -a 256 -c -

draw() {
    local model=$1 view=$2 rule=$3 config code dest
    shift 3
    for config in "$model" "$@"; do
        code=0
        dest="$config-chart"
        "$chart" "$model.tla" --config "$config.cfg" --view "$view-view.mjs" --out "$dest" || code=$?
        if [[ "$config" == "$model" ]]; then
            if [[ $code != 0 ]] || ! grep -Fq "$rule" "$dest/report.md"; then
                echo "No proof of $rule in $config" >&2
                return 1
            fi
        elif [[ $code != 1 ]] || ! grep -Fq "## $rule breaks" "$dest/report.md"; then
            echo "$config did not produce its intended counterexample." >&2
            return 1
        fi
    done
}

draw Release release NoReleaseWithoutReview Broken CheckTerms RetireLink CheckArchive
draw NamedRelease named NamedCurrentOnly CheckIdentity CheckAgain CheckDuplicate CheckTarget CheckSlot
draw ReleaseAuthority authority IndependentAndCurrent CheckReviewer CheckIssuer CheckCurrent CheckEvidence CheckPractice CheckSeen CheckGrant CheckRoute CheckExpiry CheckBinding
draw Fabrication fabrication ExactAssemblyOnly CheckGrade CheckAssembly CheckManifest CheckBreakdown CheckAmount CheckOperations CheckFresh
