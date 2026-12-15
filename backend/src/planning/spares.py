"""Inventory and alternative sourcing for a noncritical, read-only exercise."""

from bisect import bisect_right
from collections import defaultdict
from statistics import median

from .common import blocker, digest, unique
from .industrial import USE_ID, fingerprints, lot_issues, source_issues
from .schedule import schedule

SUPPORTED_DUTIES = {"label holder", "store-room label holder"}
REVIEW_ROLES = {"engineering", "quality", "sourcing"}


def _replenishment(stock, timeline):
    trigger = stock.get("reorder_point")
    if trigger is None:
        return []
    breach = next((row for row in timeline if row["balance"] <= trigger), None)
    if not breach:
        return []
    days = [row["day"] for row in timeline]
    target = max(trigger, stock.get("minimum", 0))
    scenarios = []
    for delay in stock.get("lead_days", []):
        day = breach["day"] + delay
        balance = quantity = after = None
        if day <= days[-1]:
            balance = timeline[bisect_right(days, day) - 1]["balance"]
            quantity = max(stock.get("minimum_lot", 1), target - balance) if balance < target else 0
            after = balance + quantity
        scenarios.append(
            {
                "trigger_day": breach["day"],
                "day": day,
                "balance_at_receipt": balance,
                "target": target,
                "quantity": quantity,
                "assumed_lead_days": delay,
                "after_receipt": after,
            }
        )
    return scenarios


def _inventory(case):
    stock = case["stock"]
    movements, conflicts = unique(case.get("movements", []))
    opening = stock["on_hand"] - stock["reserved"] - stock.get("quarantined", 0)
    changes = defaultdict(int)
    # Holds reduce free stock. Only issues, receipts and returns change custody.
    owned_changes = defaultdict(int)
    unvalued = defaultdict(int)
    notes = []
    leads = []
    late = []
    locations = set()
    for day, amount in [] if movements else stock["events"]:
        changes[day] += amount
        owned_changes[day] += amount
    posted = {}
    open_holds = {}

    def sequence(item):
        key, movement = item
        prior = movements.get(movement.get("reverses"), {})
        phase = 0
        if movement.get("reverses"):
            phase = 2 if prior.get("consumes") else 3
        elif movement.get("consumes"):
            phase = 1
        return movement["day"], phase, key

    for key, movement in sorted(movements.items(), key=sequence):
        if key in conflicts:
            continue
        if movement.get("location") != stock.get("location"):
            locations.add(key)
            continue
        kind = movement.get("kind")
        original = movement.get("reverses")
        reservation = movement.get("consumes")
        quantity = movement["quantity"]
        if (
            kind in ("issue", "reservation", "backorder", "obsolete")
            and quantity >= 0
            or kind in ("return", "receipt")
            and quantity <= 0
            or kind == "reversal"
            and not original
            or original
            and kind not in (None, "reversal")
            or reservation
            and kind != "issue"
        ):
            conflicts.append(key)
            continue
        if not movement.get("confirmed", True):
            notes.append(key)
            continue
        delta = quantity
        effective_kind = kind
        if original:
            prior = posted.get(original)
            if (
                not prior
                or prior.get("reverses")
                or prior["quantity"] != -quantity
                or prior.get("location") != movement.get("location")
                or original in open_holds
                and open_holds[original] != quantity
            ):
                conflicts.append(key)
                continue
            effective_kind = prior.get("kind")
            if prior.get("consumes"):
                open_holds[prior["consumes"]] += quantity
                delta = 0
            posted.pop(original)
            open_holds.pop(original, None)
        elif reservation:
            if open_holds.get(reservation, 0) < -quantity or posted[reservation].get(
                "location"
            ) != movement.get("location"):
                conflicts.append(key)
                continue
            open_holds[reservation] += quantity
            delta = 0
        elif kind in ("reservation", "backorder"):
            open_holds[key] = -quantity
        posted[key] = movement
        day = movement["day"]
        changes[day] += delta
        if effective_kind == "obsolete":
            unvalued[day] -= quantity
        elif effective_kind not in ("reservation", "backorder"):
            owned_changes[day] += quantity
    for key, movement in posted.items():
        if (
            not movement.get("reverses")
            and movement["quantity"] > 0
            and movement.get("kind") in ("receipt", None)
        ):
            if movement.get("ordered_day") is not None:
                if movement["ordered_day"] > movement["day"]:
                    raise ValueError("Receipt precedes the order.")
                leads.append(movement["day"] - movement["ordered_day"])
            promised = movement.get("promised_day")
            if promised is not None and movement["day"] > promised:
                late.append({"id": key, "late_days": movement["day"] - promised})
    if stock.get("expiry_day") is not None:
        changes[stock["expiry_day"]] -= stock.get("expired_units", 0)
        unvalued[stock["expiry_day"]] += stock.get("expired_units", 0)
    horizon = stock.get("horizon_day", max([case["review_day"], *changes]))
    if horizon < max(changes, default=0):
        raise ValueError("The inventory horizon ends before the last movement.")
    floor = stock.get("minimum", 0)
    balance = opening
    valuing = stock.get("unit_value_cents") is not None and stock.get("carrying_bps") is not None
    owned = stock["on_hand"]
    pending_value = stock.get("expired_units", 0) if stock.get("expiry_day") is None else 0
    carrying_hold = None
    first = None
    shortage = piece_days = last = 0
    timeline = []
    for day in sorted({0, horizon, *changes}):
        delta = day - last
        if delta and owned < stock.get("quarantined", 0):
            carrying_hold = "Issues exceed the stock on hand outside quarantine."
        if delta and pending_value:
            carrying_hold = "The remaining value of expired or obsolete pieces is unknown."
        piece_days += owned * delta
        if balance < floor:
            shortage += delta
        balance += changes[day]
        owned += owned_changes[day]
        pending_value += unvalued[day]
        if first is None and balance < floor:
            first = {"day": day, "units": floor - balance}
        timeline.append(
            {
                "day": day,
                "change": changes[day],
                "balance": balance,
                "gap": max(0, floor - balance),
            }
        )
        if valuing:
            timeline[-1]["owned"] = owned if owned >= 0 and not pending_value else None
        last = day
    carrying = None
    if valuing and not carrying_hold:
        # Round once after all intervals. Both integers must survive a JSON round trip in the browser.
        year_basis = 365 * 10_000
        numerator = piece_days * stock["unit_value_cents"] * stock["carrying_bps"]
        carrying = (numerator + year_basis // 2) // year_basis
        if max(piece_days, carrying) > 2**53 - 1:
            carrying_hold = "The inventory horizon or value exceeds the precision of the report."
            carrying = None
    valuation = {}
    if valuing:
        valuation = {
            "carrying_basis": "owned-stock-v1",
            "carrying_piece_days": None if carrying_hold else piece_days,
            "end_owned": timeline[-1]["owned"],
        }
        if carrying_hold:
            valuation["carrying_hold"] = carrying_hold
    downtime = None
    if (
        shortage > 0
        and stock.get("owner_review")
        and stock.get("stops_work")
        and stock.get("redundant") is False
        and stock.get("loss_per_hour_cents") is not None
        and stock.get("lost_hours") is not None
    ):
        downtime = stock["loss_per_hour_cents"] * stock["lost_hours"]
    downtime_hold = downtime is not None and stock["lost_hours"] > shortage * 24
    if downtime_hold:
        downtime = None
    return {
        "open_reservations": {key: units for key, units in open_holds.items() if units},
        "opening": opening,
        "movement_count": len(movements),
        "location_conflicts": sorted(locations),
        "missing_periods": stock.get("missing_periods", []),
        "late_deliveries": late,
        "end_balance": balance,
        "first_shortage": first,
        "shortage_days": shortage,
        "shortage_open": balance < floor,
        "timeline": timeline,
        "conflicts": len(conflicts),
        "conflict_ids": conflicts,
        "ignored_unconfirmed": notes,
        "lead_samples": len(leads),
        "median_lead_days": median(leads) if leads else None,
        "carrying_cents": carrying,
        **valuation,
        "downtime_cents": downtime,
        "expedite_cents": stock.get("expedite_cents"),
        **({"downtime_hold": "Lost hours exceed the shortage interval."} if downtime_hold else {}),
        "replenishment_scenarios": [],
        "stock_change_authorized": False,
    }


def _scope(case, require_match):
    scope = case.get("scope", {})
    duty = scope.get("duty")
    uses = []
    seen = set()
    references = defaultdict(set)
    for use in case["usages"]:
        identity = tuple(use.get(k) for k in USE_ID)
        references[identity].add((use["duty"], use["criticality"], use["geometry"]))
    for use in case["usages"]:
        identity = tuple(use.get(k) for k in USE_ID)
        required = tuple(use[k] for k in ("org", "part", "revision", "site", "duty"))
        key = required + identity[4:]
        if not all(isinstance(k, str) and k.strip() for k in required) or key in seen:
            raise ValueError("Missing or repeated usage identity")
        seen.add(key)
        ok = (
            len(references[identity]) == 1
            and use["criticality"] == "noncritical"
            and use.get("match", "missing" if require_match else "id") == "id"
        )
        if scope:
            ok = ok and use["duty"] == duty
        uses.append({"key": list(key), "geometry": use["geometry"], "status": "review" if ok else "hold"})
    allowed = (
        duty in SUPPORTED_DUTIES
        and duty in scope.get("allowed", [])
        and scope.get("criticality") == "noncritical"
        and not scope.get("hazards")
    )
    return uses, allowed


def _qualification(case, day):
    plants, conflicts = unique(case["plants"], "name")
    holds = {}
    suspended = {
        r["site"]
        for r in case["plants"]
        if r.get("site")
        and (
            r.get("status") in ("suspended", "revoked", "denied")
            or any(start <= day < end for start, end in r.get("suspensions", []))
        )
    }
    for name, plant in plants.items():
        if any(end <= start for start, end in plant.get("suspensions", [])):
            raise ValueError("A facility suspension must have a positive duration.")
        if name in conflicts:
            holds[name] = "conflicting records"
        elif plant.get("status", "active") != "active":
            holds[name] = plant["status"]
        elif any(start <= day < end for start, end in plant.get("suspensions", [])):
            holds[name] = "suspended"
        elif plant.get("site") in suspended:
            holds[name] = "conflicting facility status"
        elif any(case.get(k) for k in ("item", "operation", "material")) and (
            not all(case.get(k) for k in ("item", "operation", "material", "size_mm"))
            or not plant.get("qualified_site")
            or not plant.get("qualification")
        ):
            holds[name] = "missing approval scope"
        elif plant.get("valid_through") is None:
            holds[name] = "expiry missing"
        elif plant["valid_through"] < day:
            holds[name] = "expired"
        elif plant.get("valid_from", 0) > day:
            holds[name] = "not yet effective"
        elif not case.get("commodity") or plant.get("approved_for") != case["commodity"]:
            holds[name] = "wrong commodity"
        elif plant.get("qualified_site", plant.get("site")) != plant.get("site"):
            holds[name] = "wrong facility"
        elif any(k in case and case[k] != plant.get(k) for k in ("operation", "material", "item")):
            holds[name] = "scope mismatch"
        elif "size_mm" in case and not plant.get("min_mm", 0) <= case["size_mm"] <= plant.get("max_mm", -1):
            holds[name] = "size unsupported"
    return holds, sorted(plants.keys() - holds.keys())


def _inspection(base, proof, review_day):
    required, duplicates = unique(base.get("checks", []))
    measured, conflicts = unique(proof.get("checks", []))
    outcomes = []
    for key, item in required.items():
        found = measured.get(key, {})
        status = "matched"
        if key in duplicates or key in conflicts:
            status = "conflicting records"
        elif not found:
            status = "missing measurement"
        elif any(item[k] != found[k] for k in ("specification", "method", "unit")):
            status = "measurement scope differs"
        elif (
            not base["prepared_by"]
            or found["reviewer"] == base["prepared_by"]
            or found["review_day"] > review_day
        ):
            status = "review unavailable"
        elif not item["low"] <= found["value"] <= item["high"] or found["disposition"] != "accepted":
            status = "outside acceptance criteria"
        outcomes.append(
            {
                "id": key,
                "status": status,
                "reference": found.get("reference"),
                "reviewer": found.get("reviewer"),
                "specification": item["specification"],
            }
        )
    return outcomes


def _evidence(case, candidates, baseline, allowed):
    base = case.get("baseline", {})
    day = case.get("release_day") or case["review_day"]
    proof = case.get("evidence") or {}
    observations = _inspection(base, proof, case["review_day"])
    gaps = lot_issues(case, candidates, observations, baseline, allowed)
    lot_reviewed = not gaps
    reviews, conflicts = unique(case.get("reviews", []), "role")
    frozen_hash = digest({k: v for k, v in case.items() if k != "reviews"})
    current = (
        lot_reviewed
        and not conflicts
        and set(reviews) == REVIEW_ROLES
        and len({r["reviewer"] for r in reviews.values()} | {base["prepared_by"]}) == 4
        and all(
            r["expires"] >= day
            and r["decision"] == "accepted"
            and r["drawing"] == base["drawing"]
            and r["tolerance_um"] == base["tolerance_um"]
            and r.get("packet_sha256", frozen_hash) == frozen_hash
            for r in reviews.values()
        )
    )
    return {
        "lot_reviewed": lot_reviewed,
        "lot_issues": gaps,
        "packet_current": current,
        "packet_sha256": frozen_hash,
        **({"inspection_results": observations} if observations else {}),
    }


def _price_limits(cost):
    count = cost.get("quantity", 0)
    base = cost.get("baseline_cents")
    price = cost.get("price_cents")
    extras = [
        cost.get("qualification_cents"),
        cost.get("freight_cents"),
        *cost.get("other_cents", {}).values(),
    ]
    ceiling = delta = None
    if count and base is not None and None not in extras and cost.get("comparable", True):
        remaining = base - sum(extras)
        ceiling = remaining // count if remaining >= 0 else None
        if price is not None:
            delta = remaining - count * price
    return ceiling, delta


def _economics(case):
    ceiling, delta = _price_limits(case.get("cost", {}))
    content = case.get("content", {})
    rows = content.get("rows", [])
    total = content.get("total_cents")
    if total is not None and sum(r["amount"] for r in rows if r["amount"] is not None) > total:
        raise ValueError("Declared content exceeds total spend.")
    local = imported = unallocated = None
    if total is not None and all(r["amount"] is not None for r in rows):
        local = sum(r["amount"] for r in rows if r.get("origin") == "local")
        imported = sum(r["amount"] for r in rows if r.get("origin") == "imported")
        unallocated = total - local - imported
    return {
        "break_even_each_cents": ceiling,
        "simulated_delta_cents": delta,
        "local_cents": local,
        "imported_cents": imported,
        "unallocated_cents": unallocated,
        "realized_savings": None,
        "official_score": None,
    }


def _calendar_plants(case, candidates, sites):
    """A dated shift belongs to one physical site, even when plants have aliases."""
    site = (case.get("calendar") or {}).get("site")
    offered = {row.get("plant") for row in case.get("alternatives", []) if row["route"] == "on_demand"}
    return {name for name in candidates if site and sites[name] == site and (not offered or name in offered)}


def needs_calendar_review(case, report):
    """Older reports could borrow another site's shifts or omit setup from free minutes."""
    timing = case.get("calendar")
    if not timing:
        return False
    if not timing.get("site") and "calendar_hold" not in report:
        return True
    if not timing.get("setup_min"):
        return False
    _, overload = _station_minutes(case)
    return report.get("overload_min") != overload


def _alternatives(case, candidates, calendar_plants, scheduled, comparable):
    rows = []
    baseline = case["cost"]
    for option in case.get("alternatives", []):
        fees = ("carrying", "qualification", "freight", "disposal", "interruption")
        extras = [option[field + "_cents"] for field in fees]
        reason = None
        if not comparable:
            reason = "source differs"
        elif (
            option["currency"] != baseline["currency"]
            or option["quantity"] != baseline["quantity"]
            or not baseline.get("comparable", True)
            or option.get("horizon_day") != case["stock"].get("horizon_day")
        ):
            reason = "terms differ"
        elif option["valid_through"] < (case.get("release_day") or case["review_day"]):
            reason = "expired"
        elif option["route"] != "stock" and option.get("plant") not in candidates:
            reason = "site ineligible"
        elif option["route"] == "on_demand" and option["plant"] not in calendar_plants:
            reason = (
                "calendar belongs to another site"
                if (case.get("calendar") or {}).get("site")
                else "delivery unconfirmed"
            )
        elif option["route"] == "on_demand" and not scheduled:
            reason = "delivery unconfirmed"
        elif option["unit_cents"] is None or None in extras:
            reason = "costs incomplete"
        total = None if reason else option["unit_cents"] * option["quantity"] + sum(extras)
        ceiling = None
        if (
            reason in (None, "costs incomplete")
            and None not in extras
            and baseline.get("baseline_cents") is not None
            and baseline["baseline_cents"] >= sum(extras)
        ):
            ceiling = (baseline["baseline_cents"] - sum(extras)) // option["quantity"]
        rows.append(
            {
                "route": option["route"],
                "missing_terms": [key for key in ("unit", *fees) if option[key + "_cents"] is None],
                "ceiling_cents": ceiling,
                "plant": option.get("plant"),
                "total_cents": total,
                "reason": reason,
                "estimated_delta_cents": baseline["baseline_cents"] - total
                if total is not None and baseline.get("baseline_cents") is not None
                else None,
            }
        )
    return rows


def _station_minutes(case):
    free = case["free_minutes"]
    jobs = case["jobs"]
    setup = (case.get("calendar") or {}).get("setup_min", 0)
    overload = {}
    required = {}
    for resource in sorted(set(free).union(*jobs)):
        needs = [job.get(resource) for job in jobs]
        # The first stage books every active resource for setup, once per job.
        total = None if None in needs else sum(minutes + setup for minutes in needs if minutes)
        required[resource] = total
        overload[resource] = (
            None if free.get(resource) is None or total is None else max(0, total - free[resource])
        )
    return required, overload


def _load(case, calendar_plants):
    free = case["free_minutes"]
    jobs = case["jobs"]
    required, overload = _station_minutes(case)
    windows = {r: [[0, n]] if n else [] for r, n in free.items()}
    timing = case.get("calendar") or {}
    arithmetic_only = "source" in case and case["source"] is None
    operations = []
    orders = {}
    for i, job in enumerate(jobs):
        if any(value is None for value in overload.values()):
            break
        start = 0
        previous = []
        elevations = sorted({n for n in job.values() if n})
        for end in elevations:
            key = f"order-{i + 1}-{end}"
            orders[key] = i + 1
            operations.append(
                {
                    "id": key,
                    "qualified": not arithmetic_only and (not timing or bool(calendar_plants)),
                    "minutes": end - start,
                    "resources": [r for r, n in job.items() if n >= end],
                    "ready": timing.get("ready", 0),
                    "material_ready": timing.get("material_ready", None if arithmetic_only else 0),
                    "skills": timing.get("required_skills", {}) if not previous else {},
                    "setup_min": timing.get("setup_min", 0) if not previous else 0,
                    "transfer_min": timing.get("transport_min", 0) if end == elevations[-1] else 0,
                    "external": timing.get("external", False) and not previous,
                    "lead_min": timing.get("lead_min") if not previous else 0,
                    "after": previous,
                    "priority": i,
                    "due": timing.get("due", max(free.values())),
                }
            )
            start, previous = end, [key]
    result = schedule({"calendars": windows, **timing, "jobs": operations})
    if not timing and None not in overload.values():
        result["required_minutes"] = required
        result["combined_window_min"] = sum(op["minutes"] for op in operations)
        miss = result.get("first_conflict") or {}
        result["window_conflict"] = None
        if not any(overload.values()) and miss.get("reason") in free and miss.get("id") in orders:
            resource = miss["reason"]
            result["window_conflict"] = {
                "job": orders[miss["id"]],
                "resource": resource,
                "end": free[resource],
            }
    return overload, result


def spares(case: dict, *, require_match=False, bound=True) -> dict:
    inventory = _inventory(case)
    uses, allowed = _scope(case, require_match)
    target, use_hash, baseline = fingerprints(case)
    if require_match:
        matches = [
            item
            for item in uses
            if item["status"] == "review" and item["key"][2] == case["baseline"]["drawing"]
        ]
        allowed = allowed and bound and len(matches) == 1
        for item in uses:
            if not allowed or item["key"][2] != case["baseline"]["drawing"]:
                item["status"] = "hold"
    source = case.get("source") or {}
    accepted = source.get("kind") == "synthetic"
    discrepancies = source_issues(case, inventory, use_hash, require_match)
    reconciled = bool(
        accepted
        and not discrepancies
        and not inventory["conflicts"]
        and not inventory["missing_periods"]
        and not inventory["location_conflicts"]
        and not inventory["ignored_unconfirmed"]
    )
    if not reconciled:
        inventory.update(carrying_cents=None, downtime_cents=None)
        if "carrying_piece_days" in inventory:
            inventory["carrying_piece_days"] = None
    elif allowed:
        inventory["replenishment_scenarios"] = _replenishment(case["stock"], inventory["timeline"])
    day = case.get("release_day")
    if day is not None and day < case["review_day"]:
        raise ValueError("Planned release precedes the review.")
    holds, reviewed = _qualification(case, case["review_day"])
    if day is not None:
        failed, _ = _qualification(case, day)
        holds.update(failed)
    sites = {p["name"]: p.get("site", p["name"]) for p in case["plants"]}
    qualified_sites = {sites[name] for name in reviewed if name not in holds}
    outage = case.get("outage_site")
    if outage:
        holds.update({name: "outage" for name in reviewed if sites[name] == outage})
    candidates = [name for name in reviewed if name not in holds]
    calendar_plants = _calendar_plants(case, candidates, sites)
    overload, calendar = _load(case, calendar_plants)
    evidence = _evidence(case, calendar_plants if case.get("calendar") else candidates, baseline, allowed)
    issues = []

    def flag(reason, owner, action):
        issues.append(blocker("spares", reason, owner, action))

    if not allowed:
        flag(
            "Intended use is outside the noncritical trial.", "Asset owner", "Confirm scope and criticality."
        )
    if not reconciled:
        flag(
            "Source records do not reconcile.",
            "Data owner",
            "Check identity, units, duplicates and opening balance.",
        )
    if inventory.get("carrying_hold"):
        flag(inventory["carrying_hold"], "Inventory planner", "Review movement dates and inventory value.")
    if inventory.get("downtime_hold"):
        flag(inventory["downtime_hold"], "Asset owner", "Review the affected hours.")
    if not candidates:
        flag("No eligible facility.", "Supplier quality", "Review site-specific approvals and dates.")
    if not evidence["lot_reviewed"]:
        flag(
            "Lot and inspection evidence incomplete.",
            "Quality",
            "Match the certificate to this lot and inspection.",
        )
    if not evidence["packet_current"]:
        flag("Independent reviews missing or stale.", "Engineering", "Review the frozen drawing and scope.")
    calendar_hold = None
    if case.get("calendar") and not calendar_plants:
        calendar_hold = (
            "The calendar does not match an eligible delivery site."
            if case["calendar"].get("site")
            else "The calendar has no physical site."
        )
        flag(calendar_hold, "Planner", "Check the site, shifts and transport time for the proposed plant.")
    elif calendar["unbooked"] or calendar["conflicts"] or any(v is None or v > 0 for v in overload.values()):
        flag(
            "Not enough confirmed capacity.", "Planner", "Check the limiting resource or change the due date."
        )
    economics: dict[str, object] = (
        _economics(case)
        if allowed and not discrepancies
        else {
            "break_even_each_cents": None,
            "unallocated_cents": None,
            "local_cents": None,
            "imported_cents": None,
            "simulated_delta_cents": None,
            "realized_savings": None,
            "official_score": None,
        }
    )
    if "source" in case and case["source"] is None:
        cost = case["cost"]
        ceiling, delta = _price_limits(cost) if cost.get("comparable") is True else (None, None)
        economics["assumption_cost"] = {
            "currency": cost["currency"],
            "quantity": cost["quantity"],
            "break_even_each_cents": ceiling,
            "scenario_difference_cents": delta,
        }
    if allowed and not discrepancies and economics["simulated_delta_cents"] is None:
        flag(
            "No comparable supplier price.",
            "Buyer",
            "Leave the price blank to find the limit or test an assumed price.",
        )
    if allowed and not discrepancies and economics["unallocated_cents"] is None:
        flag("Spend is incomplete.", "Buyer", "Enter the total and the amount for each origin record.")
    if inventory["first_shortage"]:
        flag(
            "Inventory falls below the service floor.",
            "Inventory planner",
            "Reconcile demand against receipt dates.",
        )
    scheduled = bool(
        calendar_plants
        and calendar["assignments"]
        and not calendar["unbooked"]
        and not calendar["conflicts"]
        and all(n == 0 for n in overload.values())
        and allowed
    )
    arrival = max((row["available"] for row in calendar["assignments"]), default=0) if scheduled else None
    return {
        **inventory,
        **evidence,
        **economics,
        "uses": uses,
        "scope_eligible": allowed,
        "source_accepted": accepted,
        "source_writes": 0,
        "reconciled": reconciled,
        "baseline_sha256": baseline,
        "selected_use": target if allowed else None,
        "use_sha256": use_hash,
        "source_issues": discrepancies,
        "plant_holds": holds,
        "eligible_plants": candidates if allowed else [],
        "alternatives": _alternatives(case, candidates, calendar_plants, scheduled, not discrepancies)
        if allowed
        else [],
        **({"calendar_hold": calendar_hold} if calendar_hold else {}),
        "overload_min": overload,
        "capacity": calendar,
        "blockers": issues,
        "plan": "hold" if issues else "review",
        "review_plants": reviewed if allowed else [],
        "single_source": allowed and len(qualified_sites) == 1,
        "arrival_min": arrival,
        "supplier_lead_days": (arrival + 1439) // 1440 if arrival is not None else None,
        "on_demand_review": bool(
            scheduled
            and not issues
            and case["stock"].get("service_test") == "pass"
            and case["stock"].get("owner_review")
        ),
    }
