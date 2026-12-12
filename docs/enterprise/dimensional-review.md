# Review two synthetic drawings offline

One coordinator runs the importer. Reviewers A and B work separately. A third reviewer resolves disagreements. Use only the two bundled drawings, invented aliases and disposable keys.

## Run your command again whenever a file arrives

Use separate local accounts or machines with the same checkout and backend Python 3.12 environment. Everyone runs their own line from the repository root before exchanging files. You can close the terminal between steps.

| Your role | Your command |
| --- | --- |
| Coordinator | `backend/.venv/bin/python scripts/enterprise/dimensional_review.py coordinator ~/desk-review` |
| Reviewer A | `backend/.venv/bin/python scripts/enterprise/dimensional_review.py a ~/desk-review` |
| Reviewer B | `backend/.venv/bin/python scripts/enterprise/dimensional_review.py b ~/desk-review` |
| Adjudicator | `backend/.venv/bin/python scripts/enterprise/dimensional_review.py adjudicator ~/desk-review` |

The command creates a private `desk-review` folder in your home directory. Choose a new folder name for every exercise. Keep all files in place. Copy only the named files from your `send` folder to the recipient's `receive` folder through a private offline handoff. Never share a whole folder.

## Exchange the files in order

1. **All three reviewers** choose different aliases and enter an expiry date. Give the coordinator your public file, `a.json`, `b.json` or `adjudicator.json`. Keep the unencrypted `mine/private.key` to yourself.
2. **The coordinator** confirms who controls each key and runs the same command. It imports the two examples and freezes the predictions. **Record the printed SHA-256 separately before sharing anything.** It appears once. Keep `frozen.json` private. Give only `packet.json` to A and B, separately. Keep test results and other answers out of their review.
3. **A and B** inspect each coordinate sheet and its fit criterion. Choose `eligible`, `blocked` or `abstained`. Explain your decision and record any uncertainty or exception. Return only `a-signed.json` or `b-signed.json` to the coordinator.
4. **The coordinator** checks the returns by running the command again. If prompted for the SHA-256, skip to step 6. If the command asks for a resolution, give the adjudicator `packet.json` and `disputes.json`.
5. **The adjudicator** reviews each disputed drawing and both signed explanations. Return only `resolution.json`. The signature binds each decision to the original pair of answers.
6. **The coordinator** enters the SHA-256 from the separate record when prompted. Read the summary and keep `result.json` with the original evidence. If the record is lost, start a new exercise with fresh keys.

## Interpret the result

| Exit | Meaning |
| --- | --- |
| 0 | The current step completed. If the command asks for files, the review is pending. Only a saved report gives a score. |
| 1 | The report says `hold`. An uncertainty, exception or abstention keeps the study on hold even if both predictions match. |
| 2 | The step stopped. Check the original files and rerun your command. An interrupted vote restarts before signing. |

A `fixture_pass` covers only these drawings. Signatures cannot establish who reviewed them or whether they worked independently. Every score keeps `qualified` and `independent_human_review_verified` false.
