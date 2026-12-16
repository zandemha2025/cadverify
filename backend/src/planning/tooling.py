"""Synthetic paired-fixture decisions. Quantities represent accepted pairs, not individual pieces."""

from collections import defaultdict

from .common import allocate, blocker, unique
from .family import demand, fixture_gap, pair_key, process_gaps, ramp
from .material import material_review
from .schedule import schedule


def _transfer_days(data):
    return [
        data[key]
        for key in ("packing_day", "departed_day", "received_day", "installed_day")
        if data.get(key) is not None
    ]


def facility_request(case):
    transfer = case.get("transfer") or {}
    return {
        "intents": {use["intent"] for use in case["uses"]},
        "markets": {use["market"] for use in case["uses"]},
        "process": case["process"],
        "machines": set(case["tool"].get("machines", [])),
        "destination": transfer.get("to"),
        "transfer_days": _transfer_days(transfer),
    }


def _facility(site, request=None):
    if not site or site.get("site") != site.get("qualified_site") or site.get("scope") != "fixture":
        return "unknown"
    if site.get("status") in {"denied", "revoked", "suspended"}:
        return "denied"
    if site.get("status") != "active" or site.get("expires") is None:
        return "unknown"
    planned = [site[k] for k in ("order_day", "transfer_day", "run_day") if k in site]
    recorded = request["transfer_days"] if request and request["destination"] == site["site"] else []
    days = planned + recorded
    if any(end <= start for start, end in site.get("suspensions", [])):
        raise ValueError("A suspension must have a positive duration.")
    if planned != sorted(planned) or min(days) < site.get("effective_day", 0):
        return "unknown"
    if site["expires"] < max(days):
        return "expired"
    if any(start <= day < end for start, end in site.get("suspensions", []) for day in days):
        return "denied"
    if (
        site.get("role") == "finished_goods"
        or site.get("role") == "prototype"
        and set(site.get("permissions", ())) - {"prototype"}
    ):
        return "denied"
    identity = ("entity", "external_id", "reviewer", "evidence_digest", "role")
    if any(key in site for key in identity) and (
        any(not site.get(k) for k in (*identity, "permissions"))
        or any(day not in site for day in ("order_day", "transfer_day"))
    ):
        return "unknown"
    if any(site.get(f"qualified_{k}") != site.get(k) for k in ("market", "line", "process")):
        return "unknown"
    if request:
        if "permissions" in site and not request["intents"].issubset(site["permissions"]):
            return "denied"
        if "permissions" not in site and "production" in request["intents"]:
            return "unknown"
        if site.get("market") and request["markets"] != {site["market"]}:
            return "unknown"
        if site.get("process") and request["process"] != site["process"]:
            return "unknown"
        if request["machines"] and site.get("line") not in request["machines"]:
            return "unknown"
    return "review"


def _reservations(tool):
    rows, conflicts = unique(tool.get("reservations", []))
    reserved = tool["reserved"] + sum(row["cycles"] for row in rows.values())
    return reserved, rows.values(), conflicts


def needs_life_review(case, report):
    """Detect saved offers that could only fit by consuming reserved cycles."""
    if not report.get("cycles") or not case.get("tool"):
        return False
    reserved, _, _ = _reservations(case["tool"])
    limit = max(0, case["tool"]["rated"] - reserved)
    return any(
        row["action"] == "refurbish" and row.get("cycles_short", 0) < report["cycles"] - limit
        for row in report.get("options", [])
    )


def _calendar_blocked(issues):
    return any(
        issue["code"] in {"site", "transfer", "pair", "asset", "ramp", "demand", "process", "chemistry"}
        for issue in issues
    )


def _shift_minutes(case, required):
    """Work already committed can exceed the shift even before this order."""
    needed = case["committed_min"] + required
    return needed, max(0, needed - case["shift_min"])


def needs_tooling_review(case, report):
    if report.get("error_each_cents") is not None and (report.get("fixture_gap") or _invoice_route(case) is None):
        return True
    if case.get("invoices") and report.get("pairs"):
        matched, _, _ = _match_invoices(case)
        observations = _invoice_observations(matched, True)
        if any(report.get(key) != value for key, value in observations.items()):
            return True
    if needs_life_review(case, report):
        return True
    if report.get("pairs") and case.get("tool"):
        if fixture_gap(case) != report.get("fixture_gap"):
            return True
        if _uses(case, case["tool"])["conflict_ids"] != report.get("conflict_ids", []):
            return True
        eligibility = _facility(case["facility"], facility_request(case))
        if report.get("facility_status") != eligibility:
            return True
        if eligibility != "review" and report.get("transfer_status") == "review":
            return True
    if report.get("pairs") and _missing_transfer(case) != report.get("transfer_missing", []):
        return True
    if report.get("pairs") and _missing_bid(case.get("bid")) != report.get("bid_missing", []):
        return True
    if report.get("pairs") and (case.get("demand") or case.get("ramp")):
        _, due = demand(case)
        if report.get("ramp") != ramp(case.get("ramp", []), report["pairs"], due):
            return True
    for row in report.get("options", []):
        if type(row.get("required_min")) is not int:
            return True
        needed, short = _shift_minutes(case, row["required_min"])
        if row.get("shift_needed_min") != needed or row.get("short_min") != short:
            return True
    if case.get("calendar"):
        blocked = _calendar_blocked(report.get("blockers", []))
        for index, row in enumerate(report.get("options", [])):
            window = row.get("calendar") or {}
            hold = _booking_hold(blocked, row.get("cycles_short"), row.get("short_min"))
            if hold:
                if index >= len(case["options"]) or not report.get("starts"):
                    return True
                current = _option_schedule(case, report["starts"], case["options"][index], hold)
                if not current or any(
                    window.get(k) != current.get(k) for k in ("unbooked", "reservation_conflicts", "conflicts")
                ):
                    return True
            unavailable = hold or case["calendar"].get("material_ready") is None
            if unavailable and window.get("assignments"):
                return True
            if (unavailable or window.get("conflicts")) and window.get("arrival_min") is not None:
                return True
    return False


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
    reserved, reservations, disputed = _reservations(tool)
    conflicts.extend(disputed)
    end = 0
    for b in sorted(reservations, key=lambda x: x["start"]):
        if b["start"] < end or b["end"] <= b["start"]:
            conflicts.append(b["id"])
        end = max(end, b["end"])
    free = left - reserved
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
    }, reserved


def _uses(case, tool):
    records, conflicts = unique(case.get("uses", []))
    groups = defaultdict(set)
    changed = []
    transfer = case.get("transfer") or {}
    fixture = transfer.get("fixture") or tool.get("fixture")
    for use in records.values():
        ident = pair_key(use)
        selected = not fixture or fixture == use["fixture"]
        revision = tool["revision"] if selected else use.get("fixture_revision")
        if use.get("match", "id") != "id" or (
            "approved_fixtures" in use and revision not in use["approved_fixtures"]
        ):
            conflicts.append(use["id"])
        if use["side"] in groups[ident]:
            conflicts.append(use["id"])
        groups[ident].add(use["side"])
        if selected and (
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


def _recorded_tooling(case):
    """A named site, asset or shipment keeps the full transfer checks in force."""
    return (
        "external_id" in case.get("facility", {})
        or "fixture" in case.get("tool", {})
        or any(
            key in (case.get("transfer") or {})
            for key in ("fixture", "from_site", "authorized_by", "receipts", "packing_day", "inspection_plan")
        )
    )


def _missing_transfer(case):
    if "transfer" in case and case["transfer"] is None:
        return ["transfer record"]
    if not _recorded_tooling(case):
        return []
    data = case.get("transfer", {})
    required = {
        "fixture": "fixture ID",
        "from_site": "sending site",
        "authorized_by": "owner authorization",
        "packing_day": "packing day",
        "departed_day": "departure day",
        "received_day": "receipt day",
        "installed_day": "installation day",
        "state": "shipment status",
        "receipts": "receipt",
        "inspection_plan": "inspection plan",
        "inspection": "receiving inspection",
    }
    return [label for key, label in required.items() if data.get(key) in (None, "", [])]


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
        if conflicts or len(receipts) != 1:
            return False
        receipt = next(iter(receipts.values()))
        if receipt["site"] != site["site"] or receipt["day"] != data.get("received_day"):
            return False
    if "inspection" in data and data["inspection"] != "pass":
        return False
    dates = _transfer_days(data)
    if dates != sorted(dates) or (dates and dates[-1] > site["run_day"]):
        return False
    sample, production = data.get("sample", {}), data.get("production", {})
    return sample == production or bool(data.get("change_reason") and data.get("change_reviewed"))


def _missing_bid(bid):
    if not bid:
        return []
    fields = {"route": "process route", "uses": "covered use IDs"}
    return [label for key, label in fields.items() if not bid.get(key)]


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


def _invoice_route(case):
    """An invoice can imply the route only when there is a single option."""
    routes = [row["action"] for row in case.get("options", [])]
    selected = case.get("invoice_route")
    if selected:
        return selected if selected in routes else None
    return routes[0] if len(routes) == 1 else None


def _match_invoices(case):
    revision, site = case["tool"]["revision"], case["facility"]["site"]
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
        elif (
            row.get("received") is not None
            and row.get("shipped") is not None
            and row["received"] < row["shipped"]
        ):
            reason = "receipt precedes shipment"
        elif row.get("currency", "USD") != "USD":
            reason = "currency differs"
        elif row.get("order", case.get("order")) != case.get("order"):
            reason = "order differs"
        if reason:
            excluded.append({"id": key, "reason": reason})
        else:
            accepted.append(row)
    return accepted, excluded, conflicts


def _invoice_observations(matched, has_invoices):
    """Keep empty ledgers stable. Once an invoice exists, never present partial totals as observed."""

    def complete(*keys):
        if has_invoices and not matched:
            return False
        return all(row.get(key) is not None for row in matched for key in keys)

    def count(key):
        return sum(row[key] for row in matched) if complete(key) else None

    def late(actual, planned):
        return sum(row[actual] > row[planned] for row in matched) if complete(actual, planned) else None

    return {
        "rejected_pieces": {"L": count("rejected_left"), "R": count("rejected_right")},
        "rework_minutes": count("rework_min"),
        "downtime_minutes": count("downtime_min"),
        "late_starts": late("actual_start", "scheduled_start"),
        "late_shipments": late("shipped", "due"),
        "discarded_cycles": count("scrap"),
    }


def _actuals(case, total, estimate):
    accepted, excluded, conflicts = _match_invoices(case)
    invoices = case.get("invoices", [])
    priced = bool(accepted) and all(row["cents"] is not None for row in accepted)
    amount = sum(row["cents"] for row in accepted) if priced else None
    units = (
        sum(row["accepted"] for row in accepted)
        if accepted and all("accepted" in row for row in accepted)
        else None
    )
    return {
        "matched_count": len(accepted),
        "excluded_invoices": excluded,
        "duplicate_invoices": len(invoices) - len(accepted) - len(excluded),
        "excluded_count": len(excluded),
        "invoice_conflicts": conflicts,
        "invoice_cents": amount,
        "target_gap_cents": amount - total * case["target_cents_per_pair"]
        if units == total and amount is not None and case["target_cents_per_pair"] is not None
        else None,
        **_invoice_observations(accepted, bool(invoices)),
        "accepted_actual": units,
        "error_each_cents": (amount - estimate) / total
        if units == total and amount is not None and estimate is not None
        else None,
        "validation_samples": 0,
        "realized_cents": None,
    }


def _booking_hold(blocked, cycles_short, shift_short):
    if blocked:
        return "production checks on hold"
    if cycles_short:
        return "not enough tool cycles"
    if shift_short:
        return "not enough shift time"
    return None


def _option_schedule(case, starts, option, hold):
    calendar = case.get("calendar")
    if not calendar:
        return None
    tasks = []
    for size, quantity in sorted(starts.items()):
        tasks.append(
            {
                "id": size,
                "resources": calendar["resources"],
                "units": quantity,
                "ready": calendar["ready"],
                "after": [tasks[-1]["id"]] if tasks else [],
                "material_ready": calendar.get("material_ready"),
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
    # Keep existing bookings against the real staffed hours even when the new order is on hold.
    return schedule(
        {**calendar, "jobs": tasks, "commitments": [*calendar.get("commitments", ()), *reservations]},
        booking_hold=hold,
    )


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
    unit_target = case["target_cents_per_pair"]
    target = pairs * unit_target if unit_target is not None else None
    runtime = cycles * case["minutes_per_start"] + len(orders) * case["setup_min_per_size"]
    run_cost, setup_cost = case["cost_cents_per_start"], case["setup_cents_per_size"]
    base = cycles * run_cost + len(orders) * setup_cost if None not in (run_cost, setup_cost) else None
    site, tool = case.get("facility", {}), case.get("tool", {})
    extended = bool(tool)
    assignment_gap = fixture_gap(case) if extended else None
    reserved = 0
    issues = []
    if base is None or target is None:
        issues.append(
            blocker(
                "cost",
                "Tooling costs or target are missing.",
                "Planner",
                "Enter the cost per start, setup per size and target per accepted pair.",
            )
        )
    details = {"process_review": review, "process_gaps": process_gaps(case) if review else []}
    if review:
        issues.append(
            blocker("process", "Requires process review.", "Process engineer", "Use a qualified fixture route.")
        )
    if case.get("calendar") and case["calendar"].get("material_ready") is None:
        issues.append(
            blocker(
                "material",
                "Material availability is unknown.",
                "Planner",
                "Enter the ready minute in Production calendar. Use zero only for material on hand.",
            )
        )
    if extended:
        requested, due = demand(case)
        details.update(requested)
        weekly = ramp(case.get("ramp", []), pairs, due)
        details["ramp"] = weekly
        if weekly and (weekly["hold"] or weekly["planned_starts"] != cycles):
            message = "Weekly starts or yield do not meet the plan."
            if gap := weekly.get("first_gap"):
                message = (
                    f"Week {gap['week']} is {gap['short']} pairs short. "
                    f"By then, {gap['accepted']} pairs are available for {gap['due']} due."
                )
            elif weekly.get("missing_demand"):
                message = "The weekly ramp has no matching demand."
            issues.append(
                blocker(
                    "ramp",
                    message,
                    "Planner",
                    "Check each due week against cumulative accepted pairs.",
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
        eligibility = _facility(site, facility_request(case))
        life, reserved = _cycle_ledger(tool, site["run_day"])
        transfer = case["transfer"] or {}
        if transfer.get("state") == "in_transit":
            life.update(
                in_transit=True, available_cycles=0, cycle_sensitivity={"rating_only": 0, "with_service": 0}
            )
        uses = _uses(case, tool)
        if assignment_gap:
            uses["pairs_possible"] = False
            details.update(fixture_gap=assignment_gap, scope_eligible=False)
        missing, coverage, findings = material_review(case, site)
        transfer_missing = _missing_transfer(case)
        if transfer_missing:
            details["transfer_missing"] = transfer_missing
        received = (
            not transfer_missing
            and _transfer(transfer, site, life)
            and tool.get("site", site["site"]) == site["site"]
        )
        if transfer.get("fixture"):
            received = (
                received
                and transfer["fixture"] == tool.get("fixture")
                and any(row["fixture"] == transfer["fixture"] for row in case["uses"])
            )
        bid = case.get("bid")
        bid_missing = _missing_bid(bid)
        converted = None if assignment_gap else _bid(bid, site, pairs, tool["revision"], case)
        if bid is not None and bid_missing:
            details["bid_missing"] = bid_missing
            # The original starter showed an exchange calculation with neither field present.
            if _recorded_tooling(case) or "uses" in bid or "route" in bid:
                converted = None
        comparable = converted is not None and not bid_missing
        for held, code, message, owner, action in (
            (
                eligibility != "review",
                "site",
                "Site eligibility is " + eligibility + ".",
                "Sourcing",
                "Check the site approval for the order, transfer milestones and run date.",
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
                "The selected fixture does not cover the order." if assignment_gap else "Incomplete pair or conflicting unit.",
                "Product data",
                "Check the fixture ID on each ordered use and size." if assignment_gap else "Check side, cavity and market.",
            ),
            (
                uses["affected_uses"] or not received,
                "transfer",
                "No transfer record supplied."
                if not transfer
                else "Transfer record missing " + ", ".join(transfer_missing) + "."
                if transfer_missing
                else "Fixture transfer needs review.",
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
                bid and not comparable and not assignment_gap,
                "bid",
                "Bid missing " + ", ".join(bid_missing) + "." if bid_missing else "Bid terms differ.",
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
            material_review=coverage,
            report_findings=findings,
            evidence_status="hold" if missing else "review",
            transfer_status="review"
            if eligibility == "review" and received and not assignment_gap and not uses["affected_uses"]
            else "hold",
            transfer_differences=sorted(
                k
                for k in set(transfer.get("sample", {})) | set(transfer.get("production", {}))
                if transfer.get("sample", {}).get(k) != transfer.get("production", {}).get(k)
            ),
            bid_comparable=comparable,
            converted_bid_cents=converted,
        )
    calendar_blocked = _calendar_blocked(issues)
    options = []
    for opt in case["options"]:
        mins = runtime + opt["stop_min"]
        needed, short = _shift_minutes(case, mins)
        fee = 0 if opt.get("fee_included") else opt["fee_cents"]
        extras = [
            amount for key, amount in opt.get("charges", {}).items() if key not in opt.get("included", [])
        ]
        before_fee = base + sum(extras) if base is not None and None not in extras and not review else None
        total = before_fee + fee if before_fee is not None and fee is not None else None
        variance = total - target if total is not None and target is not None else None
        ceiling = None
        if before_fee is not None and target is not None and not opt.get("fee_included"):
            ceiling = target - before_fee if before_fee <= target else None
        life = opt["available_cycles"]
        limit = None
        if extended and opt["action"] in ("reuse", "refurbish"):
            service = opt.get("restored_cycles", 0) if opt["action"] == "refurbish" else 0
            life = min(life, details["available_cycles"] + service)
            # Even a full refurbishment cannot reclaim another order's cycles.
            available = max(0, tool["rated"] - reserved)
            if life > available and cycles > available:
                limit = {"rated": tool["rated"], "reserved": reserved, "available": available}
            life = min(life, available)
        hold = _booking_hold(calendar_blocked, cycles > life, short)
        calendar = _option_schedule(case, starts, opt, hold)
        if calendar is not None:
            shipping = sum(case["calendar"].get(k, 0) for k in ("packing_min", "freight_min", "receiving_min"))
            completion = max((row["available"] for row in calendar["assignments"]), default=0)
            blocked = calendar["unbooked"] or calendar["conflicts"]
            calendar["arrival_min"] = None if blocked else completion + shipping
            calendar["late"] = (
                calendar["arrival_min"] is not None and calendar["arrival_min"] > case["calendar"]["due"]
            )
        feasible = (
            not issues
            and not short
            and variance is not None
            and variance <= 0
            and cycles <= life
            and (calendar is None or not (calendar["unbooked"] or calendar["conflicts"] or calendar["late"]))
        )
        options.append(
            {
                "action": opt["action"],
                "required_min": mins,
                "short_min": short,
                "shift_needed_min": needed,
                "fee_ceiling_cents": ceiling,
                "total_cents": total,
                "each_pair_cents": total / pairs if total is not None else None,
                "rounded_pair_cents": (2 * total + pairs) // (2 * pairs) if total is not None else None,
                "over_target_cents": max(0, variance) if variance is not None else None,
                "variance_cents": variance,
                "fee_by_size_cents": allocate(fee, starts) if fee is not None else {},
                "cycles_short": max(0, cycles - life),
                **({"cycle_limit": limit} if limit else {}),
                "calendar": calendar,
                "plan": "review" if feasible else "hold",
            }
        )
    if extended:
        reference = None if assignment_gap else _invoice_route(case)
        if case.get("invoices") and assignment_gap:
            details["invoice_comparison_hold"] = (
                "Check the ordered uses against the selected fixture before comparing the invoice to the estimate."
            )
        elif case.get("invoices") and reference is None:
            details["invoice_comparison_hold"] = (
                "Choose the invoice comparison route in Invoice reconciliation to see the error per pair."
            )
        amount = next((row["total_cents"] for row in options if row["action"] == reference), None)
        details.update(_actuals(case, pairs, amount))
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
