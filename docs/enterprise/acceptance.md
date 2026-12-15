# Decide whether to accept customer data

Use this worksheet when a pilot owner asks to bring real files into an environment. The worksheet stays on **hold**. It records open questions and prepares a review of one release. It cannot enable uploads, invite a supplier, authorize work or deploy anything.

## Start without a supplier or a budget

Open the generated HTML file in a browser. It works offline. You can start without supplier contacts or prices. Leave costs **unpriced** if the buyer has supplied no figure. Use invented names and synthetic data only for practice. Choose **Local simulation** for a rehearsal. Do not enter client drawings, secrets, free-form customer records or private signing keys.

1. In **Scope**, name the proposed use and the operations to exclude. Identify who can stop it and who owns deletion. Use **Next gap** to find the next unanswered question.
2. In **Evidence**, expand a row to see who might have the record and what to request. For example, **S08** suggests asking the buyer’s procurement lead for a redacted review showing what a supplier could open before and after revocation.
3. Leave the row open if you cannot verify the source. When you have the record, select its source and fill in the details. Enter only a redacted filename, such as `retention-review.pdf`. The page reads no attachment. A complete row says **Awaiting file check**. Simulations and plans stay open.
4. In **Exceptions**, list what is missing and who can resolve it. Under **Handoff**, use **Print open items** for the meeting.
5. Use **Save editable copy** before closing the tab. Reopen the downloaded HTML to continue. Use **Export draft JSON** for the preparation step. The suggestions stay in the worksheet and never become draft answers or printed open items. Store both files privately, outside the source repository. Delete unused downloads according to your retention policy.

This is a useful stopping point if no one can supply the evidence. Rehearse with synthetic inputs and keep customer connections off. No paid sandbox is needed.

## Generate a new worksheet or restore a draft

Run these commands from the repository root with the backend Python environment installed. Replace `private` with a new private directory outside the checkout. Every output path must be unused.

```sh
python="$PWD/backend/.venv/bin/python"
private="$(mktemp -d)"
"$python" scripts/enterprise/acceptance.py worksheet "$private/review.html"
printf '%s\n' "$private/review.html"
```

After exporting the draft, put a copy at `$private/draft.json`. To open its answers in a fresh page, run the following command.

```sh
"$python" scripts/enterprise/acceptance.py worksheet "$private/continued.html" \
  --resume "$private/draft.json"
```

## Prepare one frozen review

Proceed only when the responsible owners can supply all of the following.

- Obtain the exact requested scope independently from the buyer. Store it in `request.json` as a flat object with the 27 keys in [SCOPE](../../scripts/enterprise/release_policy.py). Do not generate it by copying the worksheet. The target revision is a full lowercase commit hash. The start and end times use timezone-aware ISO timestamps.
- Put the redacted supporting files in `files/`. Each of the 19 entries needs a real measurement or provider statement, the exact environment, an owner, observation and renewal times and known limitations. The review rejects simulation files and CI receipts marked `authority: false`, including the combined work-package report.
- Set `PINNED_REVIEWERS` to a trusted file controlled separately from the packet. Map `founder`, `buyer_security` and `counsel` to distinct named reviewers and public keys as described in the [operations guide](../operations/enterprise-rehearsal.md#review-customer-data-acceptance). The preparer should have no private keys.

```sh
"$python" scripts/enterprise/acceptance.py prepare \
  "$private/draft.json" "$private/files" "$private/review-01" \
  --request "$private/request.json" --trust "$PINNED_REVIEWERS"
```

On a missing or mismatched input, the command reports the affected fields and creates no packet. A successful preparation still reports **hold**. Review the exact `packet.json`, the files in `objects/` named by their SHA-256 digests and all three role-specific files in `messages/`. A digest protects file identity. Each reviewer must still check what the file proves.

Each reviewer signs the raw bytes of their own message using Ed25519 in their approved signing system. Reformatting JSON or appending a newline changes the signed message. Obtain a hex signature for each role in `signatures.json`, keyed by the three role names.

```sh
"$python" scripts/enterprise/release_policy.py assess \
  --packet "$private/review-01/packet.json" --objects "$private/review-01/objects" \
  --request "$private/request.json" --trust "$PINNED_REVIEWERS" \
  --signatures "$private/signatures.json"
```

Any failure keeps the request on hold. Check `request:tenant` against the buyer's request, `evidence:S05` against the redacted retention record and `approval:counsel` against the exact message and trusted reviewer. A change in scope, evidence, release or reviewer requires a new folder and fresh approvals. An eligible result proceeds to the [separate release review](../PRODUCTION_ACCEPTANCE_CONTRACT.md#enterprise-pilot-review). Reassess at the earliest renewal or scope expiry.

## Reproduce the checks

Run the Python tests from the repository root.

```sh
"$python" -m unittest discover -s scripts/enterprise -p 'test_acceptance.py'
"$python" -m unittest discover -s scripts/enterprise -p 'test_release_policy.py'
```

Run the browser exercise on a disposable GitHub runner with Chromium installed for the frontend. It uses a new directory and synthetic answers. Check the supplier request at 320, 390 and 1280 pixels. The exercise verifies that all 19 suggestions survive reopening the editable copy and resuming the exported draft. It also checks Unicode, invalid and expired dates, printed open items, native 200% zoom and zero outbound requests.

```sh
PYTHON="$python" node scripts/enterprise/acceptance-browser.mjs "$private/browser"
```

The tests generate short-lived signing keys in memory. They demonstrate the protocol on fixtures. Independent reviewers and real evidence remain external.
