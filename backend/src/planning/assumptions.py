"""Checks for new planning inputs. A saved snapshot still replays its original assumptions."""

from .finance import route_cost_issue
from .spares import _inventory


def _portfolio(plan):
    for job in plan.get("jobs", []):
        if "qualified" not in job:
            return "Confirm whether each workshop job is qualified. Choose no if unknown."
        if "material_ready" not in job:
            return "Enter each workshop job's material ready minute, or mark it unknown."
    ledger = plan.get("ledger")
    if ledger and not {"comparable", "disputed", "cancelled"}.issubset(ledger):
        return "Confirm comparable terms, disputes and cancellations before comparing the ledger."
    return route_cost_issue(plan)


def _spares(case):
    if any("confirmed" not in row for row in case.get("movements", [])):
        return "Mark each stock movement as confirmed or unconfirmed. Use yes or no in the CSV."
    if "comparable" not in case.get("cost", {}):
        return "Confirm whether the spare costs cover the same quantity and terms. Choose no if unknown."
    if case.get("source") and "total_cents" not in case["source"]:
        return "Enter the spare source total or mark it unknown."
    for site in case.get("plants", []):
        if site.get("status") == "active" and (
            not site.get("qualification") or not site.get("qualified_site") or "valid_from" not in site
        ):
            return "Enter each active plant's qualification, site and start day or mark its status unknown."


def _tooling(case):
    for use in case.get("uses", []):
        if "match" not in use or "approved_fixtures" not in use:
            return "State the match and approved fixtures for each use. Choose missing and none if unknown."
        if use["match"] == "id" and "fixture_revision" not in use:
            return "Enter the fixture revision for each matched use or mark it unknown."
    site = case.get("facility") or {}
    if site.get("status") == "active" and "permissions" not in site:
        return "List permitted work for the active tooling site or mark the site unknown."
    transfer = case.get("transfer") or {}
    if transfer.get("received") and "state" not in transfer:
        return "Confirm the shipment status before recording receipt of a fixture."
    if any(not {"disputed", "cancelled"}.issubset(row) for row in case.get("invoices", [])):
        return "Confirm disputes and cancellations for each tooling invoice."


def confirmation_gaps(inputs: dict) -> dict[str, str]:
    gaps = {}
    for section, check in (("portfolio", _portfolio), ("spares", _spares), ("tooling", _tooling)):
        if section in inputs and (message := check(inputs[section])):
            gaps[section] = message
    return gaps


def require_confirmations(inputs: dict) -> None:
    gaps = confirmation_gaps(inputs)
    if gaps:
        raise ValueError(next(iter(gaps.values())))
    case = inputs.get("spares")
    if case and case.get("source") is None and case.get("movements"):
        # Sourced exercises reconcile disputed rows separately. An entered balance
        # must not silently leave out a conflicting movement.
        inventory = _inventory(case)
        conflicts = set(inventory["conflict_ids"])
        locations = set(inventory["location_conflicts"])
        for index, row in enumerate(case["movements"], 1):
            if row["id"] in locations:
                raise ValueError(f"Stock movement {index} must match the opening stock location.")
            if row["id"] in conflicts:
                raise ValueError(
                    f"Check stock movement {index}. Use negative quantities for issues, reservations, "
                    "backorders and obsolete stock. Use positive quantities for receipts and returns. "
                    "Check the ID and any linked reservation or reversal."
                )


def validation_message(body, errors) -> str:
    """Pydantic locations can include arbitrary worksheet or size keys. Return only fixed text."""
    body = body if isinstance(body, dict) else {}
    inputs = body.get("inputs")
    inputs = inputs if isinstance(inputs, dict) else {}
    quantity = inputs.get("quantity", body)
    kind = quantity.get("kind") if isinstance(quantity, dict) else None
    fields = {key for error in errors for key in error.get("loc", ()) if isinstance(key, str)}
    if "quantity" in inputs or "kind" in body:
        if kind == "stock":
            return "Check stock quantities and day order. Use whole pieces and increasing days after day zero."
        if kind == "pairs":
            return "Check pair demand, yield from 1 to 100 and capacity. Enter starts or a shift."
        return "Choose a stock or pair quantity check."
    if fields & {"jobs", "calendars", "material_ready"}:
        return "Check job durations, qualification and material readiness against the equipment calendar."
    if body.get("sector") == "spares" or "spares" in inputs:
        if fields & {"cost", "content", "total_cents"}:
            return "Check spare costs, currency and quantity. Enter whole cents or leave unknown amounts blank."
        if "movements" in fields:
            return "Check each stock movement's ID, day, signed quantity and confirmation."
        return "Check the spare part, its drawing, stock and intended use. Use whole pieces and days."
    if body.get("sector") == "tooling" or "tooling" in inputs:
        if fields & {"cost_cents_per_start", "setup_cents_per_size", "target_cents_per_pair", "fee_cents"}:
            return "Check tooling costs and target per pair. Enter whole cents or leave unknown amounts blank."
        return "Check fixture and pair IDs, accepted pairs, yield from 1 to 100 and whole shift minutes."
    return "Check the planning request, selected version and required fields."
