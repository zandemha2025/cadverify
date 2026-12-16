"""Evaluate an internal 30-day window or independently signed deployment evidence."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from release_identity import INTERMEDIATE_SCHEMA, PRIOR, PRIOR_SCHEMA, rehearsal_web, worker_allowed

ROLES = ("founder", "buyer_security", "counsel")
SCOPE = ("tenant", "environment", "data_class", "use", "facilities", "providers", "regions", "policy_revision",
         "allowed_roles", "export_rules", "retention", "legal_hold", "ip_rights", "incident_deadlines",
         "support_owner", "fallback_owner", "support_hours", "holiday_calendar", "cost_scope",
         "exit_terms", "assessments", "excluded_operations", "stop_conditions", "deletion_owner", "release",
         "starts_at", "ends_at")
REQUIRED = tuple(f"S{i:02d}" for i in range(1, 12)) + (
    "software_agreement", "data_processing_terms", "subprocessors", "no_unauthorized_reuse",
    "image_digests", "build_provenance", "dependency_inventory", "assessment_disposition")
EVIDENCE_FIELDS = {"digest", "kind", "environment", "owner", "observed", "renew", "limitations"}
DRAFT = "scalecad/acceptance-draft/v1"
WINDOW = 30 * 24 * 60
LOCAL_REVIEW_HEADER = "<small>ScaleCAD / Operations rehearsal</small>"


def release_ready(levels, sha, schema, *, rehearsal=False):
    web = rehearsal_web(sha) if rehearsal is True else sha
    if not (
        isinstance(levels, dict) and isinstance(sha, str) and isinstance(schema, str)
        and re.fullmatch("[a-f0-9]{40}", sha) and re.fullmatch(r"[0-9]{4}_[a-z0-9_]+", schema)
        and levels.get("healthy") is True and levels.get("state") == "ok"
        and levels.get("schema") == schema
        and all(levels.get(probe) == 200 for probe in ("health_http", "deep_http"))
        and re.fullmatch("[a-f0-9]{40}", web) and levels.get("web") == web
        and levels.get("api") == levels.get("worker") == sha
    ):
        return False
    if rehearsal is True and sha == PRIOR:
        # The pinned prior API reported worker state but neither deep identity field.
        return (
            (schema in (PRIOR_SCHEMA, INTERMEDIATE_SCHEMA) or worker_allowed(schema))
            and levels.get("reported_schema") is None
            and levels.get("heartbeat_release") is None
        )
    return (
        worker_allowed(schema)
        and levels.get("reported_schema") == schema
        and levels.get("heartbeat_release") == sha
    )


def utc(value):
    instant = datetime.fromisoformat(value)
    if instant.tzinfo is None:
        raise ValueError("Use a timezone-aware ISO timestamp")
    return instant.astimezone(UTC)


def window(samples, end, deadline_ms):
    """Score [end-30 days, end). Missing, ambiguous and late probes never count as good."""
    if end.tzinfo is None or end.second or end.microsecond or type(deadline_ms) is not int or deadline_ms < 1:
        raise ValueError("An exact end minute and positive deadline are required")
    end = end.astimezone(UTC)
    if not isinstance(samples, list):
        raise TypeError("Provide a list of scheduled probes")
    slots = {}
    for sample in samples:
        minute = utc(sample["minute"])
        if minute.second or minute.microsecond:
            raise ValueError("Each probe must specify its scheduled minute")
        if end - timedelta(minutes=WINDOW) <= minute < end:
            slots[minute] = None if minute in slots else sample
    classes = {}
    good = known = 0
    reasons = {"missing": WINDOW - len(slots), "ambiguous": 0, "invalid": 0, "closed": 0,
               "failed": 0, "timeout": 0, "late": 0}
    for event in slots.values():
        if not event:
            reasons["ambiguous"] += 1
            continue
        file_class = event.get("file_class")
        done = event.get("outcome") == "completed"
        if (not isinstance(file_class, str) or not re.fullmatch(r"[A-Z0-9_]{1,30}", file_class)
                or event.get("outcome") not in {"completed", "failed", "timeout"}
                or type(event.get("admitted", True)) is not bool
                or any(type(event.get(k)) is not int or event[k] < 0 for k in ("duration_ms", "queue_ms"))
                or event["queue_ms"] > event["duration_ms"]):
            reasons["invalid"] += 1
            continue
        known += 1
        if not event.get("admitted", True):
            reasons["closed"] += 1
        elif not done:
            reasons[event["outcome"]] += 1
        elif event["duration_ms"] > deadline_ms:
            reasons["late"] += 1
        else:
            good += 1
        row = classes.setdefault(file_class, {"completed": 0, "observed": 0, "max_queue_ms": 0, "latencies": []})
        row["observed"] += 1
        row["completed"] += int(done)
        row["max_queue_ms"] = max(row["max_queue_ms"], event["queue_ms"])
        row["latencies"].append(event["duration_ms"])
    for row in classes.values():
        latencies = sorted(row.pop("latencies"))
        row["p95_ms"] = latencies[math.ceil(.95 * len(latencies)) - 1]
        row["completion_fraction"] = row["completed"] / row["observed"]
    return {"scheduled_minutes": WINDOW, "through_exclusive": end.isoformat(), "deadline_ms": deadline_ms,
            "good": good, "bad": WINDOW - good, "unknown": WINDOW - known, "budget_minutes": 216,
            "bad_by_reason": reasons, "observed_bad": known - good,
            "within_budget": WINDOW - good <= 216, "complete": known == WINDOW,
            "availability_fraction": good / WINDOW if known == WINDOW else None, "by_class": classes}


def digest(content):
    return hashlib.sha256(content).hexdigest()


def _unique(pairs):
    if len(pairs) != len(dict(pairs)):
        raise ValueError("Repeated field in review record")
    return dict(pairs)


def load(path):
    return json.loads(path.read_bytes(), object_pairs_hook=_unique)


def _local_receipt(data):
    """Recognize the original CI and reference reports, including those predating the authority flag."""
    return isinstance(data, dict) and (
        data.get("authority") is False
        or data.get("simulation_only") is True
        or data.get("format") == DRAFT
        or str(data.get("kind")).strip().casefold() in {"simulation", "planned", "practice"}
        or data.get("claim") == "CI_BUILD_PROOF"
        or (
            data.get("qualified_estimates") == 0
            and isinstance(data.get("cases"), list)
            and "manifest_sha256" in data and "schema" in data
            and ("revision" in data or "parser_revision" in data)
        )
    )


def _ineligible(content):
    """Prevent the supplied local rehearsal receipts being relabeled for approval."""
    if (
        LOCAL_REVIEW_HEADER.encode() in content
        or DRAFT.encode() in content
        or b"<title>Price practice " in content
    ):
        return True
    try:
        data = json.loads(content, object_pairs_hook=_unique)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return False  # Other artifact formats still need independent inspection.
    if not isinstance(data, dict):
        return False
    # The repository's audit exports embed a single manifest or report. Inspect only these slots.
    wrappers = ("manifest", "image_manifest", "build_manifest", "report")
    return (
        _local_receipt(data)
        or any(_local_receipt(data.get(key)) for key in wrappers)
        or data.get("environment") == "disposable loopback"
        or data.get("outcome") in ("fixture_pass", "hold")
        or (isinstance(data.get("checks"), list) and isinstance(data.get("errors"), list))
        or bool(data.get("checks_failed"))
        or data.get("decision") == "hold"
        or data.get("completed") is False
        or str(data.get("status")).strip().casefold() in {"fail", "failed"}
        or str(data.get("scope", "")).startswith("Synthetic local")
        or data.get("source_database_host") in ("127.0.0.1", "localhost")
    )


def message(packet, role, reviewer):
    return json.dumps(
        ["scalecad/acceptance/v1", role, reviewer, packet],
        sort_keys=True,
        allow_nan=False,
        separators=(",", ":"),
    ).encode()


UNSPECIFIED = ("", "unknown", "unspecified", "unresolved", "pending", "tbd", "unpriced", "*")


def specified(value):
    return isinstance(value, str) and value.strip().lower() not in UNSPECIFIED


def reviewer_pins(path):
    return {
        role: (pin["reviewer"], Ed25519PublicKey.from_public_bytes(bytes.fromhex(pin["public_key"])))
        for role, pin in load(path).items()
    }


def scope_issues(scope, now):
    issues = ["scope:" + key for key in SCOPE if not specified(scope.get(key))]
    if not re.fullmatch("[a-f0-9]{40}", scope.get("release", "")):
        issues.append("scope:release")
    if scope.get("support_owner", "").strip().casefold() == scope.get("fallback_owner", "").strip().casefold():
        issues.append("scope:fallback_owner")
    for field in ("starts_at", "ends_at"):
        try:
            when = utc(scope[field])
            if (field == "starts_at" and when > now) or (field == "ends_at" and when <= now):
                issues.append("scope:" + field)
        except (KeyError, ValueError, TypeError, OverflowError):
            issues.append("scope:" + field)
    return sorted(set(issues))


def evidence_expiry(row, environment, artifacts, now):
    """Check one complete statement without allowing an unreadable date to mask the next row."""
    try:
        if (
            set(row) != EVIDENCE_FIELDS
            or row["kind"] not in {"measured", "provider"}
            or row["environment"] != environment
            or not specified(row["owner"])
            or not specified(row["limitations"])
        ):
            return None
        renewal = utc(row["renew"])
        raw = artifacts.get(row["digest"])
        if (
            not utc(row["observed"]) <= now < renewal
            or not raw
            or not raw.strip()
            or row["digest"] != digest(raw)
            or _ineligible(raw)
        ):
            return None
        return renewal
    except (KeyError, TypeError, ValueError, OverflowError, RecursionError, AttributeError):
        return None


def assess(packet, request, signatures, trust, artifacts, now):
    """The pinned reviewer trust map and actual requested scope come from outside the packet."""
    issues = []
    renewals = []
    try:
        scope = packet["scope"]
        if (
            set(packet) != {"scope", "evidence", "exceptions"}
            or packet["exceptions"] != []
            or scope != request
            or set(scope) != set(SCOPE)
        ):
            issues.append("scope_or_exception")
        invalid_scope = scope_issues(scope, now)
        issues.extend(invalid_scope)
        if not invalid_scope:
            renewals.append(utc(scope["ends_at"]))
        rows = packet["evidence"]
        if set(rows) != set(REQUIRED):
            issues.append("evidence_index")
        for name in REQUIRED:
            row = rows.get(name)
            if not row:
                issues.append("missing:" + name)
                continue
            renewal = evidence_expiry(row, request.get("environment"), artifacts, now)
            if renewal is None:
                issues.append("evidence:" + name)
            else:
                renewals.append(renewal)
        parties, keys = set(), set()
        for role in ROLES:
            if role not in trust:
                issues.append("trust:" + role)
            if not signatures.get(role):
                issues.append("approval:" + role)
            if role not in trust:
                continue
            person, public = trust[role]
            identity = person.strip().casefold()
            if not specified(person) or identity in parties or public.public_bytes_raw() in keys:
                issues.append("independence:" + role)
            parties.add(identity)
            keys.add(public.public_bytes_raw())
            if not signatures.get(role):
                continue
            try:
                public.verify(bytes.fromhex(signatures.get(role, "")), message(packet, role, person))
            except (InvalidSignature, ValueError, TypeError):
                issues.append("approval:" + role)
    except (KeyError, AttributeError, TypeError, ValueError, OverflowError, RecursionError):
        issues.append("invalid_packet_or_trust")
    return (
        {"decision": "hold", "issues": issues}
        if issues
        else {"decision": "eligible", "renew_at": min(renewals).isoformat(), "issues": []}
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    slo = modes.add_parser("window")
    slo.add_argument("samples", type=Path)
    slo.add_argument("--end", type=utc, required=True)
    slo.add_argument("--deadline-ms", type=int, required=True)
    packet = modes.add_parser("assess")
    for key in ("packet", "request", "signatures", "trust", "objects"):
        packet.add_argument("--" + key, required=True, type=Path)
    args = parser.parse_args()
    try:
        if args.mode == "window":
            result = window(load(args.samples), args.end, args.deadline_ms)
            ok = result["complete"] and result["within_budget"]
        else:
            data = load(args.packet)
            trust = reviewer_pins(args.trust)
            artifacts = {}
            for row in data["evidence"].values():
                sha = row["digest"]
                if (
                    re.fullmatch("[0-9a-f]{64}", sha)
                    and not (args.objects / sha).is_symlink()
                    and (args.objects / sha).is_file()
                ):
                    artifacts[sha] = (args.objects / sha).read_bytes()
            result = assess(
                data, load(args.request), load(args.signatures), trust, artifacts, datetime.now(UTC)
            )
            ok = result["decision"] == "eligible"
    except (OSError, KeyError, ValueError, TypeError, AttributeError, RecursionError, OverflowError):
        result, ok = {"decision": "hold", "issues": ["missing_or_invalid_input"]}, False
    print(json.dumps(result, indent=2))
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
