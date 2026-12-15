"""Calibration with the organization's own actuals: apply, undo, and the overlay
that applies it to future estimates.

A calibration is a per-method pair of factors fitted on the org's matched
actuals (``accuracy_service.proposal``): machine hours for that method are
multiplied by ``hours`` and the cost per part by ``cost``. Applying one records
who applied it and when (``org_calibrations``); Undo marks the newest one undone
(who and when) and the one before it, if any, is in effect again.

The overlay (``apply_org_calibration``) runs on a fresh estimate right after the
engine serializes it, in the live check and in batch / catalog runs:

* the cycle time and the machine line scale by the hours factor (the cost per
  part moves by the machine line's change);
* a "Your actuals" line carries the cost factor's change, so the lines still add
  up to the cost per part;
* assumption ranges move with the cost. A measured range reverts to the
  declared uncertainty because the study did not test the additional change,
* the engine's own numbers are kept on the estimate (``calibration.before``), so
  accuracy is always measured against them and never against the calibration
  fitted on the same actuals.

No calibration applied => the estimate is returned unchanged (same object).
Org-scoped: the overlay only ever reads the caller org's calibration.
"""
from __future__ import annotations

import copy
import logging
import math
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Iterable, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.costing.confidence import band_price, confidence_interval
from src.costing.price_scope import is_outside_twin
from src.db.models import OrgCalibration

logger = logging.getLogger("cadverify.calibration")

CAL_DRIVER = "your_actuals_cost"


async def active_calibration(session: AsyncSession, org_id: str) -> Optional[OrgCalibration]:
    """The calibration in effect for the org: its newest applied one, else None."""
    return (await session.execute(
        select(OrgCalibration)
        .where(OrgCalibration.org_id == org_id, OrgCalibration.status == "applied")
        .order_by(OrgCalibration.applied_at.desc(), OrgCalibration.id.desc())
        .limit(1)
    )).scalar_one_or_none()


async def history(session: AsyncSession, org_id: str, limit: int = 20) -> list[OrgCalibration]:
    return list((await session.execute(
        select(OrgCalibration)
        .where(OrgCalibration.org_id == org_id)
        .order_by(OrgCalibration.applied_at.desc(), OrgCalibration.id.desc())
        .limit(limit)
    )).scalars().all())


async def _emails(session: AsyncSession, ids: Iterable[Optional[int]]) -> dict[Optional[int], str]:
    from src.db.models import User

    ids = {i for i in ids if i}
    if not ids:
        return {}
    rows = (await session.execute(select(User.id, User.email).where(User.id.in_(ids)))).all()
    return {i: e for i, e in rows}


def _iso(dt) -> Optional[str]:
    return dt.isoformat() if dt else None


async def public_history(session: AsyncSession, org_id: str) -> list[dict]:
    rows = await history(session, org_id)
    who = await _emails(session, {r.applied_by for r in rows} | {r.undone_by for r in rows})
    active = next((r for r in rows if r.status == "applied"), None)
    return [
        {
            "id": r.ulid,
            "status": r.status,
            "in_effect": active is not None and r.id == active.id,
            "factors": r.factors or {},
            "basis": r.basis or {},
            "applied_at": _iso(r.applied_at),
            "applied_by": who.get(r.applied_by),
            "undone_at": _iso(r.undone_at),
            "undone_by": who.get(r.undone_by),
        }
        for r in rows
    ]


async def apply(session: AsyncSession, org_id: str, user_id: Optional[int],
                processes: Optional[list[str]] = None) -> OrgCalibration:
    """Apply the factors the org's actuals support now (recomputed here, never
    taken from the request) for ``processes`` (default: every one offered).

    Methods calibrated earlier and not named keep their factors. Raises
    ``ValueError`` when nothing can be applied, with the reason in words.
    """
    from src.services import accuracy_service as acc

    rows = await acc.comparisons(session, org_id, acc.Scope())
    prop = acc.proposal(rows)
    if not prop["enough"]:
        raise ValueError(
            f"{prop['parts']} parts with actuals; {prop['min_parts']} or more are needed before a calibration can be applied."
        )
    offered = {}
    for p in prop["processes"]:
        if processes and p["process"] not in processes:
            continue
        h = p["hours"]["factor"] if p["hours"]["offer"] else None
        c = p["cost"]["factor"] if p["cost"]["offer"] else None
        if h is None and c is None:
            continue
        offered[p["process"]] = {
            "hours": h,
            "cost": c,
            "hours_n": p["hours"]["n"],
            "cost_n": p["cost"]["n"],
            "hours_parts": p["hours"]["parts"],
            "cost_parts": p["cost"]["parts"],
            "hours_before_pct": p["hours"].get("before_pct"),
            "hours_after_pct": p["hours"].get("after_pct"),
            "cost_before_pct": p["cost"].get("before_pct"),
            "cost_after_pct": p["cost"].get("after_pct"),
        }
    if not offered:
        raise ValueError("Nothing to apply: no method has a change that makes ScaleCAD more accurate on your parts.")
    current = await active_calibration(session, org_id)
    factors = dict((current.factors or {}) if current else {})
    # A method whose factors are already in effect isn't applied again.
    offered = {p: f for p, f in offered.items() if not same_factors(factors.get(p), f)}
    if not offered:
        raise ValueError("Nothing new to apply: the calibration in effect already has these changes.")
    factors.update(offered)
    row = OrgCalibration(
        org_id=org_id,
        factors=factors,
        basis={"parts": prop["parts"], "applied_processes": sorted(offered), "previous": current.ulid if current else None},
        status="applied",
        applied_by=user_id,
        applied_at=datetime.now(timezone.utc),
    )
    session.add(row)
    await session.flush()
    return row


def same_factors(a: Optional[dict], b: Optional[dict], tol: float = 5e-4) -> bool:
    """True when two per-method factor pairs are the same (hours and cost, None == None)."""
    if not a or not b:
        return False
    for k in ("hours", "cost"):
        x, y = a.get(k), b.get(k)
        if (x is None) != (y is None):
            return False
        if x is not None and y is not None and abs(float(x) - float(y)) > tol:  # both set or neither
            return False
    return True


async def undo(session: AsyncSession, org_id: str, user_id: Optional[int]) -> Optional[OrgCalibration]:
    """Undo the calibration in effect; returns it (now undone), or None if none was applied."""
    current = await active_calibration(session, org_id)
    if current is None:
        return None
    current.status = "undone"
    current.undone_by = user_id
    current.undone_at = datetime.now(timezone.utc)
    await session.flush()
    return current


# ---------------------------------------------------------------------------
# The overlay on a fresh estimate
# ---------------------------------------------------------------------------


def _num(v) -> Optional[float]:
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError, OverflowError):
        return None
    return f if math.isfinite(f) else None


def _pct(f: float) -> str:
    d = round((f - 1.0) * 100)
    return f"{'+' if d > 0 else ''}{d}%"


def _price(value: Decimal) -> Decimal:
    # Persist the same four places as the engine. A reduction below a tenth
    # of a cent can need extra places to keep the unit price above zero.
    step = Decimal("0.000001") if abs(value) < Decimal("0.001") else Decimal("0.0001")
    return value.quantize(step, rounding=ROUND_HALF_UP)


def overlay(result: dict, factors: dict, *, calibration_id: str, applied_at: Optional[str]) -> dict:
    """Apply per-method factors to a serialized decision report. Pure; returns a new dict."""
    if not factors or not isinstance(result, dict) or not result.get("estimates"):
        return result
    # Two lots can share a driver list until the report is serialized.
    out = copy.deepcopy({k: v for k, v in result.items() if k != "estimates"})
    out["estimates"] = [copy.deepcopy(row) for row in result["estimates"]]
    adjusted: dict[tuple[str, str, float], list[dict]] = {}
    for est in out.get("estimates") or []:
        if is_outside_twin(est):
            continue
        f = factors.get(est.get("process"))
        if not f:
            continue
        h = _num(f.get("hours"))
        c = _num(f.get("cost"))
        if (h is None or h <= 0) and (c is None or c <= 0):
            continue
        unit0 = _num(est.get("unit_cost_usd"))
        if unit0 is None or unit0 <= 0:
            continue
        drivers = est.get("drivers") or []
        cycle = next((d for d in drivers if d.get("name") == "cycle_time"), None)
        machine = next((d for d in drivers if d.get("name") == "machine_cost"), None)
        conf = est.get("confidence") or {}
        measured = conf.get("validated") or conf.get("method") == "measured-residual"
        band = _num(est.get("est_error_band_pct"))
        if measured and (band is None or band <= 0):
            continue
        items = est.get("line_items")
        raw_machine = _num((machine or {}).get("value"))
        machine_line = _num(items.get("machine")) if isinstance(items, dict) else None
        variable = _num(est.get("variable_cost_usd"))
        before = {
            "unit_cost_usd": unit0,
            "variable_cost_usd": variable,
            "cycle_time_hr": _num((cycle or {}).get("value")),
            "machine_cost_usd": raw_machine,
            "machine_line_usd": machine_line,
            "low_usd": _num(conf.get("low_usd")),
            "high_usd": _num(conf.get("high_usd")),
            "point_usd": _num(conf.get("point_usd")),
        }
        base = Decimal(str(unit0))
        hours = h if h and h > 0 and before["cycle_time_hr"] is not None else None
        moved = base
        if hours and raw_machine is not None:
            # The price moves by the change in the actual cost line. Driver
            # values may have been printed at a different precision.
            original = Decimal(str(machine_line if machine_line is not None else raw_machine))
            moved += _price(original * Decimal(str(hours))) - original
        unit = _price(moved * Decimal(str(c))) if c and c > 0 else _price(moved)
        if unit <= 0:
            continue
        if hours and cycle is not None:
            n_h = f.get("hours_parts") or f.get("hours_n")
            note = f" × {hours:g} from your actuals on {n_h} parts ({_pct(hours)} machine time)"
            cycle["value"] = round(cycle["value"] * hours, 6)
            cycle["source"] = f"{cycle.get('source') or ''}{note}"
            cycle["provenance"] = "SHOP"
            if machine is not None and raw_machine is not None:
                machine["value"] = float(_price(Decimal(str(raw_machine)) * Decimal(str(hours))))
                machine["source"] = f"{machine.get('source') or ''}{note}"
                machine["provenance"] = "SHOP"
                if isinstance(items, dict) and machine_line is not None:
                    items["machine"] = float(Decimal(str(machine_line)) + moved - base)
                if variable is not None:
                    est["variable_cost_usd"] = float(Decimal(str(variable)) + moved - base)
        if c and c > 0:
            n_c = f.get("cost_parts") or f.get("cost_n")
            delta = float(unit - moved)
            drivers.append({
                "name": CAL_DRIVER,
                "value": delta,
                "unit": "$",
                "provenance": "SHOP",
                "source": f"cost per part × {c:g} from your actuals on {n_c} parts ({_pct(c)})",
                "error_band_pct": None,
            })
            est["drivers"] = drivers
            if isinstance(items, dict):
                items["your_actuals"] = delta
        est["unit_cost_usd"] = float(unit)
        r = float(unit / base)
        if measured and band is not None:
            # The original holdout did not test this second adjustment.
            revised = confidence_interval(est["unit_cost_usd"], assumption_band_pct=band).to_dict()
            revised["basis"] = f"Declared ±{band:g}% range. The shop adjustment has no held-out measurement."
            est["confidence"] = revised
        elif conf:
            for k in ("low_usd", "high_usd", "point_usd"):
                if _num(conf.get(k)) is not None:
                    conf[k] = band_price(conf[k] * r)
            conf["basis"] = f"{conf.get('basis') or ''}; moved with your calibration ({_pct(r)})"
        est["calibration"] = {
            "id": calibration_id,
            "applied_at": applied_at,
            "hours_factor": h,
            "cost_factor": c,
            "before": before,
        }
        adjusted.setdefault((est["process"], str(est.get("quantity")), unit0), []).append(est)

    decision = out.get("decision")
    if isinstance(decision, dict) and adjusted:
        for field in ("recommendation", "if_redesigned"):
            for q, pick in (decision.get(field) or {}).items():
                _copy_adjustment(adjusted, pick, q)
        for q, pair in (decision.get("options") or {}).items():
            for side in ("in_house", "outside"):
                _copy_adjustment(adjusted, (pair or {}).get(side), q)
        decision["calibration_note"] = (
            "Costs and machine time for calibrated methods include your calibration. "
            "The pick per quantity is the engine's, made before calibration."
        )
    out["calibration"] = {"id": calibration_id, "applied_at": applied_at,
                          "processes": sorted({p for p, _, _ in adjusted}), "outside_twins_unchanged": True}
    return out


def _copy_adjustment(adjusted: dict, pick: dict | None, quantity: object) -> None:
    """Project one adjusted estimate onto its original selection. Never borrow another grade."""
    if not pick or is_outside_twin(pick):
        return
    prior = _num(pick.get("unit_cost_usd"))
    if prior is None or prior <= 0:
        return
    matches = adjusted.get((pick.get("process"), str(quantity), prior), [])
    if grade := pick.get("material"):
        matches = [row for row in matches if row.get("material") == grade]
    if len(matches) != 1:
        return
    row = matches[0]
    pick["unit_cost_usd"] = row["unit_cost_usd"]
    for field in ("low_usd", "high_usd"):
        if (old := _num(pick.get(field))) is not None:
            bound = _num((row.get("confidence") or {}).get(field))
            pick[field] = bound if bound is not None else band_price(old * row["unit_cost_usd"] / prior)


async def apply_org_calibration(session: Optional[AsyncSession], org_id: Optional[str], result: dict) -> dict:
    """The served-path hook: the org's calibration on a fresh estimate, or the estimate unchanged.

    Never fails the estimate: a read or overlay error logs and returns the
    engine's numbers untouched.
    """
    if not isinstance(session, AsyncSession) or not isinstance(org_id, str) or not org_id or not isinstance(result, dict):
        return result
    try:
        # A savepoint, so a failed read never aborts the caller's transaction.
        async with session.begin_nested():
            cal = await active_calibration(session, org_id)
        if not isinstance(cal, OrgCalibration) or not isinstance(cal.factors, dict) or not cal.factors:
            return result
        return overlay(result, cal.factors, calibration_id=cal.ulid, applied_at=_iso(cal.applied_at))
    except Exception:
        logger.warning("calibration overlay failed for org %s; estimate served uncalibrated", org_id, exc_info=True)
        return result
