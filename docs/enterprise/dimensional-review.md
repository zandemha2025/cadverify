# Review two synthetic drawings offline

One coordinator runs the importer. Two people inspect the drawings separately. A third person resolves disagreements. Use only the bundled synthetic designs and disposable keys. No customer files, service accounts or network connection are needed.

## Set up a private folder

Each person runs these commands from the repository root with the same checkout and backend Python 3.12 environment. Keep the terminal open. Each person has a different `work` folder.

```sh
work=$(mktemp -d /tmp/scalecad-review.XXXXXX)
python_bin=${PYTHON:-backend/.venv/bin/python}
tool=scripts/enterprise/blind_review.py
printf '%s\n' "$work"
```

## Register the three reviewers

Each reviewer, including the adjudicator, chooses a different alias and an expiry date. Replace the example values.

```sh
"$python_bin" "$tool" enroll "$work/mine" oak 2027-12-31
```

Give the coordinator only `mine/public.json`. Keep `mine/private.key` in your private folder. This unencrypted key is for one exercise only. The tool creates it with owner-only permissions. Never use a company key or send the whole folder.

## Freeze the measurements

The coordinator saves the three public files as `a.json`, `b.json` and `adjudicator.json` in the coordinator's folder. Confirm who controls each key. Run the following commands before collecting any answers.

```sh
PYTHONPATH=backend PARSE_POOL_WORKERS=1 "$python_bin" scripts/enterprise/reference_corpus.py \
	--family limits > "$work/limits.json"
anchor=$("$python_bin" "$tool" prepare-limits "$work/limits.json" "$work/batch" \
	--a "$work/a.json" --b "$work/b.json" --adjudicator "$work/adjudicator.json")
printf '%s\n' "$anchor"
```

Stop if either command fails. Record the printed SHA-256 separately. Keep `batch/frozen.json` private. Give each initial reviewer only `batch/packet.json`. Keep the predictions, parser report, examples and other ballots out of the review.

## Record independent decisions

Each initial reviewer saves the packet as `packet.json` in their own folder. Inspect each coordinate sheet and the stated fit criterion. Choose `eligible`, `blocked` or `abstained`. Explain your decision. Record uncertainties and exceptions separately. Leave those fields blank when none apply.

```sh
"$python_bin" "$tool" vote "$work/packet.json" "$work/mine" "$work/ballot.json"
```

Return only `ballot.json` to the coordinator. The coordinator saves the files as `a-signed.json` and `b-signed.json`. Do not edit a signed file. Use a fresh output name if you need to repeat a step.

## Resolve differences

The coordinator checks both signatures and exports only disagreements.

```sh
"$python_bin" "$tool" disputes "$work/batch/packet.json" \
	"$work/a-signed.json" "$work/b-signed.json" > "$work/disputes.json"
cat "$work/disputes.json"
```

If the command fails, stop. If the output is `[]`, skip adjudication. Otherwise give the adjudicator `packet.json` and `disputes.json`. The adjudicator saves both files in their own folder and runs this command.

```sh
"$python_bin" "$tool" vote "$work/packet.json" "$work/mine" "$work/resolution.json" \
	--disputes "$work/disputes.json"
```

Inspect each disputed drawing and the two explanations. Return only `resolution.json`. The signature binds the resolution to both original ballots.

## Score the frozen study

The coordinator checks `anchor` against the separate record. If there was a disagreement, save the returned file as `resolution.json` in the coordinator's folder. Start each study with a fresh folder to keep old ballots out of the score.

```sh
(
	set -- "$work/a-signed.json" "$work/b-signed.json"
	if [ -f "$work/resolution.json" ]; then
		set -- "$@" "$work/resolution.json"
	fi
	"$python_bin" "$tool" score "$work/batch/frozen.json" "$@" \
		--expected-sha256 "$anchor" > "$work/result.json"
)
cat "$work/result.json"
```

A valid report has either `fixture_pass` or `hold`. A hold exits with status 1. Check missing votes, disagreements, exceptions and uncertainty. A refusal without a report means the input failed verification. Retain the original files for diagnosis.

The program checks signatures. The coordinator must still establish who reviewed the drawings and whether they worked independently. Every score leaves `qualified` and `independent_human_review_verified` false.
