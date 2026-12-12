# Run a private supplier study

If you have no authorized bids, start with the [synthetic dimensional study](evidence.md#run-a-dimensional-study-without-supplier-files). It tests geometry and blind scoring. It provides no evidence about supplier prices.

Keep the CAD, drawings, original bids and signed permissions in the buyer's approved location. Use a study directory outside the checkout.
Only the [signed aggregate and public key](../SUPPLIER_HOLDOUT_EVIDENCE.md) belong in the protected deployment environment.

## Freeze the prediction set

1. Agree on the processes, lot, terms and recurring USD price per accepted unit before opening bids. Assign one stable alias per independent supplier group.
2. From the repository root, activate the backend environment. Set `STUDY` to an absolute private directory. Export the JSON schemas.

```sh
export PYTHONPATH="$PWD/backend"
python backend/scripts/supplier_study.py schema > "$STUDY/schemas.json"
```

3. The author prepares `manifest.json`. Include the development identities and one prediction or explicit decline per held-out group. Keep prices as decimal strings. Record the exact release SHA in `RELEASE`.
4. The custodian freezes the original bytes. Retain the printed digest and freeze time independently before revealing any supplier values.

```sh
python backend/scripts/supplier_study.py freeze "$STUDY/manifest.json" > "$STUDY/frozen.json"
```

5. Record the independent digest in `FROZEN`. Match each bid to its printed scope digest, in prediction order. Keep one comparable offer or decline per independent supplier group and scope. Preserve the source line and document digest.
6. A separate reviewer checks licenses, controlled revisions, accepted quantities, terms, supplier group independence and separation from development. Follow the register schema for `bids.json`. The shortest permission limits the approval expiry.

## Recompute and sign

Run the following command in an environment with access to the approved files. Use a new output directory for each run.

```sh
python backend/scripts/supplier_study.py score "$STUDY/manifest.json" "$STUDY/bids.json" "$STUDY/run" \
	--frozen-sha256 "$FROZEN" --release "$RELEASE"
```

If the numerical gate fails, keep the local report and stop. Review exclusions, interval coverage, omitted suppliers and the part-level bootstrap range. Reject a study that hides failed predictions.
A passing score produces `unsigned.json`. The reviewer repeats the calculation independently and compares the bytes before signing.

The next commands assume the reviewer has a protected Ed25519 signing key in `REVIEWER_KEY` and an independently pinned raw public key in `REVIEWER_PUBLIC`.

```sh
openssl pkeyutl -sign -rawin -inkey "$REVIEWER_KEY" -in "$STUDY/run/unsigned.json" -out "$STUDY/run/approval.sig"
python backend/scripts/supplier_study.py verify "$STUDY/manifest.json" "$STUDY/bids.json" "$STUDY/run" \
	--frozen-sha256 "$FROZEN" --release "$RELEASE" \
	--public-key "$REVIEWER_PUBLIC" --signature "$STUDY/run/approval.sig"
```

The verifier recomputes the report and aggregate, checks their exact bytes and verifies the signature. A signature identifies the approving key.
The reviewer must still confirm that supplier identities and permissions are genuine.
The [synthetic tests](../../backend/tests/test_supplier_study.py) exercise the tool without customer evidence. They provide no supplier accuracy claim.
