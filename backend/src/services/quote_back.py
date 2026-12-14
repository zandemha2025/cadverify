"""Collect supplier prices against exactly what the buyer shared.

A link grants access, not a verified supplier identity. Keep incoming answers
append-only and outside calibration until the buyer independently checks and
imports the evidence. Never let public responses overwrite actuals.
"""
from __future__ import annotations

import hashlib
import json
import re
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.db.models import CostDecision, GroundTruthRecordRow
from src.services import groundtruth_service, notification_service, share_links, supplier_links

_MAX_NOTE = 500
_MAX_TEXT = 120


def _quote_dollars(unit_cost: float) -> str:
    """Match the buyer's supplierDollars display without rounding the stored quote."""
    amount = Decimal(str(unit_cost)).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)
    whole, fraction = f"{amount:,f}".split(".")
    return f"${whole}.{fraction.rstrip('0').ljust(2, '0')}"


def _clean_text(value: Any, limit: int) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > limit or "\x00" in value:
        raise ValueError(f"Use plain text up to {limit} characters.")
    return value.strip() or None


async def submit_quote_back(
    session: AsyncSession, short_id: str, payload: dict[str, Any],
) -> dict[str, Any]:
    """Record one vendor quote against the decision behind ``short_id``.

    Validates, ingests a ground-truth record for the sharer's org, emits the
    owner notification, commits. Raises ValueError with plain words on bad
    input (the route maps it to 422) and lets share_links' 404/410 for dead
    links propagate untouched.
    """
    d = (
        await session.execute(select(CostDecision).where(CostDecision.share_short_id == short_id).with_for_update())
    ).scalar_one_or_none()
    d = share_links.public_or_raise(d, "Shared cost decision not found")
    await supplier_links.require_record(session, d)

    raw_cost = payload.get("unit_cost_usd")
    if isinstance(raw_cost, bool) or not isinstance(raw_cost, (int, float, str)):
        raise ValueError("unit_cost_usd must be a number (dollars per part)")
    try:
        unit_cost = float(raw_cost)
    except (TypeError, ValueError, OverflowError):
        raise ValueError("unit_cost_usd must be a number (dollars per part)") from None
    if not 0.0001 <= unit_cost <= 10_000_000.0:
        raise ValueError("unit_cost_usd must be between $0.0001 and $10,000,000")

    req = supplier_links.frozen_request(d)
    if not req or not supplier_links.quotable(d):
        raise ValueError("Ask the buyer for a new link with a quantity and material.")
    quantity = payload.get("quantity", req["quantity"])
    if type(quantity) is not int or quantity != req["quantity"]:
        raise ValueError("Quote the quantity shown in this request.")
    process = payload.get("process", req["process"])
    if not isinstance(process, str) or process not in groundtruth_service.KNOWN_PROCESSES:
        raise ValueError("Choose the manufacturing process you are quoting.")
    if req["process"] and process != req["process"]:
        raise ValueError("Quote the process requested by the buyer.")

    lead_days = payload.get("lead_days")
    if lead_days is not None:
        if not isinstance(lead_days, int) or isinstance(lead_days, bool) or not 1 <= lead_days <= 3650:
            raise ValueError("lead_days must be 1-3650 days")

    shop = _clean_text(payload.get("shop_name"), _MAX_TEXT)
    contact = _clean_text(payload.get("contact"), _MAX_TEXT)
    note = _clean_text(payload.get("note"), _MAX_NOTE)
    # The decision lock serializes retries and revocation. Store no bearer token.
    fingerprint = json.dumps([short_id, process, quantity, unit_cost, lead_days, shop, contact, note])
    receipt = hashlib.sha256(fingerprint.encode()).hexdigest()
    response = {
        "ok": True, "quantity": quantity, "process": process,
        "message": "Thank you — the buyer received your quote.",
    }
    existing = (await session.execute(
        select(GroundTruthRecordRow.id).where(
            GroundTruthRecordRow.org_id == d.org_id,
            GroundTruthRecordRow.part_id == d.mesh_hash,
            GroundTruthRecordRow.source == groundtruth_service.PUBLIC_QUOTE_SOURCE,
            GroundTruthRecordRow.vendor_quote_id == receipt,
        ).limit(1)
    )).first()
    if existing:
        return response

    # Generic ingest would replace earlier evidence with the same shop and scope.
    digest = d.mesh_hash if re.fullmatch(r"[a-fA-F0-9]{64}", d.mesh_hash) else None
    buyer_note = supplier_links.shows(d)["note"]
    notes = "\n".join(line for line in (
        f"Material · {req['material']}",
        *req.get("specs", []),
        f"Buyer note · {buyer_note}" if buyer_note else None,
        f"Supplier lead time · {lead_days} days" if lead_days else None,
        f"Supplier contact · {contact}" if contact else None,
        f"Supplier note · {note}" if note else None,
    ) if line)
    session.add(GroundTruthRecordRow(
        org_id=d.org_id, user_id=None, part_id=d.mesh_hash, process=process,
        quantity=quantity, actual_unit_cost_usd=unit_cost, shop=shop,
        material_class=d.result_json["material_class"], source_type="quote",
        source=groundtruth_service.PUBLIC_QUOTE_SOURCE, stand_in=True,
        evidence_sha256=digest, match_basis="file_hash" if digest else None,
        vendor_quote_id=receipt,
        notes=notes,
    ))
    price = _quote_dollars(unit_cost)
    await notification_service.emit_notification(
        session,
        org_id=d.org_id,
        kind="quote.received",
        title=f"Unverified quote: {shop or 'a vendor'} — {price} each at {quantity:,}",
        body=(f"{d.filename or 'a shared part'}: {process} via share link, "
              f"{price} per part at quantity {quantity:,}"
              + (f", lead {lead_days} days" if lead_days else "")
              + ". Review the reply in Shop, Actual costs. This reply is excluded from calibration."),
        dest="records",
        source_type="cost_decision",
        source_id=str(d.ulid),
        metadata={"unit_cost_usd": unit_cost, "quantity": quantity,
                  "lead_days": lead_days, "vendor_quote_id": receipt, "process": process},
    )
    await session.commit()
    return response
