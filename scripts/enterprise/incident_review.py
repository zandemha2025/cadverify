"""Observe the isolated recovery case before its database cluster is removed."""

from __future__ import annotations

import json
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

from release_policy import digest, load, utc
from tenant_recovery import ROOT, database_lab

# Compare immutable business facts. The rerun may supersede decisions or append transfer attempts.
FACTS = {
    "usage_designs": "part_number,revision,iteration,configuration",
    "decision_usages": "usage_id,version,snapshot_hash,snapshot",
    "usage_reviews": "decision_id,actor,seat,action,sequence,grant_id,snapshot_hash",
    "supplier_invitations": "manifest,manifest_sha256",
    "supplier_transfers": "invitation_id,actor_id,action,outcome,artifact_sha256",
    "supplier_replies": "invitation_id,actor_id,body",
    "supplier_cost_evidence": "usage_id,usage_version,fingerprint,status",
    "supplier_evidence_reviews": "evidence_id,actor_id,decision,fingerprint",
    "jobs": "user_id,job_type,status",
}
SEATS = ("engineering", "purchasing", "quality")


def encode(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def reconcile(reference, actual):
    """Replayed restrictions and new activity cannot substitute for confirmed work."""
    return {
        table: {
            "expected": len(expected),
            "missing": len(expected.keys() - actual[table].keys()),
            "changed": sum(
                expected[key] != actual[table][key] for key in expected.keys() & actual[table].keys()
            ),
            "additional": len(actual[table].keys() - expected.keys()),
        }
        for table, expected in reference.items()
    }


def _ledger(fetch, db):
    tables = {}
    for table, fields in FACTS.items():
        rows = fetch(db, "SELECT org_id,id," + fields + " FROM " + table)
        tables[table] = {(row["org_id"], row["id"]): digest(encode(row)) for row in rows}
    return tables


def _scope(fetch, recovery):
    issues = fetch(
        "snapshot",
        "SELECT i.*, c.recipient_id FROM supplier_invitations i "
        "JOIN supplier_contacts c ON c.id=i.contact_id AND c.org_id=i.org_id ORDER BY i.created_at",
    )
    transfers = fetch("snapshot", "SELECT * FROM supplier_transfers ORDER BY created_at")
    reviews = fetch("snapshot", "SELECT * FROM usage_reviews ORDER BY sequence")
    holds = fetch("snapshot", "SELECT org_id,resource FROM tenant_data_holds WHERE released_at IS NULL")
    rows = []
    for item in issues:
        manifest = item["manifest"]
        action = [t for t in transfers if t["invitation_id"] == item["id"] and t["org_id"] == item["org_id"]]
        released = [t for t in action if t["outcome"] == "released"]
        history = [
            r
            for r in reviews
            if r["org_id"] == item["org_id"]
            and r["decision_id"] == manifest["decision_id"]
            and r["snapshot_hash"] == manifest["snapshot_hash"]
        ]
        approvals = [
            r for r in history if r["action"] == "approve" and utc(r["created_at"]) <= utc(item["created_at"])
        ]
        resources = {h["resource"] for h in holds if h["org_id"] == item["org_id"]}
        rows.append(
            {
                "revision": manifest["revision"],
                "manifest": item["manifest_sha256"],
                "hash_matches": digest(encode(manifest)) == item["manifest_sha256"],
                "released": [
                    {"kind": t["action"], "sha256": t["artifact_sha256"], "at": t["created_at"]}
                    for t in released
                ],
                "recipient_matches": manifest["recipient_id"] == item["recipient_id"]
                and all(t["actor_id"] == item["recipient_id"] for t in released),
                "denied": sorted({t["action"] for t in action if t["outcome"] == "denied"}),
                "revoked": item["revoked_at"] is not None,
                "issued_at": item["created_at"],
                "revision_link": manifest["previous_id"] == (issues[0]["id"] if rows else None),
                "protected": {item["manifest_sha256"], manifest["cad_sha256"]} <= resources,
                "approval_seats": sorted(r["seat"] for r in approvals),
                "approved_history": manifest["approvals"]
                == [[r["id"], r["grant_id"], r["actor"], r["action"]] for r in approvals],
                "independent": len({r["actor"] for r in approvals} | {item["actor_id"], item["recipient_id"]})
                == 5,
                "withdrawn": sorted(r["seat"] for r in history if r["action"] == "withdraw"),
            }
        )
    draft_at = datetime.now(UTC)
    return {
        "kind": "simulation",
        "recipients": len({i["recipient_id"] for i in issues}),
        "issuing_organizations": len({i["org_id"] for i in issues}),
        "invitations": rows,
        "all_releases": sum(t["outcome"] == "released" for t in transfers),
        "drafted_at": draft_at.isoformat(),
        "next_update": (draft_at + timedelta(hours=1)).isoformat(),
        "internal_only": recovery["draft_only"],
        "sent": False,
    }


def capture(folder: Path):
    """Only call inside a fresh lab. The private socket and every database name originate here."""
    with database_lab(folder) as (root, env, command):
        command(sys.executable, "-m", "alembic", "upgrade", "head")
        command(
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "--tb=short",
            "-p",
            "no:cacheprovider",
            str(ROOT / "scripts/enterprise/recovery_cases.py"),
        )
        recovery = load(folder / ("recovery-" + env["E2E_RUN_ID"] + ".json"))
        command("createdb", "-U", "drill", "-h", str(root), "snapshot")
        command(
            "pg_restore",
            "-U",
            "drill",
            "-h",
            str(root),
            "--exit-on-error",
            "--no-owner",
            "-d",
            "snapshot",
            str(root / "consistent"),
        )

        def fetch(db, query):
            return json.loads(
                subprocess.check_output(
                    ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", str(root), "-U", "drill", db],
                    env=env,
                    input="SELECT coalesce(json_agg(t),'[]') FROM (" + query + ") t",
                    text=True,
                )
            )

        reference = _ledger(fetch, "snapshot")
        report = {
            **_scope(fetch, recovery),
            "comparison": {db: reconcile(reference, _ledger(fetch, db)) for db in ("earlier", "consistent")},
            "checkpoint": fetch("snapshot", "SELECT marker FROM restore_point")[0]["marker"],
        }
        (folder / "incident.json").write_bytes(encode(report))


def recovery_checks(report, side, journal):
    """Reconcile observed events with the original signed-in exercise, without reopening access."""
    issues = []
    if (
        side["status"] != "PASS"
        or side["source_database_host"] != "localhost"
        or side["restore_database"] != "pilot_restore_drill"
        or side["dump_bytes"] <= 0
        or side["alembic_version_rows"] != 1
        or side["public_table_count"] <= 0
    ):
        issues.append("side_database")

    if (
        utc(journal["checkpoint"]) != utc(report["restore_point_utc"])
        or not 0 <= report["recovery_point_age_seconds"] < 86400
        or not 0 <= report["verified_seconds"] < 28800
    ):
        issues.append("restore_budget_or_checkpoint")

    clocks = report["timeline"]
    moments = [
        utc(clocks[key])
        for key in (
            "manifest_B_received",
            "reported",
            "detected",
            "contained",
            "verified_replacement",
            "restore_verified",
        )
    ]
    received, reported, detected, contained, replaced, verified = moments
    drafted = utc(journal["drafted_at"])
    if (
        sorted(moments) != moments
        or not replaced <= utc(journal["checkpoint"]) <= verified
        or (detected - reported).total_seconds() != report["detection_seconds"]
        or (contained - reported).total_seconds() != report["containment_seconds"]
    ):
        issues.append("timeline")
    if (
        not verified <= drafted <= reported + timedelta(hours=1)
        or utc(journal["next_update"]) <= drafted
        or journal["sent"] is not False
        or not journal["internal_only"]
        or journal["internal_only"] != report["draft_only"]
    ):
        issues.append("internal_notice")
    if (
        set(report["roles"]) != {"technical_lead", "alternate", "privacy", "buyer", "communications"}
        or len(set(report["roles"].values())) != 5
        or not all(report["roles"].values())
        or not report["follow_up"]
    ):
        issues.append("exercise_owners")

    deliveries = report["reconciled"]
    original, replacement = journal["invitations"]
    if (
        journal["recipients"] != 1
        or journal["issuing_organizations"] != 1
        or journal["all_releases"] != 2
        or any(deliveries[field] != 1 for field in ("recipients", "released", "local_bodies"))
        or deliveries["prior_copies_recallable"] is not False
    ):
        issues.append("unexpected_recipient_or_release")
    for invitation in (original, replacement):
        if (
            not all(
                invitation[k] is True
                for k in (
                    "hash_matches",
                    "recipient_matches",
                    "revision_link",
                    "independent",
                    "approved_history",
                )
            )
            or invitation["approval_seats"] != list(SEATS)
            or len(invitation["released"]) != 1
            or invitation["released"][0]["kind"] != "zip"
            or utc(invitation["issued_at"]) > utc(invitation["released"][0]["at"])
        ):
            issues.append("recipient_manifest_or_review")
    if (
        original["revision"] != "B"
        or not original["revoked"]
        or original["withdrawn"] != ["quality"]
        or not original["protected"]
        or original["denied"] != ["cad", "preview", "reply", "zip"]
        or original["manifest"] != deliveries["manifest_sha256"]
        or not original["released"]
        or original["released"][0]["sha256"] != deliveries["zip_sha256"]
        or utc(original["released"][0]["at"]) > received
    ):
        issues.append("wrong_drawing_containment")
    if (
        replacement["revision"] != "C"
        or replacement["revoked"]
        or replacement["withdrawn"]
        or replacement["manifest"] == original["manifest"]
        or utc(replacement["issued_at"]) < contained
        or not replacement["released"]
        or utc(replacement["released"][0]["at"]) > replaced
    ):
        issues.append("replacement_timing_or_scope")
    replay = report["earlier_restrictions_replayed"]
    if replay != {
        "holds": 2,
        "disposed": 1,
        "grants": 1,
        "invitations": 1,
        "withdrawn_decisions": 1,
        "memberships": 1,
        "keys": 1,
        "public_links": 1,
    }:
        issues.append("restriction_replay")
    current = journal["comparison"]["consistent"]
    earlier = journal["comparison"]["earlier"]
    if set(current) != set(FACTS) or set(earlier) != set(FACTS):
        issues.append("ledger_coverage")
    for table in FACTS:
        row = current[table]
        if (
            row["expected"] != report["counts"].get(table, 1)
            or row["expected"] < 1
            or row["missing"]
            or row["changed"]
            or row["additional"] != {"decision_usages": 1, "supplier_transfers": 9}.get(table, 0)
        ):
            issues.append("restored_rows:" + table)
        if earlier[table]["expected"] != row["expected"]:
            issues.append("checkpoint_mismatch:" + table)
    if (
        earlier["supplier_cost_evidence"]["missing"] != 1
        or earlier["supplier_evidence_reviews"]["missing"] != 1
    ):
        issues.append("missing_loss_counterexample")
    return issues
