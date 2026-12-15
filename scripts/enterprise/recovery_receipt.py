"""Strict, standard-library-only reader for the hosted S09–S11 rehearsal."""

import json
import re
from hashlib import sha256

EXPECTED = {
    "S09": {
        "Restored tables reconciled": 13,
        "Restrictions replayed": 9,
        "Deliberate changes refused": 7,
    },
    "S10": {
        "Recipients traced": 1,
        "Original and replacement transfers reconciled": 2,
        "Withdrawn access paths refused": 4,
        "Restored transfers authorized": 1,
        "Altered incident records refused": 3,
    },
    "S11": {
        "Prior startups refused": 1,
        "Held links served by the isolated legacy build": 1,
        "Results read by the fallback build": 2,
        "Results reproduced after restore": 2,
        "Held links denied after restore": 1,
        "Sibling links served after restore": 1,
        "Writes confined to their own cluster": 2,
        "Fresh writes persisted after restore": 1,
        "Distinct originals opened in 3D": 6,
    },
}


def _canonical(value):
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()


def reopened_originals(report):
    """Require four matching previews and one distinct later upload on each service."""
    histories = report.get("reopened")
    if not isinstance(histories, dict) or histories.keys() != {"primary", "restored"}:
        return 0
    common = {report[key]["mesh_sha256"] for key in ("prior_result", "compatible_result",
                                                     "expanded_write", "candidate_result")}
    for name, extra in (("primary", "rollback_write"), ("restored", "restored_write")):
        views = histories[name]
        if not isinstance(views, dict) or views.keys() != common | {report[extra]["mesh_sha256"]}:
            return 0
        if not all(isinstance(v, str) and re.fullmatch("[0-9a-f]{64}", v) for v in views.values()):
            return 0
    primary, restored = histories["primary"], histories["restored"]
    if any(primary[key] != restored[key] for key in common):
        return 0
    combined = primary | restored
    return len(combined) if len(set(combined.values())) == 6 else 0


def release_counts(report):
    """Project the verified private release rehearsal onto the public S11 counts."""
    rollback = report["legacy_shares"]["rollback"]
    restored = report["legacy_shares"]["restored"]
    isolation = report["isolation"]
    return {
        "Prior startups refused": int(report["rollback_startup"]["exit_code"] == 255),
        "Held links served by the isolated legacy build": int(
            report["observations"]["rollback"]["admitted"] is False
            and rollback["hold"] is True and rollback["http"][0] == 200
        ),
        "Results read by the fallback build": sum((
            report["fallback_result"] == report["candidate_result"],
            report["fallback_later"] == report["rollback_write"],
        )),
        "Results reproduced after restore": sum((
            report["restored_result"] == report["candidate_result"],
            report["restored_prior"] == report["prior_result"],
        )),
        "Held links denied after restore": int(restored["hold"] is True and restored["http"][0] == 404),
        "Sibling links served after restore": int(restored["http"][1] == 200),
        "Writes confined to their own cluster": sum((
            isolation["later_on_primary"] == 1 and isolation["later_on_restore"] == 0,
            isolation["fresh_on_primary"] == 0 and isolation["fresh_on_restore"] == 1,
        )),
        "Fresh writes persisted after restore": report["restored_write"]["persisted_rows"],
        "Distinct originals opened in 3D": reopened_originals(report),
    }


def summary(revision, tree, run_id, attempt, receipts_sha256, checks):
    for value, pattern in (
        (revision, "[a-f0-9]{40}"), (tree, "[a-f0-9]{40}"), (receipts_sha256, "[a-f0-9]{64}"),
        (run_id, "[1-9][0-9]{0,19}"), (attempt, "[1-9][0-9]{0,19}"),
    ):
        if not isinstance(value, str) or not re.fullmatch(pattern, value):
            raise ValueError("Invalid recovery rehearsal identity")
    if _canonical(checks) != _canonical(EXPECTED):
        raise ValueError("Incomplete recovery rehearsal")
    data = dict(version=2, kind="simulation", authority=False, decision="hold", revision=revision,
                tree=tree, run_id=run_id, attempt=attempt, receipts_sha256=receipts_sha256, checks=checks)
    return {**data, "sha256": sha256(_canonical(data)).hexdigest()}


def verify_summary(data, revision, tree, run_id, attempt):
    """The join supplies its own Git and run identity, and rejects duplicate JSON fields on input."""
    if not isinstance(data, dict):
        raise ValueError("Invalid recovery summary")
    expected = summary(revision, tree, run_id, attempt, data.get("receipts_sha256"), EXPECTED)
    if _canonical(data) != _canonical(expected):
        raise ValueError("Recovery summary does not match this run")
    return data["checks"]
