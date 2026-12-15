"""Make a private worksheet, then freeze redacted evidence for independent review."""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import json
import os
import shutil
from datetime import UTC, datetime
from pathlib import Path

import release_policy as policy

QUESTIONS = {
    "tenant": "Which organization and workspace are covered?",
    "environment": "Which deployment will receive the data?",
    "data_class": "Which data classification did the buyer authorize?",
    "use": "What work may this team do?",
    "facilities": "Which facilities are in scope?",
    "providers": "Which providers may process these records?",
    "regions": "Where may each copy be stored and processed?",
    "policy_revision": "Which policy and revision apply?",
    "allowed_roles": "Which roles may read, edit, approve and release?",
    "export_rules": "Which recipients and exports are allowed?",
    "retention": "How long may each copy be kept?",
    "legal_hold": "Who can apply and release holds?",
    "ip_rights": "Who owns the inputs, derived data and outputs?",
    "incident_deadlines": "Who must be notified, and by when?",
    "support_owner": "Who covers first response?",
    "fallback_owner": "Who is the independent backup?",
    "support_hours": "Which staffed hours and time zone apply?",
    "holiday_calendar": "Which holiday calendar applies?",
    "cost_scope": "Which costs are funded, by whom, and up to what amount?",
    "exit_terms": "Which return, transfer and deletion terms apply?",
    "assessments": "Which independent assessments does the buyer require?",
    "excluded_operations": "What must stay outside this deployment?",
    "stop_conditions": "When must processing stop?",
    "deletion_owner": "Who is accountable for deletion and confirmation?",
    "release": "Which exact release is under review? Use all 40 lowercase Git characters.",
    "starts_at": "When does the review take effect?",
    "ends_at": "When does this scope expire?",
}
PROOFS = {
    "S01": "Data inventory and copy locations",
    "S02": "Program, facility and use permissions",
    "S03": "Identity changes across sessions and keys",
    "S04": "Processing location and key controls",
    "S05": "Retention, legal holds and exit",
    "S06": "Audit delivery and privacy",
    "S07": "CAD workload isolation and external processing",
    "S08": "Named supplier access and revocation",
    "S09": "Tenant restore and recovery timing",
    "S10": "Incident response and notification",
    "S11": "Service levels, rollback and recovery",
    "software_agreement": "Software agreement",
    "data_processing_terms": "Data processing terms",
    "subprocessors": "Approved subprocessors and responsibilities",
    "no_unauthorized_reuse": "Prohibition on unauthorized reuse",
    "image_digests": "Digests of deployed images",
    "build_provenance": "Builder identity and signed build record",
    "dependency_inventory": "Dependency inventory for this release",
    "assessment_disposition": "Disposition of required assessments",
}
GUIDANCE = {
    "S01": "Ask your platform lead for a map of every copy, including backups, with its provider, region and retention period.",
    "S02": "Ask the buyer’s program lead for approved roles, actions and expiry dates by facility and part revision.",
    "S03": "Ask the buyer’s identity administrator for a redacted log showing when a suspension blocked sessions and API keys.",
    "S04": "Ask your hosting provider for processing locations, key owners and the results of key rotation and restore tests.",
    "S05": "Ask the buyer’s data owner for the retention schedule, hold authority and exit checklist covering all copies.",
    "S06": "Ask your security lead for redacted audit events and matching delivery receipts from the buyer’s monitoring system.",
    "S07": "Ask your platform team for CAD worker isolation test results and a list of external services that received data.",
    "S08": "Ask the buyer’s procurement lead for a redacted review showing what a supplier could open before and after revocation.",
    "S09": "Ask operations for two restore reports showing recovery time and data loss across records, files and keys.",
    "S10": "Ask the incident lead for a reviewed response timeline with notification deadlines, recipients and decision owners.",
    "S11": "Ask the release lead for 30 days of service checks and a rollback report showing when processing recovered.",
    "software_agreement": "Ask the buyer’s contract manager for the signed software agreement covering this use.",
    "data_processing_terms": "Ask the buyer’s privacy lead for agreed terms covering data types, purposes, locations and deletion.",
    "subprocessors": "Ask the buyer’s privacy lead for the approved list of subprocessors, their tasks and processing locations.",
    "no_unauthorized_reuse": "Ask the contract owner for the agreed clause restricting reuse of drawings, derived data and results.",
    "image_digests": "Ask the deployment lead for the image digests running in the target environment for this release.",
    "build_provenance": "Ask the build team for the signed record linking the builder’s identity, this commit and the image digests.",
    "dependency_inventory": "Ask the release lead for a list of components and exact versions shipped in this release.",
    "assessment_disposition": "Ask the buyer’s security team for the independent assessment results or a written decision that none applies.",
}
FIELDS = (policy.EVIDENCE_FIELDS - {"digest"}) | {"file"}
SOURCES = ("", "measured", "provider", "simulation", "planned")


def blank():
    return {
        "format": policy.DRAFT,
        "scope": {key: "unpriced" if key == "cost_scope" else "" for key in policy.SCOPE},
        "evidence": {name: dict.fromkeys(sorted(FIELDS), "") for name in policy.REQUIRED},
        "exceptions": [],
    }


def _fields(row, expected):
    return isinstance(row, dict) and set(row) == set(expected) and all(isinstance(x, str) for x in row.values())


def valid(draft):
    return (
        isinstance(draft, dict)
        and set(draft) == set(blank())
        and draft["format"] == policy.DRAFT
        and _fields(draft["scope"], policy.SCOPE)
        and isinstance(draft["evidence"], dict)
        and set(draft["evidence"]) == set(policy.REQUIRED)
        and all(_fields(row, FIELDS) and row["kind"] in SOURCES for row in draft["evidence"].values())
        and isinstance(draft["exceptions"], list)
        and all(_fields(row, ("owner", "action")) for row in draft["exceptions"])
    )


def _write(path, data):
    # Keep records private even if the caller's default umask is permissive.
    with path.open("xb") as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(data)


def worksheet(draft, output):
    here = Path(__file__).parent
    details = json.dumps(
        {
            "draft": draft,
            "questions": QUESTIONS,
            "proofs": PROOFS,
            "guidance": GUIDANCE,
            "sources": SOURCES,
            "unknown": policy.UNSPECIFIED,
        },
        ensure_ascii=True,
    )
    script = (here / "acceptance.js").read_text()
    pin = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
    page = (here / "acceptance.html").read_text()
    # Insert escaped data last. An answer may literally contain a template marker.
    page = (
        page.replace("SCRIPT_HASH", pin)
        .replace("SCRIPT_BODY", script)
        .replace("FORM_DATA", html.escape(details))
    )
    _write(output, page.encode())


def _artifact(folder, filename):
    if (
        not policy.specified(filename)
        or filename in {".", ".."}
        or "/" in filename
        or "\\" in filename
        or "\x00" in filename
        or folder.is_symlink()
    ):
        return None
    path = folder / filename
    try:
        if not path.is_file() or path.is_symlink():
            return None
        raw = path.read_bytes()
        return raw if raw.strip() else None
    except OSError:
        return None


def _snapshot(draft, source, request, pins, now):
    scope = draft["scope"]
    issues = []
    for field, value in scope.items():
        if request.get(field) != value:
            issues.append("request:" + field)
    if set(request) != set(policy.SCOPE):
        issues.append("request_fields")
    if draft["exceptions"]:
        issues.append("exceptions")
    artifacts = {}
    packet = {"scope": scope, "evidence": {}, "exceptions": draft["exceptions"]}
    for name in policy.REQUIRED:
        row = dict(draft["evidence"][name])
        raw = _artifact(source, row.pop("file"))
        row["digest"] = policy.digest(raw) if raw else ""
        if raw:
            artifacts[row["digest"]] = raw
        packet["evidence"][name] = row
    check = policy.assess(packet, request, {}, pins, artifacts, now)
    approvals = {"approval:" + role for role in policy.ROLES}
    issues.extend(x for x in check["issues"] if x not in approvals)
    if not approvals.issubset(check["issues"]):
        issues.append("incomplete_review")
    return packet, artifacts, sorted(set(issues))


def prepare(draft, source, output, request, pins):
    packet, artifacts, issues = _snapshot(draft, source, request, pins, datetime.now(UTC))
    if issues:
        return {"decision": "hold", "issues": issues}, 1
    output.mkdir(mode=0o700)
    try:
        (output / "objects").mkdir(mode=0o700)
        (output / "messages").mkdir(mode=0o700)
        for sha, data in artifacts.items():
            _write(output / "objects" / sha, data)
        for role in policy.ROLES:
            _write(output / "messages" / (role + ".json"), policy.message(packet, role, pins[role][0]))
        # A completed folder always has packet.json, written last.
        data = json.dumps(packet, sort_keys=True, indent=2).encode() + b"\n"
        _write(output / "packet.json", data)
    except BaseException:
        shutil.rmtree(output)
        raise
    return {"decision": "hold", "packet_sha256": policy.digest(data), "pending": list(policy.ROLES)}, 0


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    fresh = modes.add_parser("worksheet", help="Open a new or saved draft offline")
    fresh.add_argument("output", type=Path)
    fresh.add_argument("--resume", type=Path)
    freeze = modes.add_parser("prepare", help="Prepare a new folder for the three reviewers")
    freeze.add_argument("resume", type=Path, metavar="DRAFT")
    freeze.add_argument("files", type=Path)
    freeze.add_argument("output", type=Path)
    freeze.add_argument("--request", type=Path, required=True)
    freeze.add_argument("--trust", type=Path, required=True)
    args = parser.parse_args()
    draft = policy.load(args.resume) if args.resume else blank()
    if not valid(draft):
        return {"decision": "hold", "issues": ["invalid_draft"]}, 1
    if args.mode == "worksheet":
        worksheet(draft, args.output)
        return {"decision": "hold", "worksheet": "saved"}, 0
    return prepare(draft, args.files, args.output, policy.load(args.request), policy.reviewer_pins(args.trust))


if __name__ == "__main__":
    try:
        report, code = run()
    except FileExistsError:
        report, code = {"decision": "hold", "issues": ["output_exists"]}, 1
    except (OSError, AttributeError, KeyError, ValueError, TypeError, OverflowError, RecursionError):
        report, code = {"decision": "hold", "issues": ["missing_or_invalid_input"]}, 1
    print(json.dumps(report, indent=2))
    raise SystemExit(code)
