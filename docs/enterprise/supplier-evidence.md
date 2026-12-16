# Record a supplier price with permission

Use the [supplier API](../../backend/src/api/supplier_evidence.py) under `/api/v1/supplier-evidence` with a signed-in account. The checks below use disposable identities and invented prices. They establish workflow behavior only. No step sends email, places an order or recruits suppliers.

## Q01 and S08 · Send one approved revision to one account

1. The intended recipient opens `GET /identity`. They give the buyer the proof for the current UTC date through an approved channel. The buyer verifies the person and facility independently. The proof binds the account name and email. It cannot establish a factory's capability.
2. A buyer administrator posts `email`, `proof`, `facility_id`, `supplier_group`, `contact_label`, `verification_ref` and an explicit `expires_at` to `/contacts`. Use a timestamp with timezone within 365 days. Authorized buyers select the immutable `recipient_id` from `GET /contacts`. Revoking the contact closes access under that approval.
3. A buyer with current release authority posts `usage_id`, `usage_version`, `decision_id`, `snapshot_hash`, `recipient_id`, `facility_id`, `supplier_group`, `expires_at` and `permissions` to `/invitations`. Expiry must be within 90 days and within the contact approval. Include `preview` explicitly. Grant `zip`, `cad`, `price`, `reply` or `redistribute` only as authorized. Redistribution is a stated permission. Downloaded copies cannot be recalled.
4. The recipient opens `GET /inbox` and `GET /inbox/{id}`. The file paths are `/inbox/{id}/download.zip` and `/inbox/{id}/cad/1`. Each access checks the named account, current contact, issuer grants, usage, approvers, manifest, time and requested permission. Files get a second check after preparation. The buyer can inspect `GET /invitations/{id}/transfers`.
5. The recipient posts `line` equal to 1, `amount` as a positive per-unit decimal string, `currency`, integer `lead_days` and an `idempotency_key` to `/inbox/{id}/offers`. Include `terms` and `lead_basis` for comparison. Retry with the same key and body. A correction requires the latest offer's `previous_id` and a new key. A recipient can post a question, decline before quoting or withdraw after quoting through `/inbox/{id}/actions`. A buyer can question, answer or dispute through `/invitations/{id}/actions`. Each action needs a message and key. A dispute or withdrawal also takes `expected_offer_id` from the bid the user reviewed. Clients that omit the target can act on the first version only. On 409, refresh and review the correction. Never silently swap the target.
6. If confirmation is lost, retry with the same key and unchanged body. After a decline or withdrawal the original recipient can recover that receipt while their authority remains valid. This does not reopen the invitation or permit another message. A replacement shows the old request as superseded.
7. To stop delivery use `DELETE /invitations/{id}`. To renew or transfer to another approved revision, create a new invitation referencing the old invitation as `previous_id`. Keep the recipient, facility and group fixed. If a fresh request already exists for that contact and use, open it in **Sent requests**. A revoked request cannot replace a newer one. The old invitation closes. Prior offers stay in its history.

Legacy links remain separate. An anonymous offer has no verified supplier identity and cannot validate a prediction. A controlled source cannot leave through a legacy package. Reopening an approved cost decision closes its old share.

## Q02 and Q04 · Preview, reconcile and commit

Read `GET /schema` for the JSON receipt schema or download `GET /imports/template.csv`. Each batch has 1–250 rows. For JSON post `{"rows":[...]}` to `/imports/preview`. For CSV post raw UTF-8 bytes as `text/csv` to `/imports/csv`, up to 2,000,000 bytes. Use unique header names. Leave optional cells empty. Use a pipe between purposes, such as `comparison|planning`. Write `fx`, `charges`, `measurements` and `weldment` as JSON objects inside properly quoted CSV cells. Repeated JSON field names in those cells invalidate the batch.

| Evidence | Required meaning |
| --- | --- |
| Source | One unique reference per source line. Record its kind, document digest, permission reference, dates in YYYY-MM-DD and authorized purposes. Keep the licensed original in the buyer's approved location. If the supplier group, grade, terms, specification revision or authority is unknown, keep the line out of the study. Use `test` only for exercises. |
| Scope | Match the usage and decision, approved revision, CAD hash, material class, process, grade, quantity and site. Record drawing hash, specification revision, finish, inspection, terms and independent supplier group. The reviewer checks original records and permissions outside the app. |
| Price | Supply a positive decimal string with up to six decimal places. Choose `each` or `per_100`. Non-USD records need `fx` with positive `usd_rate`, `source` and `as_of` on the source date. A period rate must include `valid_through` and cover the source date. |
| Timing | Provide lead days and basis together. A named quote references the current `offer_id` and must match the actual source, terms, price, currency, date and lead basis. |
| Use | Choose explicit `comparison`, `planning` or `training` permissions. Evaluation permits comparison only. Keep blind holdouts outside both imports. Test records stay excluded. |

Preview persists a staging receipt, including valid row data. It creates no accepted observations. Reconcile ready, rejected, duplicate and conflicting rows. Post to `/imports/{batch_id}/commit` to recheck and import eligible rows as pending. Replaying a committed batch returns its receipt. Use a fresh reference for a changed value.

Open `GET /register`. A separate authorized reviewer posts a decision and reason to `/register/{id}/review`. Acceptance requires current evidence. Use `needs_evidence`, `disputed`, `withdrawn` or `rejected` to hold the entry. A corrected row points at the previous record in `corrects`. Expiry, lost grants, superseded offers and disagreement with the approved snapshot can exclude an accepted entry on its next read.

## Q03 and E05 · Compare like quantities

An approved `weldment_fab` request binds a retained assembly hash, lot, declared shop process, inspection and complete breakdown digest. Record each cost per assembly as a decimal string. Material, cutting, fit-up, joining, consumables and inspection cost must be positive. Declare finishing and overhead even when zero. The eight values must reconcile to the amount. Geometry alone cannot verify fabrication costs.

For a named bid, read the grade, process, revision and quantity from the recipient copy. In the offer's `scope`, include that process, revision and quantity, a `valid_until` date and a `fabrication` object. Set `fabrication.manifest_sha256` to the invitation digest. Use `fabrication.breakdown` for the supplier's `material`, `cutting`, `fit_up`, `joining`, `consumables`, `finishing`, `inspection_cost` and `overhead`. Enter only separate lot charges in `scope.charges`. Unconfirmed charges keep the offer out of the ranking.

If the request lacks a grade, ask the buyer for a replacement. Earlier offers stay in the history. For a current offer, **Record this bid** copies the supplier's exact costs into the receipt. Changing two operations by equal and opposite amounts still requires a supplier correction. See the [named assembly example](weldment-verification.md).

`GET /report` is a private check. It distinguishes quote, order, receipt, invoice and actual amounts and shows quoted, ordered, received, invoiced and accepted quantities. Receipt, invoice and actual rows require accepted units within the approved lot. A recorded receipt count must match the receipt line's lot. Review a partial or extra shipment separately. The recurring figure scales the original unit price by the lot and divides by accepted units when available. The all-in figure adds setup, tooling, freight, tax, inspection and the order minimum once per lot only when all six values exist. Keep separate charges out of the recurring amount.

Inspect signed bias, median and tail errors, interval coverage and counts by process family, supplier group, month and split. Missing predictions stay missing. An observed quantity of zero contributes no relative error. A difference between counts needs reconciliation. These records cannot establish independent supplier accuracy or savings. Q05 requires the [offline study](offline-study.md). See [cost and calibration limits](calculation-coverage.md).

Run the [signed-in examples](../../backend/tests/test_supplier_evidence_pg.py) against disposable PostgreSQL at schema head from the repository root.

```sh
(cd backend && PYTHONPATH=. python -m pytest -q tests/test_supplier_evidence_pg.py tests/test_rfq_release_pg.py tests/test_supplier_links_pg.py tests/test_supplier_study.py tests/test_supplier_holdout_gate.py)
```
