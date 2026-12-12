"""Reconcile synthetic control totals by order. Inputs cannot post or approve savings."""

from collections import Counter

from .common import allocate, unique


def _orders(data, allocated):
    rows, duplicates = unique(data.get("lines", []), "order")
    results = []
    references = Counter(row["reference"] for row in rows.values())
    if not rows:
        return results, None
    if set(rows) != set(allocated) or duplicates:
        return results, "Match each order to one allocation weight."
    if not data.get("terms"):
        return results, "Specify comparable baseline terms."
    for key, row in sorted(rows.items()):
        accepted = row["units"] - row["returned"]
        matched = all(row[k] == data[k] for k in ("currency", "period", "terms"))
        actual = row["invoice_cents"] - row["credit_cents"] + allocated[key]
        control = row.get("posted_cents")
        variance = actual - control if control is not None else None
        reason = None
        if references[row["reference"]] > 1:
            reason = "Duplicate posting reference."
        elif not matched:
            reason = "Posting currency, period or terms differ."
        elif accepted < 0 or actual < 0:
            reason = "Returns or credits exceed receipts or charges."
        elif not accepted:
            reason = "No accepted units remain after returns."
        elif variance is None:
            reason = "Order posting missing."
        elif abs(variance) > 1:
            reason = "Difference exceeds one minor unit."
        results.append(
            {
                **row,
                "accepted": accepted,
                "shared_cents": allocated[key],
                "actual_cents": actual if matched else None,
                "variance_cents": variance if matched else None,
                "difference_cents": None if reason else accepted * data["baseline_each"] - actual,
                "reason": reason,
            }
        )
    if any(row["reason"] for row in results):
        return results, "Reconcile flagged orders against the finance extract."
    for field in ("units", "returned", "invoice_cents", "credit_cents"):
        if sum(r[field] for r in rows.values()) != data[field]:
            return results, "Reconcile order totals for " + field.replace("_cents", "").replace(
                "_", " "
            ) + "."
    if data.get("expected_actual_cents") is None:
        return results, "Supply a finance control total for this period."
    if sum(row["posted_cents"] for row in rows.values()) != data["expected_actual_cents"]:
        return results, "Order postings do not reconcile to the period control total."
    return results, None


def ledger(data, *, require_baseline=True):
    charges, conflicts = unique(data.get("charges", []))
    out = {
        "simulated_benefit_cents": None,
        "realized_cents": None,
        "charge_conflicts": conflicts,
        "identified_cents": data.get("identified_cents"),
        "approved_cents": None,
        "committed_cents": data.get("committed_cents"),
        "currency": data.get("currency"),
        "period": data.get("period"),
        "allocated_cents": {},
        "order_ledger": [],
        "matched_postings": False,
    }
    if not data:
        return out

    def hold(reason):
        return {**out, "ledger_hold": reason}

    if any(c.get("currency", data.get("currency")) != data.get("currency") for c in charges.values()):
        return hold("Convert each charge to the ledger currency first.")
    if conflicts:
        return hold("Resolve conflicting charge references.")
    if data.get("disputed") or data.get("cancelled"):
        return hold("Exclude disputed or cancelled orders.")
    if data.get("comparable") is False:
        return hold("Match the baseline and invoice terms.")
    baseline = data.get("baseline_day")
    action = data.get("action_day")
    if (require_baseline or "baseline_day" in data or "action_day" in data) and (
        not data.get("baseline_ref") or baseline is None or action is None or baseline >= action
    ):
        return hold("Freeze a comparable baseline before the change.")
    fields = ("units", "returned", "baseline_each", "invoice_cents", "setup_cents", "credit_cents")
    if any(data.get(f) is None for f in fields):
        return hold("Enter receipts, returns, baseline, invoices, setup and credits.")
    good = data["units"] - data["returned"]
    if good < 0:
        raise ValueError("Returned units exceed supplied units.")
    extras = sum(c["amount"] for c in charges.values() if not c.get("included"))
    shared = data["setup_cents"] + extras
    charged = data["invoice_cents"] + shared - data["credit_cents"]
    if charged < 0:
        raise ValueError("Credits exceed total charges.")
    weights = data.get("allocation", {} if data.get("lines") else {"single order": 1})
    allocated = allocate(shared, weights)
    out.update(
        accepted=good,
        actual_cents=charged,
        allocated_cents=allocated,
        residual_cents=shared - sum(allocated.values()),
    )
    if out["residual_cents"]:
        return hold("Shared costs remain unallocated.")
    rows, problem = _orders(data, allocated)
    out["order_ledger"] = rows
    if problem:
        return hold(problem)
    if not good:
        return hold("No accepted units remain after returns.")
    if data.get("expected_actual_cents", charged) != charged:
        return hold("Ledger differs from the finance extract.")
    out["simulated_benefit_cents"] = good * data["baseline_each"] - charged
    out["matched_postings"] = bool(rows)
    return out


def needs_reconciliation(result):
    """Identify older saved reports that exposed a difference on an ineligible posting."""
    if result.get("accepted") == 0 and result.get("simulated_benefit_cents") is not None:
        return True
    rows = result.get("order_ledger", [])
    references = Counter(row["reference"] for row in rows)
    return any(
        not row.get("reason") and (not row["accepted"] or references[row["reference"]] > 1) for row in rows
    )


def posting_changes(before, after):
    """Compare posting inputs by order, independent of line order or aggregate finance controls."""
    left, left_conflicts = unique(before.get("lines", []), "order")
    right, right_conflicts = unique(after.get("lines", []), "order")
    changes = []
    for order in sorted(left.keys() | right.keys()):
        was, now = left.get(order), right.get(order)
        if order in left_conflicts or order in right_conflicts:
            changes.append({"order": order, "field": "ambiguous", "before": None, "after": None})
        elif not was or not now:
            changes.append(
                {
                    "order": order,
                    "field": "posting",
                    "before": was and was["reference"],
                    "after": now and now["reference"],
                }
            )
        else:
            old = {**was, "weight": before.get("allocation", {}).get(order)}
            new = {**now, "weight": after.get("allocation", {}).get(order)}
            for field in sorted(old.keys() | new.keys()):
                if old.get(field) != new.get(field):
                    changes.append(
                        {"order": order, "field": field, "before": old.get(field), "after": new.get(field)}
                    )
    return changes
