"""Review a tenant's old source keys, reconcile the journal and change write policy atomically."""
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_EVEN, localcontext

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.rbac import OrgAuthContext
from src.db.usages import (
    DecisionUsage, PartUsage, UsageCommand, UsageGrant, UsageRequirements, UsageReview, UsageTransition,
)
from src.services.audit_service import append_audit_entry
from src.services.measurements import annual_spend
from src.services.usage_access import lock_key, permitted, usage_data, usage_rows
from src.services.usage_backfill import backfill, reconcile, sources
from src.services.usage_portfolio import annual_units, exact_units, summarize
from src.services.usage_service import _mapping_owner, digest

_ALLOWED = {
    "individual": {"capture": "shadow"},
    "shadow": {"capture": "shadow", "review": "shadow", "enable": "enabled", "freeze": "frozen"},
    "enabled": {"freeze": "frozen"},
    "frozen": {"rollback": "individual", "replay": "shadow"},
}


def _signature(event: UsageTransition, previous: str) -> str:
    return digest({**{key: getattr(event, key) for key in (
        "org_id", "sequence", "actor", "command_id", "request_hash", "action", "mode", "reason",
        "mesh_hash", "usage_id", "usage_version", "proof")}, "previous": previous})


async def _ledger(db: AsyncSession, org: str, items: list[dict]) -> tuple[str, bool]:
    """Replay command pointers against versioned requirements, decision bytes and authority records."""
    async def rows(cls):
        return list(await db.scalars(select(cls).where(cls.org_id == org)))

    valid = True
    latest = {item["id"]: item["version"] for item in items}
    versions = {(r.usage_id, r.version): (r.digest, digest(r.document)) for r in await rows(UsageRequirements)}
    decisions = {(d.usage_id, d.id): (d.version, d.snapshot_hash, digest(d.snapshot))
                 for d in await rows(DecisionUsage)}
    grants = {(g.usage_id, g.id) for g in await rows(UsageGrant)}
    reviews = {(r.usage_id, r.id) for r in await rows(UsageReview)}
    seen, priced, reviewed = set(), set(), set()
    journal = []
    for cmd in sorted(await rows(UsageCommand), key=lambda c: c.id):
        version = (cmd.usage_id, cmd.version)
        pointer = (cmd.usage_id, cmd.result_id)
        valid &= version in versions
        if cmd.operation in ("create", "edit"):
            valid &= cmd.result_id == cmd.usage_id and version not in seen
            seen.add(version)
        elif cmd.operation in ("decision", "decision_batch"):
            valid &= pointer in decisions and decisions[pointer][0] == cmd.version
            priced.add(pointer)
        elif cmd.operation == "review":
            valid &= pointer in reviews
            reviewed.add(pointer)
        elif cmd.operation in ("grant", "revoke"):
            valid &= pointer in grants
        else:
            valid = False
        journal.append([cmd.id, cmd.operation, cmd.actor, cmd.api_key_id, *version, cmd.digest, cmd.result_id])
    valid &= seen == set(versions) and priced == set(decisions) and reviewed == reviews
    valid &= all(a == b for a, b in versions.values()) and all(a == b for _, a, b in decisions.values())
    valid &= all((uid, version) in seen for uid, version in latest.items())
    valid &= len(seen) == sum(latest.values())
    return digest({"commands": journal, "requirements": sorted(versions.items()),
                   "decisions": sorted(decisions.items())}), valid


def _candidate(item: dict) -> dict:
    return {"usage_id": item["id"], "version": item["version"], "requirements_hash": item["requirements_hash"],
            "design_id": item["design_id"], "revision": item["design"]["revision"],
            "part_number": item["design"]["part_number"], "active": item["active"],
            **{k: item[k] for k in ("program", "site", "occurrence", "variant", "duty")}}


def _changed_review_amount(req: dict) -> bool:
    """Only reopen a prior source review when the earlier unit-based comparison showed different cents."""
    quantity = annual_units(req)
    price = req.get("buy_price")
    if quantity is None or not price or price.get("usd_each") is None:
        return False
    current = annual_spend(price, quantity)
    with localcontext() as ctx:
        ctx.prec = 60
        prior = Decimal(str(price["usd_each"])) * quantity
        return prior.quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN) != current


def _row(mesh, records, items, event, demand):
    context = (records["context"] or [{}])[0]
    choices = [_candidate(item) for item in items]
    usage_ids = {i["usage_id"] for i in choices}
    basis = {"mesh": mesh, "legacy": records, "candidates": choices}
    if _changed_review_amount(context) or any(_changed_review_amount(item["requirements"]) for item in items):
        basis["spend_rule"] = "per-use-cent-half-up-v1"
    identity = digest(basis)
    current = bool(event and event.proof["identity"] == identity and
                   (event.usage_id in usage_ids if usage_ids else event.usage_id is None))
    quantity = context.get("annual_volume")
    amount = annual_spend(context.get("buy_price"), quantity)
    old_cost = format(amount, ".2f") if amount is not None else None
    return {
        "mesh_hash": mesh, "identity": identity, "reviewed": current,
        "usage_id": event.usage_id if current else None, "reason": event.reason if current else None,
        "legacy_ids": {kind: [r.get("ulid") or str(r["id"]) for r in rows] for kind, rows in records.items()},
        "filenames": sorted({r["filename"] for rows in records.values() for r in rows if r.get("filename")}),
        "units": quantity, "usd": old_cost,
        "choices": [{**c, "demand": demand.get(c["usage_id"])} for c in choices],
    }


async def _state(db: AsyncSession, ctx: OrgAuthContext, events: list[UsageTransition]) -> dict:
    org = ctx.org_id
    assert org
    rights = await permitted(db, ctx)
    raw = list(await db.execute(usage_rows(org).order_by(PartUsage.id)))
    if any("admin" not in rights.get(row[0].id, {}) for row in raw):
        raise HTTPException(403, "Transition requires administration rights on every controlled usage")
    items = [usage_data(row, rights[row[0].id]) for row in raw]
    ledger, valid = await _ledger(db, org, items)
    reviews = {}
    previous = ""
    mode = "individual"
    baseline = None
    for index, event in enumerate(events, start=1):
        valid &= (event.sequence == index and event.mode == _ALLOWED[mode].get(event.action)
                  and event.chain_hash == _signature(event, previous))
        previous, mode = event.chain_hash, event.mode
        if event.action in ("capture", "enable"):
            baseline = event.proof
        if event.action == "review":
            reviews[event.mesh_hash] = event
    live, prior = await sources(db, org)
    legacy, journal = reconcile(org, live), reconcile(org, prior)
    choices = defaultdict(list)
    years = set()
    for item in items:
        choices[item["mesh_hash"]].append(item)
        if year := item["requirements"].get("demand_year"):
            years.add(year)
    demand = {row["usage_id"]: row for year in years for row in summarize(items, year)["rows"] if row["year"]}
    rows = [_row(mesh, records, choices[mesh], reviews.get(mesh), demand) for mesh, records in live.items()]
    unresolved = {"hashes": 0, "units": 0, "usd": Decimal(0)}
    mapped = {"hashes": 0, "units": 0, "usd": Decimal(0)}
    blocked = 0
    for row in rows:
        if not row["reviewed"]:
            continue
        ref = demand.get(row["usage_id"])
        if row["usage_id"] and (
            (not ref and row["units"]) or (ref and ref["reason"])
            or (row["usd"] is not None and (not ref or ref["usd"] is None))
        ):
            blocked += 1
        target = mapped if row["usage_id"] else unresolved
        source = (ref or {}) if row["usage_id"] else row
        target["hashes"] += 1
        target["units"] += int(source.get("units") or 0)
        with localcontext() as precision:
            precision.prec = 60
            target["usd"] += Decimal(source.get("usd") or "0")
    for result in (mapped, unresolved):
        result["units"] = exact_units(result["units"])
        result["usd"] = format(result["usd"], ".2f")
    version = len(events)
    safe = bool(valid and baseline and baseline["commands"] == ledger and legacy == journal
                and baseline["source"] == legacy["digest"])
    report = {"mode": mode, "version": version, "legacy": legacy, "journal": journal,
              "mapped": mapped, "unresolved": unresolved, "rows": rows, "journal_valid": valid,
              "pending": sum(not row["reviewed"] for row in rows), "blocked": blocked,
              "rollback_safe": safe, "commands": ledger, "head": previous,
              "events": [{"sequence": e.sequence, "action": e.action, "actor": e.actor,
                          "reason": e.reason, "usage_id": e.usage_id, "mesh_hash": e.mesh_hash} for e in events]}
    return {**report, "digest": digest(report)}


async def _events(db: AsyncSession, org: str) -> list[UsageTransition]:
    return list(await db.scalars(select(UsageTransition).where(
        UsageTransition.org_id == org).order_by(UsageTransition.sequence)))


async def transition(db: AsyncSession, ctx: OrgAuthContext, body: dict | None = None) -> dict:
    await _mapping_owner(db, ctx, lock=body is not None)
    org = ctx.org_id
    assert org
    if body is not None:
        await lock_key(db, "usage-transition", org)
        await lock_key(db, "backfill", org)
    events = await _events(db, org)
    report = await _state(db, ctx, events)
    if body is None:
        return report
    request = digest(body)
    for old in events:
        if old.command_id == body["command_id"]:
            if old.request_hash != request or old.actor != ctx.user_id:
                raise HTTPException(409, "This command already has a different receipt")
            return report
    if report["digest"] != body["preview_digest"] or report["version"] != body["expected_version"]:
        raise HTTPException(409, "Sources or decisions changed. Review the new preview.")
    action = body["action"]
    target = _ALLOWED[report["mode"]].get(action)
    if not target or not report["journal_valid"]:
        raise HTTPException(409, "Check the current state and command history before switching")
    proof = {"preview": report["digest"], "source": report["legacy"]["digest"], "commands": report["commands"],
             "mapped": report["mapped"], "unresolved": report["unresolved"]}
    mesh, uid = body["mesh_hash"], body["usage_id"]
    revision = None
    if action != "review" and (mesh or uid):
        raise HTTPException(422, "Only a source review can name a file or usage")
    if action == "capture":
        live, prior = await sources(db, org)
        if prior.keys() - live.keys():
            raise HTTPException(409, "A journaled source disappeared. Reconcile deletions before proceeding.")
        changed = {key: source for key, source in prior.items() if source != live[key]}
        if changed:
            proof["previous_sources"] = changed
            for entry in await db.scalars(select(PartUsage).where(
                    PartUsage.org_id == org, PartUsage.design_id.is_(None), PartUsage.mesh_hash.in_(changed))):
                entry.legacy = live[entry.mesh_hash]
            await db.flush()
        try:
            await backfill(db, org, apply_digest=proof["source"])
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
    elif action == "review":
        row = next((r for r in report["rows"] if r["mesh_hash"] == mesh), None)
        if not row or report["legacy"] != report["journal"]:
            raise HTTPException(409, "Capture the current source rows first")
        choices = {c["usage_id"]: c for c in row["choices"]}
        if choices:
            if uid not in choices or not choices[uid]["active"]:
                raise HTTPException(409, "Select a specific active usage for this file")
            revision = choices[uid]["version"]
            compared = choices[uid]["demand"]
            if compared and row["units"] and not body["acknowledge_difference"] and (
                row["units"] != compared["units"] or
                (row["usd"] and compared["usd"] and row["usd"] != compared["usd"])
            ):
                raise HTTPException(409, "Explain and acknowledge changed quantities or spend before mapping")
        elif uid:
            raise HTTPException(409, "No such usage belongs to this file")
        proof["identity"] = row["identity"]
    elif action == "enable" and (report["pending"] or report["blocked"] or report["legacy"] != report["journal"]):
        raise HTTPException(409, "Review every source and resolve conflicting demand before switching")
    elif action == "rollback" and not report["rollback_safe"]:
        raise HTTPException(409, "Changes since activation prevent rollback. Keep the files and replay the journal.")
    event = UsageTransition(org_id=org, sequence=report["version"] + 1, actor=ctx.user_id,
                            command_id=body["command_id"], request_hash=request, action=action, mode=target,
                            reason=body["reason"], proof=proof, mesh_hash=mesh, usage_id=uid, usage_version=revision)
    event.chain_hash = _signature(event, report["head"])
    db.add(event)
    await append_audit_entry(db, ctx.user_id, "usage.transition." + action, "organization", org,
                             {"sequence": event.sequence, "digest": event.chain_hash, "mode": target}, org_id=org)
    await db.flush()
    return await _state(db, ctx, [*events, event])


async def require_source_mapping(db: AsyncSession, ctx: OrgAuthContext, item: dict, source: str) -> None:
    org, mesh = item["org_id"], item["mesh_hash"]
    entries = list(await db.execute(usage_rows(org).where(PartUsage.mesh_hash == mesh).order_by(PartUsage.id)))
    events = list(await db.scalars(select(UsageTransition).where(
        UsageTransition.org_id == org, UsageTransition.mesh_hash == mesh).order_by(UsageTransition.sequence.desc()).limit(1)))
    if len(entries) == 1 and not events and ctx.user_id == item["owner"] and not ctx.api_key_id:
        return
    live, _ = await sources(db, org)
    candidates = [usage_data(row, {}) for row in entries]
    chosen = _row(mesh, live[mesh], candidates, events[0] if events else None, {}) if mesh in live else {}
    if chosen.get("usage_id") != item["id"] or source not in chosen["legacy_ids"]["decision"]:
        raise HTTPException(409, "The original decision needs a current source review for this usage")
