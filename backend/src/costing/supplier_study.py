"""Offline blind supplier study. Only the signed aggregate is eligible for commercial CI."""
from __future__ import annotations

import hashlib
import json
import math
import random
from collections import Counter, defaultdict
from datetime import datetime, timezone
from decimal import Decimal
from statistics import median
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool, StringConstraints

from src.costing import supplier_holdout as gate
from src.costing.route_scope import process_family

Id = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9_.@-]{2,127}$")]
Sha = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
Price = Annotated[str, StringConstraints(pattern=r"^[0-9]{1,10}(\.[0-9]{1,6})?$")]
Count = Annotated[int, Field(strict=True, gt=0, le=2_147_483_647)]


class Spec(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Identity(Spec):
    part: Id
    group: Id
    cad_sha256: Sha
    drawing_sha256: Sha


class Scope(Identity):
    revision: Id
    spec_sha256: Sha
    site: Id
    material_grade: Id
    terms: Id
    process: Id
    quantity: Count
    basis: Literal["recurring_usd_each"]


class Prediction(Spec):
    scope: Scope
    unit_usd: Price | None
    low_usd: Price | None
    high_usd: Price | None
    decline: Id | None


class Frozen(Spec):
    release_sha: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{40}$")]
    config_sha256: Sha
    rates_sha256: Sha
    frozen_at: AwareDatetime
    author: Id
    development: list[Identity] = Field(max_length=100_000)
    predictions: list[Prediction] = Field(min_length=1, max_length=10_000)


class Bid(Spec):
    scope_sha256: Sha
    supplier_group: Id
    source_doc_sha256: Sha
    source_line: Id
    rights_ref: Id
    source: Literal["licensed_offer"]
    expires_at: AwareDatetime
    unit_usd: Price | None
    decline: Id | None


class Register(Spec):
    frozen_sha256: Sha
    unblinded_at: AwareDatetime
    custodian: Id
    reviewer_id: Id
    approval_id: Id
    reviewed_at: AwareDatetime
    expires_at: AwareDatetime
    license_reviewed: StrictBool
    holdout_excluded_from_tuning: StrictBool
    provenance_locked: StrictBool
    bids: list[Bid] = Field(min_length=1, max_length=100_000)


def _sha(blob: bytes) -> str:
    return hashlib.sha256(blob).hexdigest()


def _parse(blob: bytes):
    if len(blob) > 50_000_000:
        raise ValueError("Split the evidence into a smaller approved study.")
    return json.loads(blob.decode("utf-8"), object_pairs_hook=gate._strict_object)


def family(process: str) -> str:
    name = process_family(process)
    if name is not None:
        return name
    raise ValueError("No launch family for the specified process.")


def scope_digest(scope: Scope):
    return _sha(gate.canonical(scope.model_dump()))


def freeze(manifest: bytes) -> Frozen:
    study = Frozen.model_validate(_parse(manifest))
    gate._identifier(study.author, "author")
    seen: set[str] = set()

    def identifiers(row):
        return {"id:" + row.part, "id:" + row.group, "digest:" + row.cad_sha256, "digest:" + row.drawing_sha256}

    for source in study.development:
        seen.update(identifiers(source))
    for row in study.predictions:
        family(row.scope.process)
        for field in ("part", "group", "revision", "site", "material_grade", "terms"):
            gate._identifier(getattr(row.scope, field), field)
        keys = identifiers(row.scope)
        if keys & seen:
            raise ValueError("Repeated study part or overlap with development.")
        seen.update(keys)
        if row.decline:
            if any(x is not None for x in (row.unit_usd, row.low_usd, row.high_usd)):
                raise ValueError("A declined prediction cannot include a price.")
        elif (not row.low_usd or not row.unit_usd or not row.high_usd
              or not 0 < Decimal(row.low_usd) <= Decimal(row.unit_usd) <= Decimal(row.high_usd)):
            raise ValueError("Include the positive prediction and ordered interval or a decline.")
    return study


def _statistics(errors):
    if not errors:
        return {"count": 0, "mape": None, "p90": None, "median_signed": None}
    absolute = sorted(abs(e) for e in errors)
    return {"count": len(errors), "mape": float(sum(absolute) / len(errors)),
            "p90": float(absolute[math.ceil(len(errors) * 0.9) - 1]),
            "median_signed": float(median(errors))}


def _bootstrap(errors):
    if not errors:
        return None
    rng = random.Random(7105)
    values = [abs(float(e)) for e in errors]
    means = sorted(sum(rng.choices(values, k=len(values))) / len(values) for _ in range(1000))
    return [means[24], means[974]]


def score(manifest: bytes, bids: bytes, frozen_sha256: str, release: str, now: datetime | None = None):
    study = freeze(manifest)
    register = Register.model_validate(_parse(bids))
    current = now or datetime.now(timezone.utc)
    if release != study.release_sha or not frozen_sha256 == register.frozen_sha256 == _sha(manifest):
        raise ValueError("The frozen prediction or release does not match.")
    if not (study.frozen_at < register.unblinded_at <= register.reviewed_at <= current < register.expires_at):
        raise ValueError("Check freeze, unblinding, review and approval dates.")
    for field in ("custodian", "reviewer_id", "approval_id"):
        gate._identifier(getattr(register, field), field)
    if (not all((register.license_reviewed, register.holdout_excluded_from_tuning, register.provenance_locked))
            or len({study.author, register.custodian, register.reviewer_id}) != 3):
        raise ValueError("Study requires distinct actors and affirmative evidence of rights and isolation.")
    grouped: dict[str, dict[str, Decimal]] = {scope_digest(row.scope): {} for row in study.predictions}
    declined_offers = Counter()
    seen = set()
    lines = set()
    for bid in register.bids:
        for field in ("rights_ref", "supplier_group", "source_line"):
            gate._identifier(getattr(bid, field), field)
        key = (bid.scope_sha256, bid.supplier_group)
        line = (bid.source_doc_sha256, bid.source_line)
        if (bid.scope_sha256 not in grouped or key in seen or line in lines
                or bid.expires_at < register.expires_at):
            raise ValueError("Unknown, duplicate, or expired bid.")
        seen.add(key)
        lines.add(line)
        if bid.decline:
            declined_offers[bid.scope_sha256] += 1
            if bid.unit_usd is not None:
                raise ValueError("A decline cannot include a price.")
        elif not bid.unit_usd or Decimal(bid.unit_usd) <= 0:
            raise ValueError("Supply the positive recurring price or a decline.")
        else:
            grouped[bid.scope_sha256][bid.supplier_group] = Decimal(bid.unit_usd)
    errors: dict[str, list[Decimal]] = defaultdict(list)
    groups: dict[str, set[str]] = defaultdict(set)
    sensitivity: dict[str, list[Decimal]] = defaultdict(list)
    report = []
    used = set()
    planned, declined, missing, refused = Counter(), Counter(), Counter(), Counter()
    for row in study.predictions:
        f = family(row.scope.process)
        scope = scope_digest(row.scope)
        offers = grouped[scope]
        planned[f] += 1
        refused[f] += declined_offers[scope]
        if row.decline:
            declined[f] += 1
        elif not offers:
            missing[f] += 1
        if not offers or row.decline:
            report.append({"family": f, "part": row.scope.part, "excluded": row.decline or "no_eligible_offer"})
            continue
        target = median(offers.values())
        prediction = Decimal(str(row.unit_usd))
        error = (prediction - target) / target
        errors[f].append(error)
        groups[f].update(offers)
        used.update(offers)
        report.append({"part": row.scope.part, "family": f, "offers": len(offers), "target": str(target),
                       "min": str(min(offers.values())), "max": str(max(offers.values())), "error": float(error),
                       "covered": Decimal(str(row.low_usd)) <= target <= Decimal(str(row.high_usd))})
    if len(used) > 500:
        raise ValueError("Limit the prespecified study to 500 independent supplier groups.")
    for row in study.predictions:
        if row.decline:
            continue
        offers = grouped[scope_digest(row.scope)]
        for group in sorted(used):
            other = [amount for name, amount in offers.items() if name != group]
            if other:
                remaining = median(other)
                sensitivity[group].append((Decimal(str(row.unit_usd)) - remaining) / remaining)
    signed = [x for values in errors.values() for x in values]
    stats = _statistics(signed)
    families = {
        f: {**_statistics(errors[f]), "planned": planned[f],
            "coverage": len(errors[f]) / planned[f] if planned[f] else None,
            "declined_predictions": declined[f], "no_eligible_offer": missing[f],
            "declined_offers": refused[f], "mape_bootstrap_95": _bootstrap(errors[f])}
        for f in sorted(gate.REQUIRED_PROCESS_FAMILIES)
    }
    omissions = {
        name: {**_statistics(sensitivity[name]), "lost_parts": len(signed) - len(sensitivity[name]),
               "coverage": len(sensitivity[name]) / len(report)}
        for name in sorted(used)
    }
    result = {"overall": stats, "by_family": families, "parts": report, "mape_bootstrap_95": _bootstrap(signed),
              "interval_coverage": (sum(bool(p.get("covered")) for p in report) / len(signed)) if signed else None,
              "coverage": len(signed) / len(report), "declined_offers": sum(bool(b.decline) for b in register.bids),
              "omit_supplier": omissions}
    payload = {"schema": gate.SCHEMA, "release_sha": release, "generated_at": register.reviewed_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               "expires_at": register.expires_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "approval_id": register.approval_id,
               "reviewer_id": register.reviewer_id, "n_parts": len(signed), "n_suppliers": len(used),
               "mean_abs_pct_error": stats["mape"], "p90_abs_pct_error": stats["p90"],
               "process_median_bias": {f: v["median_signed"] for f, v in families.items()},
               "process_part_counts": {f: v["count"] for f, v in families.items()},
               "process_supplier_counts": {f: len(groups[f]) for f in families},
               "provenance_locked": register.provenance_locked, "license_reviewed": register.license_reviewed,
               "holdout_excluded_from_tuning": register.holdout_excluded_from_tuning,
               "corpus_sha256": frozen_sha256, "quotes_sha256": _sha(bids),
               "results_sha256": _sha(gate.canonical(result))}
    payload["approval_sha256"] = gate.approval_digest(payload)
    return result, payload
