"""Compare the current, matching reply per invitation. No foreign exchange or missing values inferred."""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import select

from src.db.supplier_evidence import SupplierInvitation
from src.services import supplier_inbox as inbox
from src.services import usage_access as access


def mismatches(manifest: dict, body: dict, today: date) -> list[str]:
    if problem := inbox.fabrication_problem(manifest, body):
        return [problem]
    scope = body.get("scope")
    if not scope:
        return ["Scope and validity unconfirmed"]
    part = manifest["part"]
    reasons = []
    for field, expected in (("quantity", part["quantity"]), ("process", part["process"]),
                            ("revision", manifest["revision"])):
        if scope[field] != expected:
            reasons.append(f"Different {field}")
    if date.fromisoformat(scope["valid_until"]) < today:
        reasons.append("Bid expired")
    if not body.get("lead_basis") or not body.get("terms"):
        reasons.append("Missing lead basis or commercial terms")
    if not scope["charges"] or scope["charges"].get("inspection") is None:
        reasons.append("Incomplete lot charges")
    return reasons


def check_receipt(manifest: dict, body: dict, receipt) -> None:
    scope = body.get("scope")
    if not scope:
        if problem := inbox.fabrication_problem(manifest, body):
            raise ValueError(problem)
        # Earlier unit-only offers have no delivered cost to validate against.
        if receipt.charges is not None:
            raise ValueError("No lot charges were recorded on the named offer.")
        return
    if reasons := mismatches(manifest, body, access.now().date()):
        raise ValueError(" · ".join(reasons))
    if (receipt.valid_until > date.fromisoformat(scope["valid_until"])
            or receipt.charges is None
            or any(Decimal(value) != Decimal(scope["charges"][key]) for key, value in
                   receipt.charges.model_dump().items() if value is not None)
            or receipt.charges.inspection is None):
        raise ValueError("The offered scope, validity or lot charges differ.")
    fabrication = scope.get("fabrication")
    if fabrication and (not receipt.weldment or any(
        Decimal(getattr(receipt.weldment, key)) != Decimal(value)
        for key, value in fabrication["breakdown"].items()
    )):
        raise ValueError("Each operation must match the supplier's price for one assembly.")


async def comparison(session, ctx, usage_id: str) -> dict:
    usage = await access.require_usage(session, ctx, usage_id, "release")
    listings = await session.scalars(select(SupplierInvitation).filter_by(
        org_id=ctx.org_id, usage_id=usage_id).order_by(SupplierInvitation.id))
    grouped = defaultdict(list)
    excluded = []
    as_of = access.now()
    for request in listings:
        offer = await inbox.latest_offer(session, request.id)
        bid = {"invitation": inbox.summary(request, buyer=True),
               "offer": inbox.public_reply(offer) if offer else None}
        if not offer:
            excluded.append({**bid, "reasons": ["No bid"]})
            continue
        try:
            await inbox.current_invitation(session, offer)
        except HTTPException:
            excluded.append({**bid, "reasons": ["Access, reply or approval no longer current"]})
            continue
        body = offer.body
        reasons = mismatches(request.manifest, body, as_of.date())
        if reasons:
            excluded.append({**bid, "reasons": reasons})
            continue
        scope = body["scope"]
        total = Decimal(body["amount"]) * scope["quantity"] + sum(map(Decimal, scope["charges"].values()))
        key = (request.manifest["decision_id"], body["currency"], body["terms"], body["lead_basis"])
        grouped[key].append({**bid, "total": format(total, "f")})
    groups = [{"decision_id": decision, "currency": currency, "terms": terms, "lead_basis": basis,
               "bids": sorted(entries, key=lambda entry: Decimal(entry["total"]))}
              for (decision, currency, terms, basis), entries in sorted(grouped.items())]
    return {"usage_id": usage["id"], "version": usage["version"], "as_of": as_of,
            "groups": groups, "excluded": excluded}
