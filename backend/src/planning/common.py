"""Deterministic calculations. Amounts are integer minor units throughout."""

import hashlib
import json
from typing import Any


def digest(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()
    ).hexdigest()


def unique(rows, key="id"):
    """Same identity and payload is a replay. Conflicts retain the first row for inspection only."""
    seen = {}
    conflicts = set()
    for row in rows:
        identity = row[key]
        if seen.setdefault(identity, row) != row:
            conflicts.add(identity)
    return seen, sorted(conflicts)


def allocate(total: int, weights: dict[str, int]) -> dict[str, int]:
    """Largest remainder allocation with a stable tie-breaker."""
    denominator = sum(weights.values())
    if denominator <= 0:
        return {}
    shares = {key: total * weight // denominator for key, weight in weights.items()}
    order = sorted(weights, key=lambda k: (-(total * weights[k] % denominator), k))
    for key in order[: total - sum(shares.values())]:
        shares[key] += 1
    return shares


def blocker(code: str, message: str, owner: str, action: str) -> dict:
    return {"code": code, "message": message, "owner": owner, "action": action}


def metric(label, value, unit, source, scope, denominator=None, reason=None):
    return {
        "label": label,
        "value": str(value) if value is not None else None,
        "unit": unit,
        "source": source,
        "scope": scope,
        "denominator": denominator,
        "reason": reason if value is None else None,
    }
