# Supplier-quote holdout evidence

Commercial staging and production promotion fail closed until a real,
confidential supplier-quote holdout has been evaluated and approved. Synthetic
coupons and geometry-only archives cannot create this evidence.

## Required study

- Freeze at least 20 licensed, provenance-locked parts that were not used to
  tune the model.
- Retain independent quotes from at least three suppliers across additive, CNC,
  and injection-molding launch families.
- Include at least 10 CNC parts, five additive parts and five injection-molded parts.
  Each family requires three independent supplier groups.
- Evaluate the exact 40-character release SHA being promoted.
- Require MAPE at or below 30%, P90 absolute error at or below 50%, and median
  signed bias within ±25% for every represented process family.
- Have an accountable reviewer approve the retained corpus, quotes, results,
  licensing record, and holdout/tuning separation.

The protected summary JSON must contain exactly these fields. Replace each placeholder. Use native JSON numbers and booleans.

```json
{
  "schema": "cadverify-supplier-holdout-v2",
  "release_sha": "<40 lowercase hex>",
  "generated_at": "<UTC timestamp ending in Z>",
  "expires_at": "<UTC timestamp ending in Z>",
  "n_parts": 20,
  "n_suppliers": 3,
  "mean_abs_pct_error": 0.30,
  "p90_abs_pct_error": 0.50,
  "process_median_bias": {
    "additive": 0.0,
    "cnc": 0.0,
    "injection_molding": 0.0
  },
  "process_part_counts": {
    "additive": 5,
    "cnc": 10,
    "injection_molding": 5
  },
  "process_supplier_counts": {
    "additive": 3,
    "cnc": 3,
    "injection_molding": 3
  },
  "provenance_locked": true,
  "license_reviewed": true,
  "holdout_excluded_from_tuning": true,
  "corpus_sha256": "<64 lowercase hex>",
  "quotes_sha256": "<64 lowercase hex>",
  "results_sha256": "<64 lowercase hex>",
  "approval_sha256": "<64 lowercase hex>",
  "reviewer_id": "<accountable reviewer identifier>",
  "approval_id": "<retained approval record identifier>"
}
```

The custodian records UTC timestamps with whole seconds. Approval expires after at most 90 days.
The gate rejects approvals more than 30 days old and allows five minutes of clock skew.

The digest fields bind four inputs.

| Field | SHA-256 input |
| --- | --- |
| `corpus_sha256` | Exact frozen manifest bytes, including release, configuration, rate card, development identities and scoped predictions |
| `quotes_sha256` | Exact confidential register bytes, including declines, provenance, permissions and approval metadata |
| `results_sha256` | Canonical detailed report from the offline scorer |
| `approval_sha256` | Canonical aggregate JSON excluding only that field |

Canonical JSON uses sorted keys, ASCII escapes and no optional whitespace. The reviewer signs the complete aggregate bytes with Ed25519.
Only the reviewer controls that private key. The deployment runner uses OpenSSL 3 or newer.

## Protected environment values

| Name | Type | Value |
| --- | --- | --- |
| `CADVERIFY_SUPPLIER_HOLDOUT_EVIDENCE_B64` | Secret | Standard base64 of the reviewed `unsigned.json` bytes |
| `CADVERIFY_HOLDOUT_SIGNATURE_B64` | Secret | Standard base64 of the detached 64-byte signature |
| `CADVERIFY_HOLDOUT_REVIEWER_PUBLIC_KEY_B64` | Variable | Standard base64 of the independently pinned 32-byte public key |

Staging and production verify their protected values separately. The workflow also compares the exact SHA-256 digest of both summaries.
Operators must separate permission to change the public key from permission to supply evidence.
Legacy summaries and unsigned studies fail the commercial promotion check.
See [Run a private study](enterprise/offline-study.md) for the offline procedure.
