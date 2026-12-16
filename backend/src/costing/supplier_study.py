"""Offline blind supplier study. Only the signed aggregate is eligible for commercial CI."""
from __future__ import annotations

import hashlib
import json
from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StringConstraints,
)

from src.costing import supplier_holdout as gate
from src.costing.route_scope import process_family
from src.supplier_math import Comparison, Forecast, score_parts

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

    def identifiers(row: Identity):
        gate._identifier(row.part, "part")
        gate._identifier(row.group, "group")
        return {"id:" + row.part, "id:" + row.group, "digest:" + row.cad_sha256, "digest:" + row.drawing_sha256}

    for source in study.development:
        seen.update(identifiers(source))
    for row in study.predictions:
        family(row.scope.process)
        for field in ("revision", "site", "material_grade", "terms"):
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
    comparisons = []
    for row in study.predictions:
        scope = scope_digest(row.scope)
        forecast = row.decline or Forecast(
            Decimal(str(row.unit_usd)), Decimal(str(row.low_usd)), Decimal(str(row.high_usd))
        )
        comparisons.append(Comparison(row.scope.part, family(row.scope.process), forecast,
                                      grouped[scope], declined_offers[scope]))
    result, group_counts = score_parts(comparisons, gate.REQUIRED_PROCESS_FAMILIES)
    stats = result["overall"]
    families = result["by_family"]
    payload = {"schema": gate.SCHEMA, "release_sha": release, "generated_at": register.reviewed_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               "expires_at": register.expires_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "approval_id": register.approval_id,
               "reviewer_id": register.reviewer_id, "n_parts": stats["count"], "n_suppliers": len(result["omit_supplier"]),
               "mean_abs_pct_error": stats["mape"], "p90_abs_pct_error": stats["p90"],
               "process_median_bias": {f: v["median_signed"] for f, v in families.items()},
               "process_part_counts": {f: v["count"] for f, v in families.items()},
               "process_supplier_counts": group_counts,
               "provenance_locked": register.provenance_locked, "license_reviewed": register.license_reviewed,
               "holdout_excluded_from_tuning": register.holdout_excluded_from_tuning,
               "corpus_sha256": frozen_sha256, "quotes_sha256": _sha(bids),
               "results_sha256": _sha(gate.canonical(result))}
    payload["approval_sha256"] = gate.approval_digest(payload)
    return result, payload
