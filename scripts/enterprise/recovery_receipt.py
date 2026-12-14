"""Strict, standard-library-only reader for the hosted S09/S10 rehearsal."""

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
}


def _canonical(value):
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()


def summary(revision, tree, run_id, attempt, receipts_sha256, checks):
    for value, pattern in (
        (revision, "[a-f0-9]{40}"), (tree, "[a-f0-9]{40}"), (receipts_sha256, "[a-f0-9]{64}"),
        (run_id, "[1-9][0-9]{0,19}"), (attempt, "[1-9][0-9]{0,19}"),
    ):
        if not isinstance(value, str) or not re.fullmatch(pattern, value):
            raise ValueError("Invalid recovery rehearsal identity")
    if _canonical(checks) != _canonical(EXPECTED):
        raise ValueError("Incomplete recovery rehearsal")
    data = dict(version=1, kind="simulation", authority=False, decision="hold", revision=revision,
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
