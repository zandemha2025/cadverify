"""The pilot report: one page for the person who decides what to make in-house.

It leads with the run's own answer, word for word and number for number as the
run page says it ("Make 20 parts in-house: save $398,445 a year against what
you pay today", ``catalog_run_service.make_or_buy_answer``), how many parts it
covers ("28 of 298 checked; 270 not checked", each not-checked part listed with
why) and what the prices assume (your machines' running rates, the rates, where
buy prices come from). Then, for a set of parts (one catalog run, or every part
the organization checked): how many parts, sorted into make in-house / buy
outside / needs a new machine / can't be made as drawn; the machine hours the
in-house parts need against each machine's hours a year, and which machines
would be overloaded; the biggest wins, against what you pay today where you
gave a price; the decisions recorded and who recorded them (by name); and how
close ScaleCAD came to the organization's own actuals, shown only with enough
actuals and saying what it compares, with the caveats that apply.

Every figure is ScaleCAD's engine output or the organization's own numbers;
nothing is extrapolated past what was checked. The same dict feeds the
printable page in the app and the PDF (WeasyPrint, as the cost report).
"""
from __future__ import annotations

import asyncio
import logging
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional, cast

from jinja2 import Environment, FileSystemLoader, select_autoescape
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.costing.price_scope import display_decision
from src.money import headline_saving, unit_dollars
from src.services import accuracy_service as acc

logger = logging.getLogger("cadverify.pilot_report")

_TEMPLATE_DIR = Path(__file__).resolve().parent.parent / "templates" / "pdf"
_pdf_semaphore = asyncio.Semaphore(2)
ALL_PARTS_QUANTITY = 100
MAX_WINS = 5
MAX_DECISIONS = 50

BUCKET_ORDER = ("in_house", "outside", "new_machine", "cant_make")


class ReportHeld(ValueError):
    """The run has an unavailable or ambiguous price. Do not export its totals."""


class ReportNotFound(LookupError):
    """The run isn't the caller org's, or doesn't exist."""


def _num(v) -> Optional[float]:
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError, OverflowError):
        return None
    return f if math.isfinite(f) else None


# One mesh can have several materials and runs. Keep each row with its exact decision.
Reports = dict[tuple[str, str], dict]


def wins(rows: list[dict], records: Reports) -> list[dict]:
    """In-house parts that cost less to make than to buy, largest saving first.

    Against what you pay today where the part has a current price (the run's own
    saving: price - make, times the quantity, ``vs`` "you" or "parts_list");
    else against the cheapest outside route, both ScaleCAD estimates at the same
    quantity (decision.options, ``vs`` "model"). A part recorded as bought is
    never a win; a part without both sides is never counted.
    """
    from src.services.catalog_run_service import is_decided_buy, purchase_saving

    out = []
    for r in rows:
        if r.get("bucket") != "in_house" or r.get("tie") or is_decided_buy(r):
            continue
        qty = r.get("quantity")
        if isinstance(qty, bool) or not isinstance(qty, int) or qty <= 0:
            continue
        make = m if isinstance(m := r.get("make"), dict) else {}
        saving = r.get("saving") if isinstance(r.get("saving"), dict) else None
        price = r.get("current_price") if isinstance(r.get("current_price"), dict) else None
        if r.get("current_price") is not None:
            if price is None or saving is None:
                continue
            inside = _num(make.get("unit_cost_usd"))
            outside = _num(price.get("usd_each"))
            total = _num(saving.get("total"))
            if inside is None or outside is None or inside < 0 or outside <= inside:
                continue
            _, expected = purchase_saving(inside, outside, qty, price.get("lot"))
            if total is None or expected <= 0 or round(total, 2) != expected:
                continue
            out.append({
                "file_name": r.get("filename"), "part_number": r.get("part_number"), "part_key": r.get("part_key"),
                "cost_decision_id": r.get("cost_decision_id"),
                "quantity": qty, "process": make.get("process"),
                "machine": (r.get("route") or {}).get("machine") or make.get("machine"),
                "in_house_each": inside,
                "outside_each": outside, "outside_process": None,
                "vs": saving.get("vs") or price.get("source"),
                "saving_total": expected, "hours_total": r.get("hours_total"),
            })
            continue
        report = records.get((r.get("part_key") or "", r.get("cost_decision_id") or ""))
        if not report:
            continue
        options = (display_decision(report) or {}).get("options") or {}
        opt = options.get(str(r.get("quantity"))) or options.get(r.get("quantity"))
        if not opt:
            continue
        ins, outs = opt.get("in_house") or {}, opt.get("outside") or {}
        a, b = _num(ins.get("unit_cost_usd")), _num(outs.get("unit_cost_usd"))
        if a is None or b is None or a < 0 or b <= a or not math.isfinite((b - a) * qty):
            continue
        _, total = purchase_saving(a, b, qty)
        if total <= 0:
            continue
        out.append({
            "file_name": r.get("filename"),
            "part_number": r.get("part_number"),
            "part_key": r.get("part_key"),
            "cost_decision_id": r.get("cost_decision_id"),
            "quantity": qty,
            "process": ins.get("process"),
            "machine": (r.get("route") or {}).get("machine") or ins.get("machine"),
            "in_house_each": a,
            "outside_each": b,
            "outside_process": outs.get("process"),
            "vs": "model",
            "saving_total": total,
            "hours_total": r.get("hours_total"),
        })
    out.sort(key=lambda w: -w["saving_total"])
    return out[:MAX_WINS]


def machine_hours(rows: list[dict]) -> list[dict]:
    """In-house machine hours per machine (only parts with a machine time; a part recorded as bought adds none)."""
    from src.services.catalog_run_service import is_decided_buy

    by: dict[str, dict] = {}
    for r in rows:
        if r.get("bucket") != "in_house" or is_decided_buy(r) or _num(r.get("hours_total")) is None:
            continue
        route = r.get("route") or {}
        name = route.get("machine") or route.get("process") or "Your machines"
        m = by.setdefault(name, {"machine": name, "process": route.get("process"), "hours": 0.0, "parts": 0})
        m["hours"] = round(m["hours"] + float(r["hours_total"]), 4)
        m["parts"] += 1
    return sorted(by.values(), key=lambda m: -m["hours"])


async def _rows_for_all_parts(session: AsyncSession, org_id: str) -> tuple[list[dict], dict[str, dict]]:
    """Every part's row from its newest record, at its yearly quantity when the record priced it (else
    the quantity its page opens at), with what you pay today and the outcome recorded on it."""
    from src.db.models import PartContext
    from src.services.catalog_run_service import _org_machines, derive_part_row
    from src.services.machine_load_service import load_quantity

    records = await acc.latest_records(session, org_id)
    machines = await _org_machines(session, org_id)
    facts = {k: (v, p) for k, v, p in (await session.execute(
        select(PartContext.mesh_hash, PartContext.annual_volume, PartContext.buy_price)
        .where(PartContext.org_id == org_id))).all()}
    rows = []
    for key, rec in records.items():
        yearly, price = facts.get(key, (None, None))
        qty, basis = load_quantity(rec["result_json"] or {}, yearly, ALL_PARTS_QUANTITY)
        meta = {"part_number": rec.get("label")} if rec.get("label") else {}
        if basis == "yearly":
            meta["quantity"] = qty
        row = derive_part_row(
            item={"ulid": rec["id"], "filename": rec["filename"], "status": "completed",
                  "error_message": None, "duration_ms": None},
            analysis=None,
            decision={"ulid": rec["id"], "mesh_hash": key, "result_json": rec["result_json"]},
            meta=meta or None,
            machines=machines,
            default_quantity=qty,
            buy_price=price if isinstance(price, dict) else None,
        )
        row["outcome"] = rec.get("user_disposition")
        rows.append(row)
    rows.sort(key=lambda r: (r.get("filename") or "").lower())
    return rows, records


async def selected_run(session: AsyncSession, org_id: str, run_id: str):
    """Use the board's own decision IDs, including individual bodies in a split file."""
    from src.db.models import Batch, CostDecision
    from src.services.catalog_run_service import build_board
    from src.services.cost_decision_service import current_price_clause

    batch = await session.scalar(select(Batch).filter_by(ulid=run_id, org_id=org_id))
    if batch is None:
        raise ReportNotFound(run_id)
    board = await build_board(session, batch)
    keys = {r["part_key"] for r in board["rows"] if r.get("part_key")}
    ids = {r["cost_decision_id"] for r in board["rows"] if r.get("cost_decision_id")}
    records = {}
    if ids:
        query = select(CostDecision.mesh_hash, CostDecision.ulid, CostDecision.result_json,
                       CostDecision.created_at, CostDecision.filename, CostDecision.label).where(
            CostDecision.org_id == org_id, CostDecision.ulid.in_(ids), current_price_clause())
        for mesh, uid, result, created, filename, label in await session.execute(query):
            records[uid] = {"mesh": mesh, "id": uid, "filename": filename, "label": label,
                            "created_at": created.isoformat(), "result_json": result or {}}
    by_key = {}
    unavailable = set()
    for row in board["rows"]:
        key, uid = row.get("part_key"), row.get("cost_decision_id")
        if not uid:
            continue
        source = records.get(uid)
        if not key or not source or source["mesh"] != key or (key in by_key and by_key[key]["id"] != uid):
            unavailable.add(key)
        else:
            by_key[key] = source
    for key in unavailable:
        by_key.pop(key, None)
    return batch, board, acc.Scope(run_id=run_id, keys=keys, records=by_key), bool(unavailable)


async def _decisions(session: AsyncSession, org_id: str, parts: list[dict]) -> list[dict]:
    from src.db.models import CostDecision
    from src.services.cost_decision_service import (
        DISPOSITION_LABELS,
        current_price_clause,
    )

    lines: dict[tuple[str, str], list[dict]] = {}
    for part in parts:
        if part.get("part_key") and part.get("cost_decision_id"):
            lines.setdefault((part["part_key"], part["cost_decision_id"]), []).append(part)
    if not lines:
        return []
    rows = (await session.execute(
        select(CostDecision.mesh_hash, CostDecision.filename, CostDecision.user_disposition,
               CostDecision.disposition_note, CostDecision.disposition_updated_at,
               CostDecision.disposition_updated_by_user_id, CostDecision.disposition_basis,
               CostDecision.approval_status, CostDecision.approved_by_user_id, CostDecision.approved_at,
               CostDecision.approval_note, CostDecision.stale_at, CostDecision.stale_reason, CostDecision.ulid)
        .where(CostDecision.org_id == org_id, CostDecision.ulid.in_([uid for _, uid in lines]),
               CostDecision.user_disposition.isnot(None), current_price_clause())
    )).all()
    from src.services import signoff_service as so

    # "By" is the person's name, as "Signed off" is (op-21); the email only when no name is known.
    who = await so.names_for(session, [r[5] for r in rows])
    signers = await so.names_for(session, [r[8] for r in rows])
    now = datetime.now(timezone.utc)
    out = []
    for (key, filename, disp, note, at, by, basis,
         approval, signer, signed_at, signoff_note, stale_at, stale_reason, uid) in rows:
        matching = lines.get((key, uid))
        if not matching:
            continue
        meta = matching[0]
        if stale_at is not None and stale_at.tzinfo is None:
            stale_at = stale_at.replace(tzinfo=timezone.utc)
        signoff = so.signoff_for_rows({
            "user_disposition": disp, "disposition_basis": basis,
            "approval_status": approval, "approved_by_user_id": signer,
            "approved_at": signed_at.isoformat() if signed_at else None, "approval_note": signoff_note,
            "is_stale": stale_at is not None and stale_at <= now, "stale_reason": stale_reason,
            "stale_at": stale_at.isoformat() if stale_at else None}, signers, matching)
        out.append({
            "part_key": key,
            "cost_decision_id": uid,
            "file_name": meta.get("filename") or filename,
            "part_number": meta.get("part_number"),
            "decision": DISPOSITION_LABELS.get(disp, disp),
            "code": disp,
            "process": (basis or {}).get("process") if isinstance(basis, dict) else None,
            "quantity": (basis or {}).get("quantity") if isinstance(basis, dict) else None,
            "note": note,
            "by": who.get(by),
            "at": at.isoformat() if at else None,
            "signoff": signoff,
        })
    out.sort(key=lambda d: (d.get("at") or "", d["cost_decision_id"]), reverse=True)
    return out


def decision_section(choices: list[dict]) -> dict:
    """Count all decisions before prioritizing outdated sign-offs in the table."""
    def outdated(row: dict) -> bool:
        return bool((row.get("signoff") or {}).get("stale"))

    # Keep newest first within each group. A short report stays chronological.
    shown = choices
    if len(choices) > MAX_DECISIONS:
        shown = sorted(choices, key=outdated, reverse=True)[:MAX_DECISIONS]
    return {
        "decisions": shown,
        "signoffs": {
            "signed_off": sum(1 for row in choices if row.get("signoff")),
            "out_of_date": sum(1 for row in choices if outdated(row)),
            "recorded": len(choices),
        },
    }


def not_priced_text(groups: Optional[list], show: int = 3) -> Optional[str]:
    """frontend many/catalog-model.ts ``notPricedText``: the materials ScaleCAD doesn't price yet,
    once each with their parts (op-03)."""
    if not groups:
        return None
    said = []
    for g in groups:
        shown = list(g.get("parts") or [])[:show]
        more = g["count"] - len(shown)
        if more > 0:
            names = f"{', '.join(shown)} and {more} more"
        elif len(shown) > 1:
            names = f"{', '.join(shown[:-1])} and {shown[-1]}"
        else:
            names = shown[0] if shown else ""
        said.append(f"{g['material']} ({g['count']:,} {'part' if g['count'] == 1 else 'parts'}"
                    f"{': ' + names if names else ''})")
    total = sum(g["count"] for g in groups)
    tail = ("Its shape was checked; it isn’t" if total == 1 else "Their shapes were checked; they aren’t")
    return f"Not priced yet: {'; '.join(said)}. {tail} priced as anything else."


def answer_words(a: Optional[dict], has_list: bool, *, all_parts: Optional[list[dict]] = None) -> Optional[dict]:
    """The run's answer as the run page says it (frontend many/catalog-model.ts ``answerText``):
    ``{head, sub, missing}``, e.g. "Make 20 parts in-house: save $398,445 a year against what
    you pay today (on the 17 with a current price)". Same counts, same money, same words."""
    if not a:
        return None

    def n(k: int, one: str, many: Optional[str] = None) -> str:
        return f"{k:,} {one if k == 1 else (many or one + 's')}"

    # All-parts rows use the list quantity only when this record priced the declared annual volume.
    annual = has_list if all_parts is None else bool(all_parts) and all(
        r.get("quantity_source") == "list" for r in all_parts
    )
    year = " a year" if annual else ""
    make, buy, saving, saved = a.get("make", 0), a.get("buy", 0), a.get("saving_usd"), a.get("saving_parts", 0)
    without = a.get("make_without_price", 0)
    if saving is not None and saved:
        parts = "this part" if make == 1 else f"these {n(make, 'part')}" if make == saved else n(make, "part")
        head = (f"Make {parts} in-house: save {headline_saving(saving)}{year} against what you pay today"
                + (f" (on the {saved} with a current price)" if without else ""))
    elif make:
        head = f"Make {n(make, 'part')} in-house, buy {buy}"
    elif buy:
        head = f"Buy all {n(buy, 'part')} that could be decided"
    elif a.get("checking"):
        head = f"Checking {n(a['checking'], 'part')}: the answer fills in as each one finishes"
    else:
        head = "No part could be decided yet" if a.get("parts") else "No parts yet"
    rest = []
    if saving is not None and saved:
        rest.append(f"Buy {buy}")
    if a.get("ties"):
        from src.costing.decision import TIE_PCT

        rest.append(f"{n(a['ties'], 'tie')} with no saving (within {TIE_PCT:g}% or one cent of your price)")
    if a.get("new_machine"):
        rest.append(f"{a['new_machine']} need a new machine")
    # A part that can't be made as drawn is answered (op-28); the rest that aren't
    # decided say why, and on their own when there is only one reason.
    if a.get("cant_make"):
        rest.append(f"{a['cant_make']} can’t be made as drawn")
    undecided = (a.get("undecided") or 0) - (a.get("cant_make") or 0)
    if undecided > 0:
        unsorted = (a.get("not_sorted") or 0) - (a.get("not_priced") or 0)
        why = [w for w in (
            f"{a['not_checked']} not checked" if a.get("not_checked") else None,
            f"{a['not_priced']} not priced yet" if a.get("not_priced") else None,
            f"{unsorted} not sorted" if unsorted else None,
            f"{a['checking']} to go" if a.get("checking") else None) if w]
        rest.append(why[0] if len(why) == 1 else f"{undecided} can’t be decided yet ({', '.join(why)})")
    if all_parts:
        rest.append("at the annual quantities for all parts" if annual else
                    "at the checked quantities, which may cover different periods")
    elif has_list:
        rest.append("parts on your list, at their listed quantities")
    if saving is None:
        missing = ("No saving yet: it needs what you pay today. Add a Current price column to the parts list, "
                   "or type the price on a part’s Decision view.") if make else None
    elif without:
        missing = (f"{n(without, 'in-house part')} {'has' if without == 1 else 'have'} no current price, so "
                   f"{'it isn’t' if without == 1 else 'they aren’t'} in the saving.")
    else:
        missing = None
    missing = " ".join(w for w in (missing, not_priced_text(a.get("not_priced_materials"))) if w) or None
    return {"head": head, "sub": " · ".join(rest), "missing": missing}


def coverage(rows: list[dict], unlisted: int = 0) -> dict:
    """How many parts the answer covers, in the run page's breakdown (op-28):
    ``28 of 296 checked; 268 not checked; 2 files aren’t on your parts list``,
    with each part not checked and why (op-20), and parts checked without an
    answer said apart. ``unlisted``: files of the run its parts list doesn't name."""
    unchecked = [r for r in rows if r.get("bucket") in ("not_checked", "checking")]
    to_go = sum(1 for r in unchecked if r.get("bucket") == "checking")
    unsorted = [r for r in rows if r.get("bucket") == "not_sorted"]
    reasons: dict[str, int] = {}
    for r in unchecked:
        if r.get("bucket") != "not_checked":
            continue  # a part still to go isn't "not checked" (op-28)
        why = r.get("reason") or "Not checked"
        reasons[why] = reasons.get(why, 0) + 1
    text = f"{len(rows) - len(unchecked):,} of {len(rows):,} checked"
    if len(unchecked) - to_go:
        text += f"; {len(unchecked) - to_go:,} not checked"
    if to_go:
        text += f"; {to_go:,} to go"
    if unsorted:
        text += f"; {len(unsorted):,} checked without a machine verdict"
    if unlisted:
        text += f"; {unlisted:,} {'file isn’t' if unlisted == 1 else 'files aren’t'} on your parts list"
    return {
        # not_checked: failed or skipped; to_go: queued or being checked; left: both, the parts listed at the end.
        "parts": len(rows), "checked": len(rows) - len(unchecked), "not_checked": len(unchecked) - to_go,
        "to_go": to_go, "left": len(unchecked), "not_sorted": len(unsorted), "unlisted": unlisted,
        "text": text,
        "reasons": [{"reason": k, "parts": v} for k, v in sorted(reasons.items(), key=lambda kv: -kv[1])],
        "unchecked": [{"part": r.get("part_number") or r.get("filename"), "reason": r.get("reason")}
                      for r in unchecked[:500]],
        "unsorted": [{"part": r.get("part_number") or r.get("filename"), "reason": r.get("reason")}
                     for r in unsorted[:200]],
        # The same, said once per reason with its parts ("Brass C360 isn't priced in ScaleCAD yet ...": 3 parts).
        "unsorted_groups": _by_reason(unsorted[:200]),
    }


def _by_reason(rows: list[dict]) -> list[dict]:
    groups: dict[str, list] = {}
    for r in rows:
        groups.setdefault(r.get("reason") or "Checked; no price or machine verdict", []).append(
            r.get("part_number") or r.get("filename"))
    return [{"reason": k, "parts": v} for k, v in sorted(groups.items(), key=lambda kv: -len(kv[1]))]


def basis_lines(machines: list[dict], *, rates_version: int, answer: Optional[dict], parts: int) -> list[str]:
    """What the prices assume, in plain lines: each machine's running rate, the rates, where buy prices come from."""
    from src.costing.rates import build_rate_card

    out = []
    for m in machines:
        if _num(m.get("running_rate_usd")) is not None and _num(m.get("hourly_rate_usd")) is not None:
            share = round((m.get("capital_frac") or 0) * 100)
            typical = "" if m.get("capital_frac_set") else " (a typical share)"
            out.append(f"{m['name']}: ${m['hourly_rate_usd']:,.2f}/h you set, less {share}% that pays for the machine "
                       f"itself{typical}: ${m['running_rate_usd']:,.2f}/h running rate")
        elif m.get("name"):
            out.append(f"{m['name']}: no rate set, so the typical rate for its process")
    if rates_version:
        out.append(f"Rates: your published rates v{rates_version}.")
    else:
        labor = build_rate_card().g("labor_rate")
        out.append(f"Rates: ScaleCAD's typical rates (v0), labor ${labor:,.0f}/h; publish your own in Rates.")
    with_price = (answer or {}).get("with_price") or 0
    out.append(f"What you pay today: {with_price:,} of {parts:,} parts have a current price, from your parts list "
               "or typed on the part; the saving counts only those. Other buy prices are ScaleCAD's model of an "
               "outside shop, not quotes.")
    return out


def caveats(summary: dict, scope_kind: str, calibration: Optional[dict]) -> list[str]:
    """The plain statements that must travel with the accuracy figures."""
    out = []
    n = summary.get("parts") or 0
    if n == 0:
        out.append("No actuals from your shop are matched to these parts yet, so ScaleCAD's accuracy on them isn't known.")
    elif not summary.get("enough"):
        out.append(f"{n} {'part' if n == 1 else 'parts'} with actuals: not enough to say how accurate ScaleCAD is for you. "
                   f"Descriptive comparisons require {summary.get('min_parts')} parts.")
    else:
        out.append(f"Checked against your actuals on {n} parts.")
    if summary.get("test"):
        t = summary["test"]
        out.append(f"{t} test or unverified {'row is' if t == 1 else 'rows are'} excluded from these figures.")
    out.append("In-house jobs use the estimate for the same part, method and quantity before any calibration.")
    out.append("Quotes and invoices are separate comparisons against outside estimates. "
               "Neither proves payment, calibrates your machines or establishes supplier pricing accuracy.")
    if calibration:
        out.append("The current shop adjustment applies to new estimates. "
                   "The comparison uses the original estimate for each job.")
    if scope_kind == "all":
        out.append("For each part, we use the annual volume if the record priced it. Otherwise we use a checked "
                   "quantity. The total is annual only when every part has an estimate at its annual volume.")
    if scope_kind == "run":
        out.append("This report compares current observations with the estimates saved for this run. "
                   "Later estimates for the same file stay separate.")
    out.append("Estimates are ScaleCAD's model of your machines and rates, not quotes.")
    return out


async def build_report(session: AsyncSession, org_id: str, run_id: Optional[str] = None) -> dict:
    from src.db.models import Organization
    from src.services import calibration_service as cal
    from src.services import rate_card_basis
    from src.services.catalog_run_service import (
        BUCKET_WORDS,
        _org_machines,
        bucket_breakdown,
        bucket_totals,
        make_or_buy_answer,
    )
    from src.services.machine_load_service import (
        org_capacity,
        overloaded_words,
        with_capacity,
    )

    org_name = (await session.execute(select(Organization.name).where(Organization.id == org_id))).scalar_one_or_none()
    if run_id:
        batch, board, comparison, unavailable = await selected_run(session, org_id, run_id)
        if unavailable:
            raise ReportHeld("An original estimate is missing, on hold or ambiguous. Review the run before exporting.")
        rows = board["rows"]
        records = comparison.records or {}
        scope = {"kind": "run", "run_id": batch.ulid, "created_at": board.get("created_at"),
                 "completed_at": board.get("completed_at"), "status": board.get("status"),
                 "quantity": board.get("quantity"), "material_class": board.get("material_class"),
                 "parts_list": board.get("parts_list")}
        totals = board["totals"]
        breakdown = board.get("breakdown") or bucket_breakdown(rows)
        # The run's own answer, the one its page leads with; with a parts list, the parts on it.
        scoped = [r for r in rows if r.get("listed")] if board.get("has_list") else rows
        answer = board.get("answer") or make_or_buy_answer(scoped)
        has_list = bool(board.get("has_list"))
        unlisted_files = (board.get("run_counts") or {}).get("unlisted") or 0
        machines = board.get("machines") or []
    else:
        rows, records = await _rows_for_all_parts(session, org_id)
        keys = {r["part_key"] for r in rows if r.get("part_key")}
        comparison = acc.Scope(keys=keys, records=records)
        scope = {"kind": "all", "run_id": None, "quantity": ALL_PARTS_QUANTITY}
        totals = bucket_totals(rows)
        breakdown = bucket_breakdown(rows)
        scoped = rows
        answer = make_or_buy_answer(rows)
        has_list = False
        unlisted_files = 0
        machines = await _org_machines(session, org_id)
    rates_version = rate_card_basis.in_effect(await rate_card_basis.org_rate_rows(session, org_id),
                                              datetime.now(timezone.utc))
    hours_by_machine = with_capacity(machine_hours(scoped), await org_capacity(session, org_id))

    # Resources first: each bucket's machine hours by machine (or by process outside),
    # material by grade, and for "needs a new machine" the capability missing.
    buckets = [{"key": k, "label": BUCKET_WORDS[k], **totals.get(k, {}), **breakdown.get(k, {})} for k in BUCKET_ORDER]
    other = {k: totals[k]["parts"] for k in ("not_sorted", "not_checked", "checking") if totals.get(k, {}).get("parts")}

    actuals = await acc.accuracy(session, org_id, comparison)
    comp, summary = actuals["rows"], actuals["summary"]
    active = await cal.active_calibration(session, org_id)
    calibration = None
    if active is not None:
        hist = await cal.public_history(session, org_id)
        calibration = next((h for h in hist if h["in_effect"]), None)

    in_house = totals.get("in_house", {})
    return {
        "organization": org_name,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "scope": scope,
        # Page one: the run's answer as its page says it, what it covers, and what the prices assume.
        "answer": answer,
        "headline": answer_words(answer, has_list, all_parts=None if run_id else scoped),
        "coverage": coverage(scoped, unlisted=unlisted_files),
        "basis": basis_lines(machines, rates_version=rates_version, answer=answer, parts=len(scoped)),
        "overloaded": overloaded_words(hours_by_machine),
        # The parts the answer is about (with a parts list, the ones on it), as the buckets count them.
        "parts": len(scoped),
        "files": len(rows),
        "buckets": buckets,
        "other": other,
        "in_house": {
            "parts": in_house.get("parts", 0),
            "hours": in_house.get("hours"),
            "hours_parts": in_house.get("hours_parts", 0),
            "mass_kg": in_house.get("mass_kg"),
            "mass_parts": in_house.get("mass_parts", 0),
            "used_kg": in_house.get("used_kg"),
            "used_parts": in_house.get("used_parts", 0),
            "cost_usd": in_house.get("cost_usd"),
            # Hours needed against each machine's hours a year (its schedule × count, else the default, said).
            "machines": hours_by_machine,
            "materials": (breakdown.get("in_house") or {}).get("materials", []),
        },
        # The capability parts lack: machines you'd need (none fits) and processes you don't own.
        "missing": (breakdown.get("new_machine") or {}).get("missing", []),
        "outside": (breakdown.get("outside") or {}).get("machines", []),
        "wins": wins(scoped, {(key, rec["id"]): rec["result_json"] or {} for key, rec in records.items()}),
        **decision_section(await _decisions(session, org_id, rows)),
        "accuracy": summary,
        # The figures only with enough actuals to say something (op-20); fewer are counted, not judged.
        "accuracy_shown": bool(summary.get("enough")),
        "bought_shown": bool((summary.get("bought") or {}).get("enough")),
        "accuracy_rows": [r for r in comp if not r.get("test")][:200],
        "calibration": calibration,
        "caveats": caveats(summary, scope["kind"], calibration),
    }


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------

_env = Environment(loader=FileSystemLoader(str(_TEMPLATE_DIR)), autoescape=select_autoescape(("html", "xml")))


def _money(v) -> str:
    f = _num(v)
    if f is None:
        return "—"
    return f"${f:,.0f}" if abs(f) >= 1000 else f"${f:,.2f}"


def _hours(v) -> str:
    f = _num(v)
    if f is None:
        return "—"
    if f * 60 < 1:
        return f"{max(1, round(f * 3600))} s"
    if f < 1:
        return f"{f * 60:.1f} min" if f * 60 < 10 else f"{f * 60:.0f} min"
    return f"{f:,.1f} h" if f < 100 else f"{f:,.0f} h"


def _kg(v) -> str:
    f = _num(v)
    if f is None:
        return "—"
    if 0 < f < 0.01:  # a tiny part's grams, never "0.00 kg"
        return "<1 g" if f < 0.001 else f"{f * 1000:.1f} g"
    return f"{f:,.2f} kg" if f < 100 else f"{f:,.0f} kg"


def _pct(v) -> str:
    f = _num(v)
    if f is None:
        return "—"
    return f"{'+' if f > 0 else ''}{f:.0f}%"


def _proc(v) -> str:
    from src.services.catalog_run_service import process_words

    return process_words(v) if v else "—"


def _factor(v) -> str:
    f = _num(v)
    if f is None:
        return "—"
    return f"{_pct((f - 1) * 100)} (× {f:.2f})"


def _stale(v) -> str:
    from src.services.signoff_service import stale_words

    return stale_words(v)


_env.filters.update({"money": _money, "unit_dollars": unit_dollars, "hours": _hours, "kg": _kg,
                     "pct": _pct, "proc": _proc, "factor": _factor,
                     "stale": _stale})


def render_html(report: dict) -> str:
    return _env.get_template("pilot_report.html").render(r=report)


def _pdf_sync(html: str) -> bytes:
    from weasyprint import HTML

    # write_pdf() with no target returns the PDF's bytes (WeasyPrint is untyped).
    return cast(bytes, HTML(string=html, base_url=str(_TEMPLATE_DIR)).write_pdf())


async def render_pdf(report: dict) -> bytes:
    html = render_html(report)
    async with _pdf_semaphore:
        return await asyncio.get_event_loop().run_in_executor(None, _pdf_sync, html)
