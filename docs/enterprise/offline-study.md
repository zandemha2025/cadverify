# Compare prices offline

## Practice without supplier data

No quotes yet? Run this command from the repository root with Python 3.11 or later. Choose a new folder. The [exercise](../../scripts/enterprise/price_study.py) needs no login, supplier contacts, database, paid data or package installation.

```sh
python3 -I -S scripts/enterprise/price_study.py "$HOME/ScaleCAD-price-practice"
```

Double-click **simulation.html** in that folder or open the printed local link. The entire exercise runs in the browser from that file. Use **Reset exercise** to start over. A bookmark restores the selected prediction, replies, part, view and filter while the file remains at the same path.

**Simulation only.** All four parts, prices, bid groups and predictions are fictional. The page cannot import data, fit a model, contact a supplier or issue an approval. Its results establish nothing about real supplier prices, model accuracy or savings. For a separate geometry exercise, see the [synthetic dimensional study](evidence.md#run-a-dimensional-study-without-supplier-files).

### Try these comparisons

| Action | Expected result |
| --- | --- |
| Open **Sleeve** with both replies. | A offers $10 each. B offers $120 for the ten-unit lot, or $12 each. The median is $11. The original $11 prediction has zero error. |
| Switch **Show bid amounts** to **All-in per unit** and expand **Inspect lot charges for A**. | Add $20 setup, $5 freight and $5 inspection once to the $100 lot. The result is $13 each. The recurring median stays $11. |
| Turn on **Only excluded bids**. | C needs a dated exchange rate, D quotes 100 units instead of ten, and E combines setup with the lot. None supplies a comparable recurring price. Clear the filter to see all replies. |
| Inspect **Clip**, **Cap** and **Guide**. | The clip costs $500 per hundred, or $250 for 50. Missing inspection keeps its all-in cost unknown. The cap adds $500 tooling once over 100 units. The guide shows a missing response and a declined bid separately. |
| Change **Sleeve prediction** to **$8 · Lower** and leave **Only B · lot**. | The $12 target gives a −33.3% signed error. Mean absolute percentage error changes from 16.7% to 27.8%. This comparison happens after seeing the fictional bids. The original exercise remains available. |
| Choose **Neither A nor B**. | Two of four parts have a score. A missing reply contributes no price or error. The missing part stays in the planned count. Open the last section to see what removing a whole group would change. |

### Replay the exercise

```sh
python3 -I -S scripts/enterprise/price_study.py "$HOME/ScaleCAD-price-practice" --verify
```

This recomputes all 16 combinations with the [same numerical functions](../../backend/src/supplier_math.py) as the private study and compares the entire HTML file byte for byte. It prints the file SHA-256. A mismatch leaves the file untouched. Keep the old folder and choose a new one after code changes. A match only proves the file can be reproduced by that copy of the code.

For engineering checks run `python3 -m unittest discover -s scripts/enterprise -p test_price_study.py`. With the frontend dependencies and Playwright Chromium installed, run `node scripts/enterprise/price_study_browser.mjs "$HOME/ScaleCAD-price-browser-proof"` using a new output folder. The browser checks the local file offline and uses the same bytes on an intercepted loopback origin for the separate native zoom check.

## Run a private study with licensed bids

Use the following steps only for a distinct, approved study with actual bids. No practice output belongs in the manifest, bid register or commercial gate.

Keep CAD, drawings, original bids and permissions in the buyer's approved location. Use a directory outside the checkout. Keep the [aggregate, detached signature and pinned public key](../SUPPLIER_HOLDOUT_EVIDENCE.md) in the protected deployment environment.

### Freeze the prediction set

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

### Recompute and sign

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
