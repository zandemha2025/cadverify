"""Synthetic paired-fixture decisions. Quantities represent accepted pairs, not individual pieces."""

from collections import defaultdict

from .common import allocate, blocker, unique
from .family import demand, process_gaps, ramp
from .schedule import schedule


def _facility(site):
    if not site or site.get("site") != site.get("qualified_site") or site.get("scope") != "fixture":
        return "unknown"
    if site.get("status") in {"denied", "revoked", "suspended"}:
        return "denied"
    if site.get("status") != "active" or site.get("expires") is None:
        return "unknown"
    days = [site[k] for k in ("order_day", "transfer_day", "run_day") if k in site]
    if any(end <= start for start, end in site.get("suspensions", [])):
        raise ValueError("A suspension must have a positive duration.")
    if days != sorted(days) or days[0] < site.get("effective_day", 0):
        return "unknown"
    if site["expires"] < days[-1]:
        return "expired"
    if any(start <= day < end for start, end in site.get("suspensions", []) for day in days):
        return "denied"
    if (
        site.get("role") == "finished_goods"
        or site.get("role") == "prototype"
        and "production" in site.get("permissions", ())
    ):
        return "denied"
    if "external_id" in site and any(not site.get(k) for k in ("entity", "reviewer", "evidence_digest")):
        return "unknown"
    if any(site.get(f"qualified_{k}") != site.get(k) for k in ("market", "line", "process")):
        return "unknown"
    return "review"


def _cycle_ledger(tool, run_day):
    entries, conflicts = unique(tool.get("events", []))
    left = tool["rated"] - tool["counter"]
    available = True
    transit = False
    spent = restored = 0
    future = []
    for key, item in sorted(entries.items(), key=lambda p: (p[1]["day"], p[0])):
        if item["day"] > run_day:
            future.append(key)
            continue
        action = item["kind"]
        if action in {"scrap", "test", "run"}:
            spent += item["cycles"]
            left -= item["cycles"]
            if left < 0 or transit or not available:
                conflicts.append(key)
        elif action == "service":
            if item.get("record") and available and not transit and left + item["cycles"] <= tool["rated"]:
                restored += item["cycles"]
                left += item["cycles"]
            else:
                conflicts.append(key)
        elif action == "retire":
            available = False
        elif action == "send":
            if transit:
                conflicts.append(key)
            transit = True
        elif action in {"receive", "return"}:
            if not transit:
                conflicts.append(key)
            transit = False
    reservations, disputed = unique(tool.get("reservations", []))
    conflicts.extend(disputed)
    bookings = sorted(reservations.values(), key=lambda x: x["start"])
    end = 0
    for b in bookings:
        if b["start"] < end or b["end"] <= b["start"]:
            conflicts.append(b["id"])
        end = max(end, b["end"])
    free = left - tool["reserved"] - sum(b["cycles"] for b in bookings)
    if free < 0:
        conflicts.append("over-reserved")
    rating_only = max(0, free - restored)
    return {
        "replacement_promise": None,
        "cycle_sensitivity": {
            "rating_only": rating_only if available and not transit else 0,
            "with_service": max(0, free) if available and not transit else 0,
        },
        "available_cycles": max(0, free) if available and not transit else 0,
        "cycle_conflicts": conflicts,
        "retired": not available,
        "in_transit": transit,
        "cycles_spent": spent,
        "cycles_restored": restored,
        "future_events": future,
        "remaining_book_cents": tool.get("remaining_book_cents"),
        "sunk_cents": tool.get("sunk_cents"),
    }


def _uses(case, tool):
    records, conflicts = unique(case.get("uses", []))
    groups = defaultdict(set)
    changed = []
    transfer = case.get("transfer", {})
    fixture = transfer.get("fixture") or tool.get("fixture")
    for use in records.values():
        ident = tuple(
            use.get(k)
            for k in (
                "style",
                "season",
                "size_system",
                "size",
                "width",
                "market",
                "colorway",
                "component",
                "intent",
                "revision",
                "fixture",
            )
        )
        if use.get("match", "id") != "id" or (
            "approved_fixtures" in use and tool["revision"] not in use["approved_fixtures"]
        ):
            conflicts.append(use["id"])
        if use["side"] in groups[ident]:
            conflicts.append(use["id"])
        groups[ident].add(use["side"])
        if (not fixture or fixture == use["fixture"]) and (
            use.get("fixture_revision", use["revision"]) != tool["revision"]
            or transfer.get("insert", tool["revision"]) != tool["revision"]
            or transfer.get("insert") != transfer.get("reviewed_insert")
        ):
            changed.append(use["id"])
        if use["unit"] != "pair" and use.get("pieces_per_pair") != 2:
            conflicts.append(use["id"])
    paired = (
        set(tool.get("enabled_sides", [])) == {"L", "R"}
        and bool(groups)
        and all(sides == {"L", "R"} for sides in groups.values())
        and set(case["accepted_pairs"]).issubset({r["size"] for r in records.values()})
    )
    matched = {size: min(row["left"], row["right"]) for size, row in case.get("pieces", {}).items()}
    paired = paired and all(matched.get(k, 0 if matched else q) >= q for k, q in case["accepted_pairs"].items())
    return {
        "use_count": len(records),
        "conflicts": len(conflicts),
        "conflict_ids": conflicts,
        "pairs_possible": paired,
        "affected_uses": sorted(changed),
        "matched_pairs": matched,
    }


def _chemistry(case, site):
    scope = case.get("applicability", {})
    required = set(scope.get("required", ()))
    missing = []
    for name in sorted(required):
        candidates = [
            r
            for r in case.get("evidence", [])
            if r["list"] == name
            and r["site"] == site.get("site")
            and all(
                r.get(k) == scope[k]
                for k in ("lot", "edition", "formulation", "market", "colorant", "operation")
                if k in scope
            )
        ]
        scoped = any(scope.get(k) for k in ("formulation", "colorant", "operation")) or any(
            "applies_to" in row for row in candidates
        )
        coverage_gap = False
        if scoped:
            valid = [
                row
                for row in candidates
                if all(row.get(k) for k in ("issuer", "method", "reviewer", "applies_to"))
            ]
            covered = {key for row in valid for key in row["applies_to"]}
            required_uses = {row["id"] for row in case["uses"]}
            coverage_gap = required_uses != covered or any(
                scope.get("market") and row["market"] != scope["market"] for row in case["uses"]
            )
        if (
            not candidates
            or coverage_gap
            or any(
                r["result"] != "pass"
                or not r.get("reviewed")
                or r["expires"] < site["run_day"]
                or r.get("review_day", 0) > site["run_day"]
                for r in candidates
            )
        ):
            missing.append(name)
    for name in {"RSL", "MRSL"} - required:
        if not (scope.get("exemptions", {}).get(name) or {}).get("reason"):
            missing.append(name)
    return sorted(missing)


def _transfer(data, site, tool):
    if (
        not data
        or data.get("insert") != data.get("reviewed_insert")
        or data.get("first_article") != "pass"
        or not data.get("received")
        or data.get("to") != site.get("site")
        or data.get("state", "received") != "received"
        or data.get("unresolved")
        or tool["retired"]
        or tool["in_transit"]
    ):
        return False
    if "receipts" in data:
        receipts, conflicts = unique(data["receipts"])
        if (
            conflicts
            or len(receipts) != 1
            or not data.get("authorized_by")
            or not data.get("inspection_plan")
        ):
            return False
        receipt = next(iter(receipts.values()))
        if receipt["site"] != site["site"] or receipt["day"] != data.get("received_day"):
            return False
    if "inspection" in data and data["inspection"] != "pass":
        return False
    dates = [
        data[key]
        for key in ("packing_day", "departed_day", "received_day", "installed_day")
        if data.get(key) is not None
    ]
    if dates != sorted(dates) or (dates and dates[-1] > site["run_day"]):
        return False
    sample, production = data.get("sample", {}), data.get("production", {})
    return sample == production or bool(data.get("change_reason") and data.get("change_reviewed"))


def _bid(bid, site, quantity, revision, case):
    if not bid or bid.get("amount_cents") is None:
        return None
    day = site["run_day"]
    if (
        bid.get("valid_until", day) < day
        or ("route" in bid and bid["route"] != case.get("process"))
        or ("uses" in bid and set(bid["uses"]) != {row["id"] for row in case["uses"]})
        or (bid.get("min_quantity") is not None and quantity < bid["min_quantity"])
        or (bid.get("max_quantity") is not None and quantity > bid["max_quantity"])
        or bid.get("quantity", quantity) != quantity
        or bid.get("unit", "pair") != "pair"
        or bid.get("site", site["site"]) != site["site"]
        or bid.get("revision", revision) != revision
    ):
        return None
    extras = [value for key, value in bid.get("costs", {}).items() if key not in bid.get("included", ())]
    if None in extras:
        return None
    total = bid["amount_cents"] + sum(extras)
    if bid["currency"] == bid["reporting_currency"]:
        return total
    rate = bid.get("fx")
    if not rate or rate["day"] > day or rate["valid_until"] < day:
        return None
    return (total * rate["numerator"] + rate["denominator"] // 2) // rate["denominator"]


def _actuals(case, revision, site, total, estimate):
    rows, conflicts = unique(case.get("invoices", []))
    uses = {row["id"] for row in case.get("uses", [])} if rows else set()
    accepted = []
    excluded = []
    for key, row in sorted(rows.items()):
        reason = None
        if key in conflicts:
            reason = "conflicting duplicate"
        elif row["revision"] != revision:
            reason = "revision differs"
        elif row.get("cancelled") or row.get("disputed"):
            reason = "cancelled" if row.get("cancelled") else "disputed"
        elif (
            row.get("site", site) != site
            or row.get("fixture", case["tool"]["serial"]) != case["tool"]["serial"]
        ):
            reason = "facility or fixture differs"
        elif row.get("use_id") and row["use_id"] not in uses:
            reason = "unknown use"
        elif row.get("received") is not None and row["received"] < row.get("shipped", 0):
            reason = "receipt precedes shipment"
        elif row.get("currency", "USD") != "USD":
            reason = "currency differs"
        elif row.get("order", case.get("order")) != case.get("order"):
            reason = "order differs"
        if reason:
            excluded.append({"id": key, "reason": reason})
        else:
            accepted.append(row)
    amount = sum(row["cents"] for row in accepted) if accepted else None
    units = (
        sum(row["accepted"] for row in accepted)
        if accepted and all("accepted" in row for row in accepted)
        else None
    )
    return {
        "matched_count": len(accepted),
        "excluded_invoices": excluded,
        "duplicate_invoices": len(case.get("invoices", [])) - len(rows),
        "excluded_count": len(rows) - len(accepted),
        "invoice_conflicts": conflicts,
        "invoice_cents": amount,
        "target_gap_cents": amount - total * case["target_cents_per_pair"]
        if units == total and amount is not None
        else None,
        "rejected_pieces": {
            side: sum(row.get("rejected_" + key, 0) for row in accepted)
            for side, key in (("L", "left"), ("R", "right"))
        },
        "rework_minutes": sum(row.get("rework_min", 0) for row in accepted),
        "downtime_minutes": sum(row.get("downtime_min", 0) for row in accepted),
        "late_starts": sum(
            row["actual_start"] > row["scheduled_start"]
            for row in accepted
            if row.get("actual_start") is not None and row.get("scheduled_start") is not None
        ),
        "accepted_actual": units,
        "error_each_cents": (amount - estimate) / total if units == total and estimate is not None else None,
        "late_shipments": sum(r["shipped"] > r["due"] for r in accepted if "shipped" in r and "due" in r),
        "discarded_cycles": sum(r.get("scrap", 0) for r in accepted),
        "validation_samples": 0,
        "realized_cents": None,
    }


def _option_schedule(case, starts, option, unavailable):
    calendar = case.get("calendar")
    if not calendar:
        return None
    if unavailable:
        calendar = {**calendar, "calendars": {**calendar["calendars"], calendar["tool"]: []}}
    tasks = []
    for size, quantity in sorted(starts.items()):
        tasks.append(
            {
                "id": size,
                "resources": calendar["resources"],
                "units": quantity,
                "ready": calendar["ready"],
                "after": [tasks[-1]["id"]] if tasks else [],
                "material_ready": calendar.get("material_ready", 0),
                "skills": calendar.get("required_skills", {}),
                "due": calendar["due"],
                "setup_min": case["setup_min_per_size"] + (option["stop_min"] if not tasks else 0),
                "minutes_per_unit": case["minutes_per_start"],
                "batch_size": calendar.get("batch_size", quantity),
                "minutes": 1,
                "transfer_min": calendar.get("transfer_min", 0),
            }
        )
    reservations = [
        {"resource": calendar["tool"], "start": b["start"], "end": b["end"]}
        for b in unique(case["tool"].get("reservations", ()))[0].values()
    ]
    return schedule({**calendar, "jobs": tasks, "commitments": [*calendar.get("commitments", ()), *reservations]})


def tooling(case: dict) -> dict:
    review = case.get("process", "inspection_fixture") != "inspection_fixture" or bool(case.get("process_trial"))
    rate = case["paired_yield_percent"]
    if rate is None:
        if review:
            return {
                "plan": "hold",
                "missing": "paired yield",
                "process_review": True,
                "process_gaps": process_gaps(case),
            }
        return {"plan": "hold", "missing": "paired yield"}
    if type(rate) is not int or not 1 <= rate <= 100:
        raise ValueError("Paired yield must be a whole percentage from 1 to 100.")
    orders = case["accepted_pairs"]
    if not orders:
        return {"plan": "hold", "missing": "orders"}
    starts = {size: (100 * qty + rate - 1) // rate for size, qty in orders.items()}
    cycles, pairs = sum(starts.values()), sum(orders.values())
    free = max(0, case["shift_min"] - case["committed_min"])
    target = pairs * case["target_cents_per_pair"]
    runtime = cycles * case["minutes_per_start"] + len(orders) * case["setup_min_per_size"]
    base = cycles * case["cost_cents_per_start"] + len(orders) * case["setup_cents_per_size"]
    site, tool = case.get("facility", {}), case.get("tool", {})
    extended = bool(tool)
    issues = []
    details = {"process_review": review, "process_gaps": process_gaps(case) if review else []}
    if review:
        issues.append(
            blocker("process", "Requires process review.", "Process engineer", "Use a qualified fixture route.")
        )
    if extended:
        details.update(demand(case))
        weekly = ramp(case.get("ramp", []), pairs)
        details["ramp"] = weekly
        if weekly and (weekly["hold"] or weekly["planned_starts"] != cycles):
            issues.append(
                blocker(
                    "ramp",
                    "Weekly starts or yield do not meet the plan.",
                    "Planner",
                    "Reconcile production weeks with the requested starts.",
                )
            )
        if details["demand_conflicts"]:
            issues.append(
                blocker(
                    "demand",
                    "Demand does not match the paired order.",
                    "Product data",
                    "Check units, sides, weeks and source keys.",
                )
            )
        eligibility = _facility(site)
        if "permissions" in site and any(row["intent"] not in site["permissions"] for row in case["uses"]):
            eligibility = "denied"
        if site.get("market") and any(row["market"] != site["market"] for row in case["uses"]):
            eligibility = "unknown"
        if site.get("process") and case.get("process") != site["process"]:
            eligibility = "unknown"
        if tool.get("machines") and site.get("line") not in tool["machines"]:
            eligibility = "unknown"
        if "permissions" not in site and any(use.get("intent") == "production" for use in case["uses"]):
            eligibility = "unknown"
        life = _cycle_ledger(tool, site["run_day"])
        transfer = case["transfer"]
        if transfer.get("state") == "in_transit":
            life.update(
                in_transit=True, available_cycles=0, cycle_sensitivity={"rating_only": 0, "with_service": 0}
            )
        uses = _uses(case, tool)
        missing = _chemistry(case, site)
        received = (
            _transfer(case.get("transfer"), site, life) and tool.get("site", site["site"]) == site["site"]
        )
        if transfer.get("fixture"):
            received = (
                received
                and transfer["fixture"] == tool.get("fixture")
                and any(row["fixture"] == transfer["fixture"] for row in case["uses"])
            )
        comparable = _bid(case.get("bid"), site, pairs, tool["revision"], case)
        for held, code, message, owner, action in (
            (
                eligibility != "review",
                "site",
                "Site eligibility is " + eligibility + ".",
                "Sourcing",
                "Check site and run date.",
            ),
            (
                life["cycle_conflicts"],
                "asset",
                "Tool history conflicts.",
                "Tooling",
                "Reconcile reservations and events.",
            ),
            (
                not uses["pairs_possible"] or uses["conflicts"],
                "pair",
                "Incomplete pair or conflicting unit.",
                "Product data",
                "Check side, cavity and market.",
            ),
            (
                uses["affected_uses"] or not received,
                "transfer",
                "Fixture transfer needs review.",
                "Manufacturing",
                "Check revisions, receipt and first article.",
            ),
            (
                missing,
                "chemistry",
                "Missing evidence for " + ", ".join(missing) + ".",
                "Quality",
                "Check material lot and edition.",
            ),
            (
                case.get("bid") and comparable is None,
                "bid",
                "Bid terms differ.",
                "Buyer",
                "Match scope and dated currency conversion.",
            ),
        ):
            if held:
                issues.append(blocker(code, message, owner, action))
        details.update(
            **life,
            **uses,
            facility_status=eligibility,
            missing_evidence=missing,
            evidence_status="hold" if missing else "review",
            transfer_status="review" if received and not uses["affected_uses"] else "hold",
            transfer_differences=sorted(
                k
                for k in set(case.get("transfer", {}).get("sample", {}))
                | set(case.get("transfer", {}).get("production", {}))
                if case["transfer"].get("sample", {}).get(k) != case["transfer"].get("production", {}).get(k)
            ),
            bid_comparable=comparable is not None,
            converted_bid_cents=comparable,
        )
    options = []
    for opt in case["options"]:
        mins = runtime + opt["stop_min"]
        fee = 0 if opt.get("fee_included") else opt["fee_cents"]
        extras = [
            amount for key, amount in opt.get("charges", {}).items() if key not in opt.get("included", [])
        ]
        before_fee = base + sum(extras) if None not in extras and not review else None
        total = before_fee + fee if before_fee is not None and fee is not None else None
        ceiling = (
            target - before_fee
            if before_fee is not None and before_fee <= target and not opt.get("fee_included")
            else None
        )
        life = opt["available_cycles"]
        if extended and opt["action"] in ("reuse", "refurbish"):
            service = opt.get("restored_cycles", 0) if opt["action"] == "refurbish" else 0
            life = min(life, details["available_cycles"] + service)
        calendar = _option_schedule(case, starts, opt, details.get("in_transit") or details.get("retired"))
        if calendar is not None:
            shipping = sum(case["calendar"].get(k, 0) for k in ("packing_min", "freight_min", "receiving_min"))
            completion = max((row["available"] for row in calendar["assignments"]), default=0)
            calendar["arrival_min"] = None if calendar["unbooked"] else completion + shipping
            calendar["late"] = completion + shipping > case["calendar"]["due"]
        feasible = (
            not issues
            and mins <= free
            and total is not None
            and total <= target
            and cycles <= life
            and (calendar is None or not (calendar["unbooked"] or calendar["conflicts"] or calendar["late"]))
        )
        options.append(
            {
                "action": opt["action"],
                "required_min": mins,
                "short_min": max(0, mins - free),
                "shift_needed_min": case["committed_min"] + mins,
                "fee_ceiling_cents": ceiling,
                "total_cents": total,
                "each_pair_cents": total / pairs if total is not None else None,
                "rounded_pair_cents": (2 * total + pairs) // (2 * pairs) if total is not None else None,
                "over_target_cents": max(0, total - target) if total is not None else None,
                "variance_cents": total - target if total is not None else None,
                "fee_by_size_cents": allocate(fee, starts) if fee is not None else {},
                "cycles_short": max(0, cycles - life),
                "calendar": calendar,
                "plan": "review" if feasible else "hold",
            }
        )
    if extended:
        # Preserve the original convention for saved exercises that predate named routes.
        reference = case.get("invoice_route") or options[0]["action"]
        amount = next((row["total_cents"] for row in options if row["action"] == reference), None)
        details.update(_actuals(case, tool["revision"], site["site"], pairs, amount))
    ceilings = {option["fee_ceiling_cents"] for option in options}
    return {
        **details,
        "cycles": cycles,
        "starts": starts,
        "pairs": pairs,
        "free_min": free,
        "target_cents": target,
        "base_cents": base if not review else None,
        "affordable_fee_cents": next(iter(ceilings)) if len(ceilings) == 1 else None,
        "options": options,
        "blockers": issues,
        "plan": "review" if any(o["plan"] == "review" for o in options) else "hold",
    }
