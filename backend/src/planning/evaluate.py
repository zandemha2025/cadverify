"""Map deterministic calculations to the buyer's decision and its evidence."""

from .common import blocker, metric
from .finance import stock_exposure
from .pilot import score, source_check
from .portfolio import portfolio
from .quantities import quantity_report
from .spares import spares
from .tooling import tooling
from .worksheets import reconcile_sheets


def _money(cents):
    if cents is not None:
        return f"{'-' if cents < 0 else ''}{abs(cents) // 100}.{abs(cents) % 100:02d}"


def _stock_metrics(data, scope):
    shortage = data["first_shortage"]
    return [
        metric(
            "First shortage",
            shortage and shortage["day"],
            "day",
            "Confirmed movements",
            scope,
            reason="No shortage during this horizon.",
        ),
        metric(
            "Missing at first shortage",
            shortage and shortage["units"],
            "pieces",
            "Usable stock less service floor",
            scope,
            reason="No shortage during this horizon.",
        ),
        metric("Closing stock", data["end_balance"], "pieces", "Confirmed movements", scope),
    ]


def _spare_metrics(case, data):
    count = f"{case['cost']['quantity']} pieces"
    currency = case["cost"]["currency"]
    scope = f"Drawing {case['baseline']['drawing']} · day {case['review_day']}"
    metrics = _stock_metrics(data, scope)
    if "assumption_cost" in data:
        assumption = data["assumption_cost"]
        count = "1 piece" if assumption["quantity"] == 1 else count
        for field, label, unit in (
            ("break_even_each_cents", "Hypothetical unit threshold", currency + " per piece"),
            ("scenario_difference_cents", "Scenario difference", currency),
        ):
            amount = assumption[field]
            if amount is not None:
                metrics.append(metric(label, _money(amount), unit, "Entered assumptions only", scope, count))
        return metrics
    if not data["scope_eligible"]:
        return []
    incomplete = case["content"]["total_cents"] is None or any(
        row["amount"] is None for row in case["content"]["rows"]
    )
    metrics += [
        metric(
            "Facilities in scope",
            len(data["eligible_plants"]),
            "sites",
            "Site and commodity records",
            scope,
            f"{len(case['plants'])} records",
        ),
        metric(
            "Break-even price",
            _money(data["break_even_each_cents"]),
            currency + " per piece",
            "Baseline less incremental costs",
            scope,
            count,
            "Costs missing or already above baseline.",
        ),
        metric(
            "Estimated difference",
            _money(data["simulated_delta_cents"]),
            currency,
            "Modeled offer",
            scope,
            count,
            "A comparable price and full incremental costs are required.",
        ),
        metric(
            "Unattributed spend",
            _money(data["unallocated_cents"]),
            currency,
            "Origin records",
            scope,
            reason="Supply spend and origin records." if incomplete else None,
        ),
    ]
    for key, value in data["overload_min"].items():
        metrics.append(
            metric(
                key.capitalize() + " shortfall",
                value,
                "min",
                "Demand less available minutes",
                scope,
                f"{len(case['jobs'])} jobs",
                "Resource hours missing.",
            )
        )
    return metrics


def _tool_metrics(case, data):
    site = case["facility"]
    scope = f"Site {site['site']} · day {site['run_day']}"
    pairs = sum(case["accepted_pairs"].values())
    denominator = f"{pairs} accepted pairs"
    metrics = [
        metric(
            "Starts needed",
            data.get("cycles"),
            "cycles",
            "Yield rounded up separately per size",
            scope,
            denominator,
            "Enter a paired yield.",
        ),
        metric(
            "Free time",
            data.get("free_min"),
            "min",
            "Shift less commitments",
            scope,
            reason="Scenario incomplete.",
        ),
        metric(
            "Fee ceiling",
            _money(data.get("affordable_fee_cents")),
            "USD",
            "Target less setup, run and other charges",
            scope,
            denominator,
            "Check each option for different limits, unknown charges or a target already exceeded.",
        ),
    ]
    for option in data.get("options", []):
        name = option["action"].capitalize()
        metrics.extend(
            (
                metric(
                    name + " time", option["required_min"], "min", "Setup, run and downtime", scope, denominator
                ),
                metric(
                    name + " shortfall", option["short_min"], "min", "Required less free time", scope, denominator
                ),
                metric(
                    name + " cost",
                    _money(option["total_cents"]),
                    "USD",
                    "Run, setup, fee and additional charges",
                    scope,
                    denominator,
                    "Unsupported process or missing charges.",
                ),
                metric(
                    name + " over target",
                    _money(option["over_target_cents"]),
                    "USD",
                    "Total less target",
                    scope,
                    denominator,
                    "Comparable total missing.",
                ),
            )
        )
    return metrics


def _portfolio_metrics(case, data):
    ledger = case.get("ledger") or {}
    scope = f"Portfolio · {data['zone']}"
    spend = data["exposure"]["parent"]["spend"]["denominator"]
    no_currency = case.get("suppliers") and not data["finance"]["currency"]
    spend_reason = "No shared currency." if no_currency else "Missing parent identity or spend."
    if data.get("spend_conflicts"):
        spend_reason = "Repeated spend reference. Check the source lines."
    return [
        metric(
            "Jobs placed",
            data["booked_count"],
            "jobs",
            "Simultaneous resource calendars",
            scope,
            f"{len(case['jobs'])} submitted jobs",
        ),
        metric(
            "Simple payback",
            data["payback_years"],
            "years",
            "Capital divided by annual net benefit",
            scope,
            "Assigned demand only",
            data.get("cash_hold") or (
                "No payback." if data["payback_status"] == "none" else "Missing capital or annual cash flow."
            ),
        ),
        metric(
            "Parent concentration",
            data["parent_hhi"],
            "HHI (0–1)",
            "Sum of squared parent spend shares",
            scope,
            f"{spend} spend units" if spend is not None else "No comparable total",
            spend_reason,
        ),
        metric(
            "Modeled benefit",
            _money(data["simulated_benefit_cents"]),
            ledger.get("currency", ""),
            "Baseline less charges after returns and credits",
            ledger.get("period", scope),
            f"{data['accepted']} accepted units" if "accepted" in data else None,
            "Matched baseline and actuals required.",
        ),
    ]


def _reference_matches(sector, case, ref):
    if not ref or not ref["active"]:
        return False
    if sector == "tooling":
        requirements = ref.get("requirements", {})
        return (
            ref["site"] == case["facility"]["site"]
            and requirements.get("process") == case["process"]
            and requirements.get("quantity") == sum(case["accepted_pairs"].values())
            and all(
                (row["mesh"], row["revision"]) == (ref["mesh_hash"], ref["revision"])
                for row in case["uses"]
                if row["fixture"] == case["tool"].get("fixture", row["fixture"])
            )
            and any(row["fixture"] == case["tool"].get("fixture", row["fixture"]) for row in case["uses"])
        )
    return (ref["site"], ref["part_number"], ref["duty"], ref["mesh_hash"], ref["revision"]) in {
        (row["site"], row["part"], row["duty"], row["geometry"], row["revision"])
        for row in case["usages"]
        if row["criticality"] == "noncritical"
        and all(row.get(k) == ref.get(k) for k in ("program", "occurrence", "variant"))
        and row["duty"] == case["scope"]["duty"]
        and row.get("match") == "id"
    }


def evaluate(sector: str, inputs: dict, basis: dict | None = None, *, frozen=None) -> dict:
    if "quantity" in inputs:
        return quantity_report(sector, inputs)
    case = inputs[sector]
    sheets = reconcile_sheets(case, inputs.get("sheets", {}))
    basis = basis or {}
    reference = basis.get("usage")
    bound = reference is None or _reference_matches(sector, case, reference)
    plan = inputs["portfolio"]
    totals = portfolio(plan)
    # Only newly entered plans allow an absent source or transfer. Earlier
    # snapshots reported the empty sum and must retain their exact report.
    record = "transfer" if sector == "tooling" else "source"
    if record in case and case[record] is None and not plan.get("cash"):
        totals["annual_gross_cents"] = None
    if sector == "tooling":
        result = tooling(case)
        bound = bound and not result.get("fixture_gap")
        metrics = _tool_metrics(case, result)
        issues = list(result.get("blockers", []))
        if result.get("missing"):
            issues.append(blocker("yield", "Paired yield unknown.", "Planner", "Enter a yield for this run."))
        elif result["plan"] == "hold" and not issues:
            issues.append(
                blocker(
                    "limits",
                    "No option fits the current constraints.",
                    "Planner",
                    "Compare time, cycles, calendar and total cost for each option.",
                )
            )
        summary = "Check tooling before the run." if issues else "A tooling option fits the modeled limits."
    else:
        result = spares(case, require_match=True, bound=bound)
        if result["scope_eligible"] and plan.get("finance_currency"):
            result["finance"] = stock_exposure(case, result)
        issues = list(result["blockers"])
        metrics = _spare_metrics(case, result)
        summary = "Review supply and inventory." if result["scope_eligible"] else "Use outside this trial."
        if "assumption_cost" in result:
            shortage = result["first_shortage"]
            units = shortage["units"] if shortage else result["end_balance"]
            pieces = f"{units} piece" if units == 1 else f"{units} pieces"
            stock = f"Short by {pieces} on day {shortage['day']}" if shortage else f"Closing stock {pieces}"
            summary = stock + ". Supply and approvals remain on hold."
    if totals["unbooked"] or totals["conflicts"]:
        issues.append(
            blocker(
                "calendar",
                "Portfolio commitments conflict or jobs cannot be placed.",
                "Scheduler",
                "Inspect the first conflict and affected jobs.",
            )
        )
    if totals["charge_conflicts"] or totals["conflicting_candidates"] or totals["supplier_conflicts"]:
        issues.append(
            blocker("duplicate", "Conflicting source records.", "Data owner", "Reconcile duplicate IDs.")
        )
    if any(totals["uncovered"].values()) or totals["unknown_demand"]:
        issues.append(
            blocker("capacity", "Demand has no confirmed source.", "Buyer", "Review qualified capacity.")
        )
    if totals["bom_conflicts"]:
        issues.append(
            blocker(
                "bom",
                "Conflicting or cyclic occurrences.",
                "Design owner",
                "Reconcile the BOM.",
            )
        )
    if totals.get("cash_hold"):
        issues.append(
            blocker("investment", totals["cash_hold"], "Finance", "Check the investment assumptions.")
        )
    if totals.get("spend_conflicts"):
        issues.append(
            blocker(
                "spend_reference",
                "Multiple suppliers use the same spend reference.",
                "Finance",
                "Remove duplicate amounts or enter a distinct source and line for each.",
            )
        )
    if totals.get("finance") and plan.get("suppliers") and not totals["finance"]["currency"]:
        issues.append(
            blocker(
                "currency",
                "Supplier spend currencies differ or are unknown.",
                "Finance",
                "Reconcile currencies before comparing spend.",
            )
        )
    if totals.get("ledger_hold"):
        issues.append(blocker("ledger", totals["ledger_hold"], "Finance", "Reconcile against the source ledger."))
    exception = plan.get("exception")
    if exception and (exception["state"] != "resolved" or totals["stale_exception"]):
        issues.append(blocker("exception", exception["reason"], exception["owner"], exception["action"]))
    assumptions = [
        "Planning exercise only. Entered amounts, capacities, eligibility and evidence are assumptions.",
        "Times are elapsed minutes from one origin. The scheduler tries the first feasible slot in priority order.",
        "Sector and portfolio cases are separate comparisons. Their costs and capacity are never added.",
    ]
    result["reference_matches"] = bound if reference else None
    if inputs.get("returns"):
        if frozen is None:
            raise ValueError("Reopen the original estimate before adding a returned file.")
        trial = score(inputs, frozen, reference)
        result["returned"] = trial
        if not trial["reconciled"]:
            issues.append(
                blocker(
                    "returns",
                    "Returned records need reconciliation.",
                    "Finance",
                    "Review excluded invoices, accepted pairs and missing amounts.",
                )
            )
    if sector == "spares" and reference and any(s.get("controls") for s in basis.get("sources", [])):
        sync = source_check(case, result, basis)
        result["source_check"] = sync
        if sync["issues"] or sync["missing"]:
            issues.append(
                blocker(
                    "reconciliation",
                    "The synchronized files need review.",
                    "Buyer",
                    "Check the linked sources, quantities and invoice exceptions.",
                )
            )
    if reference:
        if not bound:
            issues.append(
                blocker(
                    "scope",
                    "Linked usage differs from this scenario.",
                    "Design owner",
                    "Check site, usage, duty, revision and geometry before comparing.",
                )
            )
        for source in basis.get("sources", []):
            if not source["current"] or source["held"]:
                issues.append(
                    blocker(
                        "source",
                        "A linked source has expired or an inspection is on hold.",
                        "Quality",
                        "Reconcile the source revision and any held lots.",
                    )
                )
        receipts = basis.get("receipts", [])
        metrics.append(
            metric(
                "Reviewed records for linked usage",
                len(receipts),
                "records",
                "Supplier evidence register",
                "Usage revision " + reference["revision"],
                "Authorized planning records only",
            )
        )
        assumptions.append(
            "Supplier references establish provenance only. No quoted price replaces the entered estimates."
        )
        assumptions.append("The part reference is controlled. Its review does not qualify these assumptions.")
        issues.append(
            blocker(
                "reference",
                "Scenario assumptions need independent verification.",
                "Engineering",
                "Compare inputs with the referenced usage and source records.",
            )
        )
    if issues and result["plan"] == "review":
        summary = "Portfolio or source checks remain open."
    return {
        **({"worksheets": sheets} if sheets else {}),
        "status": "hold" if issues else "review",
        "summary": summary,
        "metrics": metrics + _portfolio_metrics(plan, totals),
        "blockers": issues,
        "sector": result,
        "portfolio": totals,
        "assumptions": assumptions,
        "denied_actions": ["qualification", "release", "order", "inventory_change", "post_savings"],
    }
