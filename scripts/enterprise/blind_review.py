"""Freeze predictions, export a blind packet and score detached reviewer ballots offline."""

import argparse
import hashlib
import json
import os
import secrets
import unicodedata
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path
from typing import Annotated, Literal, get_args

import reference_corpus
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from nist import EXPECTED as ARCHIVE_SHA256
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, TypeAdapter

REVIEWERS = ("a", "b")
ROLES = (*REVIEWERS, "adjudicator")
Role = Literal["a", "b", "adjudicator"]
MAX_TEXT = 512
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_TEXT)]
Digest = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
Decision = Literal["eligible", "blocked", "abstained"]
LIMIT_MM = 100
LIMITS_SITE = "Synthetic desk"
LIMITS_METHOD = "Synthetic desk dimensions"
LIMITS_CRITERION = f"Fit inside a {LIMIT_MM} mm cube without rotation."


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Reviewer(Strict):
    identity: Text
    key: Digest
    authority: Text
    valid_through: Text


class Case(Strict):
    id: Text
    site: Text
    criterion: Text
    severity: Literal["critical", "major", "minor"]
    drawing_sha256: Digest
    prediction: Decision


class Review(Strict):
    method: Text
    as_of: Text
    roster: dict[Role, Reviewer]
    cases: list[Case] = Field(min_length=1, max_length=10000)


class Label(Strict):
    packet_sha256: Digest
    role: Role
    token: Digest
    drawing_sha256: Digest
    decision: Decision
    reasoning: Text
    uncertainty: Text | None = None
    exception: Text | None = None
    conflict_sha256: Digest | None = None


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def identity(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def drawing_fields(source):
    if "drawing_sha256" in source:
        return {"drawing_sha256": source["drawing_sha256"]}
    x, y, z = source["coordinates"]
    drawing = {"units": source["units"], "vertices": [[0, 0, 0], [x, 0, 0], [0, y, 0], [0, 0, z]]}
    return {"drawing": drawing, "drawing_sha256": digest(drawing)}


def check_geometry(report, families, members):
    """Recompute the family gate from measurements, including the other representation."""
    if (
        report["schema"] != 2
        or report["manifest_sha256"] != reference_corpus.PINNED
        or report["outcome"] != "pass"
        or report["blocked_families"]
        or report["native_exits"] != 0
    ):
        raise ValueError("Geometry report is on hold or for another corpus")
    observed = {row["id"]: row for row in report["cases"]}
    if len(observed) != len(report["cases"]):
        raise ValueError("Duplicate geometry result")
    for case in members.values():
        if case["family"] not in families:
            continue
        row = observed.get(case["id"])
        if (
            not row
            or ("member" in case and report.get("archive_sha256") != ARCHIVE_SHA256)
            or any(row.get(k) != case.get(k) for k in ("family", "split", "sha256", "drawing_sha256"))
            or row["issues"]
            or reference_corpus.assess(case, row)
        ):
            raise ValueError("Missing or failed geometry comparison")
    return observed


def _build(raw, nonce, geometry):
    run = Review.model_validate(raw)
    roster = run.roster
    if (
        set(roster) != set(ROLES)
        or len({identity(s.identity) for s in roster.values()}) != 3
        or len({s.key for s in roster.values()}) != 3
    ):
        raise ValueError("Three distinct reviewers and keys are required")
    for signer in roster.values():
        Ed25519PublicKey.from_public_bytes(bytes.fromhex(signer.key))
        if date.fromisoformat(signer.valid_through) < date.fromisoformat(run.as_of):
            raise ValueError("Reviewer authority expired at the review date")
    members = {
        c["id"]: c
        for c in reference_corpus.read_manifest()["cases"]
        if c["split"] == "holdout" and c["expected"] == "geometry"
    }
    identities = set()
    public = []
    private = []
    for case in run.cases:
        source = members.get(case.id)
        if not source:
            raise ValueError("Only held-out geometry can be reviewed")
        drawing = drawing_fields(source)
        if drawing["drawing_sha256"] != case.drawing_sha256:
            raise ValueError("Wrong companion drawing")
        # The NIST exports are representations of one design. Separate uses can
        # have different criteria or sites, but a re-export adds no new use.
        use = (source.get("drawing_sha256", source["sha256"]), identity(case.site), identity(case.criterion))
        if use in identities:
            raise ValueError("Duplicate design, site and criterion")
        identities.add(use)
        token = digest([nonce, use])
        public.append(
            {
                "token": token,
                "site": case.site,
                "units": source["units"],
                "source_sha256": source["sha256"],
                **drawing,
                "criterion": case.criterion,
            }
        )
        private.append({"token": token, "family": source["family"], "design": use[0], **case.model_dump()})
    if geometry is not None:
        check_geometry(geometry, {item["family"] for item in private}, members)
    packet = {"version": 2, "as_of": run.as_of, "cases": public}
    if run.method == LIMITS_METHOD and all(item["family"] == "limits" for item in private):
        packet["review_keys"] = {role: signer.key for role, signer in roster.items()}
    return {
        "manifest_sha256": reference_corpus.PINNED,
        "nonce": nonce,
        "run": run.model_dump(),
        "packet": packet,
        "expected": private,
        "geometry": geometry,
    }


def prepare(run, geometry=None):
    return _build(run, secrets.token_hex(32), geometry)


def dispute(ballots):
    return digest(sorted(ballots, key=lambda row: row["label"]["role"]))


def sign(
    packet,
    key,
    index,
    role,
    decision,
    *,
    reasoning="Synthetic fixture control",
    exception=None,
    uncertainty=None,
    conflict=None,
):
    case = packet["cases"][index]
    label = Label(
        packet_sha256=digest(packet),
        role=role,
        token=case["token"],
        drawing_sha256=case["drawing_sha256"],
        decision=decision,
        reasoning=reasoning,
        exception=exception,
        uncertainty=uncertainty,
        conflict_sha256=dispute(conflict) if conflict else None,
    ).model_dump()
    return {"label": label, "signature": key.sign(canonical(label)).hex()}


def _verified(packet, keys, ballots):
    packets = defaultdict(dict)
    fingerprint = digest(packet)
    drawings = {c["token"]: c["drawing_sha256"] for c in packet["cases"]}
    if not isinstance(ballots, list) or len(ballots) > 3 * len(drawings):
        raise ValueError("Unexpected ballot count")
    for ballot in ballots:
        if (
            not isinstance(ballot, dict)
            or set(ballot) != {"label", "signature"}
            or not isinstance(ballot["signature"], str)
        ):
            raise ValueError("Malformed signed ballot")
        mark = Label.model_validate(ballot["label"])
        if mark.packet_sha256 != fingerprint or drawings.get(mark.token) != mark.drawing_sha256:
            raise ValueError("The ballot is for another packet or drawing")
        if (mark.role == "adjudicator") != (mark.conflict_sha256 is not None):
            raise ValueError("Only an adjudicator can resolve a disagreement")
        if mark.role in packets[mark.token]:
            raise ValueError("Duplicate vote")
        key = keys[mark.role]
        try:
            Ed25519PublicKey.from_public_bytes(bytes.fromhex(key)).verify(
                bytes.fromhex(ballot["signature"]), canonical(ballot["label"])
            )
        except InvalidSignature as exc:
            raise ValueError("Invalid ballot signature") from exc
        packets[mark.token][mark.role] = ballot
    return packets


def _decision(case, votes):
    initial = [votes[r] for r in REVIEWERS if r in votes]
    split = len(initial) == 2 and initial[0]["label"]["decision"] != initial[1]["label"]["decision"]
    arbiter = votes.get("adjudicator", {}).get("label")
    if arbiter and (not split or arbiter["conflict_sha256"] != dispute(initial)):
        raise ValueError("Adjudication does not match two disputed ballots")
    choice = None
    if arbiter:
        choice = arbiter["decision"]
    elif len(initial) == 2 and not split:
        choice = initial[0]["label"]["decision"]
    if choice in (None, "abstained"):
        category = "missing"
    elif case["prediction"] == "abstained":
        category = "abstained"
    elif case["prediction"] == choice:
        category = "correct"
    else:
        category = "false_" + case["prediction"]
    return {
        "token": case["token"],
        "category": category,
        "prediction": case["prediction"],
        "reference": choice,
        "disagreements": int(split),
        "adjudicated": int(bool(arbiter)),
        "reviewer_abstained": int(any(v["label"]["decision"] == "abstained" for v in votes.values())),
        "exceptions": int(any(v["label"].get("exception") for v in votes.values())),
        "uncertain": int(any(v["label"].get("uncertainty") for v in votes.values())),
    }


CATEGORIES = ("correct", "false_eligible", "false_blocked", "abstained", "missing")


def _totals(counts):
    evaluated = sum(counts[c] for c in CATEGORIES[:3])
    return {
        **dict.fromkeys((*CATEGORIES, "correct_eligible", "correct_blocked"), 0),
        **counts,
        "evaluated": evaluated,
        "coverage": evaluated / counts["denominator"],
    }


def score(frozen, anchor, ballots):
    if digest(frozen) != anchor or _build(frozen["run"], frozen["nonce"], frozen["geometry"]) != frozen:
        raise ValueError("Frozen predictions, geometry or roster changed")
    keys = {role: signer["key"] for role, signer in frozen["run"]["roster"].items()}
    votes = _verified(frozen["packet"], keys, ballots)
    grouped = {k: defaultdict(Counter) for k in ("family", "site", "severity")}
    slices = defaultdict(Counter)
    counts = Counter()
    critical = set()
    rows = []
    for case in frozen["expected"]:
        row = _decision(case, votes[case["token"]])
        rows.append(row)
        tick = {"denominator": 1, row["category"]: 1, **{k: v for k, v in row.items() if isinstance(v, int)}}
        if row["category"] == "correct":
            tick["correct_" + case["prediction"]] = 1
        counts.update(tick)
        for k in grouped:
            grouped[k][case[k]].update(tick)
        slices[case["family"], case["site"], case["severity"]].update(tick)
        if case["severity"] == "critical" and row["category"] == "false_eligible":
            critical.add(case["family"])
    clean = counts["correct"] == counts["denominator"] and not any(
        counts[k] for k in ("uncertain", "exceptions", "reviewer_abstained")
    )
    return {
        "outcome": "fixture_pass" if clean else "hold",
        "qualified": False,
        "independent_human_review_verified": False,
        "frozen_sha256": anchor,
        "ballots_sha256": digest(ballots),
        "geometry_sha256": digest(frozen["geometry"]) if frozen["geometry"] is not None else None,
        "distinct_designs": len({c["design"] for c in frozen["expected"]}),
        "critical_holds": sorted(critical),
        "total": _totals(counts),
        "rows": rows,
        "by_family_site_severity": [
            {"family": family, "site": site, "severity": severity, **_totals(tally)}
            for (family, site, severity), tally in sorted(slices.items())
        ],
        **{
            "by_" + k: {label: _totals(tally) for label, tally in entries.items()}
            for k, entries in grouped.items()
        },
    }


def _fixture(cases):
    keys = {role: Ed25519PrivateKey.generate() for role in ROLES}
    roster = {
        role: {
            "identity": "test-" + role,
            "key": key.public_key().public_bytes_raw().hex(),
            "authority": "Synthetic reviewer",
            "valid_through": "2026-12-31",
        }
        for role, key in keys.items()
    }
    return {
        "method": "Synthetic adversarial decisions",
        "as_of": "2026-12-01",
        "roster": roster,
        "cases": cases,
    }, keys


def fixture():
    drawings = {case["id"]: case.get("drawing_sha256") for case in reference_corpus.read_manifest()["cases"]}
    cases = [
        {
            "id": "FTC07-" + suffix,
            "site": "Synthetic " + str(i),
            "criterion": "Compare drawing to process limit",
            "severity": "critical" if i == 0 else "minor",
            "drawing_sha256": drawings["FTC07-" + suffix],
            "prediction": "eligible" if i == 0 else "blocked",
        }
        for i, suffix in enumerate(("AP203", "AP242"))
    ]
    return _fixture(cases)


def demo(geometry=None):
    raw, keys = fixture()
    frozen = prepare(raw, geometry)
    packet = frozen["packet"]
    samples = []
    for first in ("eligible", "blocked"):
        signed = [
            sign(packet, keys[role], i, role, choice)
            for role in REVIEWERS
            for i, choice in enumerate((first, "blocked"))
        ]
        samples.append(score(frozen, digest(frozen), signed))
    return samples


def limits_members():
    return {c["id"]: c for c in reference_corpus.read_manifest()["cases"] if c["family"] == "limits"}


def limits_cases(geometry, false_fit=None):
    members = limits_members()
    observed = check_geometry(geometry, {"limits"}, members)
    cases = []
    for name, source in members.items():
        longest = max(observed[name]["production"]["xyz_mm"])
        cases.append({
            "id": name,
            "site": LIMITS_SITE,
            "criterion": LIMITS_CRITERION,
            "severity": "critical",
            "drawing_sha256": drawing_fields(source)["drawing_sha256"],
            "prediction": "eligible" if name == false_fit or longest <= LIMIT_MM else "blocked",
        })
    return cases


class LimitsReportError(ValueError):
    """A different corpus cannot be used in this exercise."""


def prepare_limits(geometry, roster):
    if (
        geometry is None
        or geometry.get("archive_sha256")
        or {case["id"] for case in geometry["cases"]} != set(limits_members())
    ):
        raise LimitsReportError("Use a report generated with reference_corpus.py --family limits")
    return prepare({
        "method": LIMITS_METHOD,
        "as_of": date.today().isoformat(),
        "roster": roster,
        "cases": limits_cases(geometry),
    }, geometry)


def limits_demo(geometry):
    samples = []
    for false_fit in (None, "large"):
        raw, keys = _fixture(limits_cases(geometry, false_fit))
        frozen = prepare(raw, geometry)
        packet = frozen["packet"]
        signed = []
        for index, item in enumerate(packet["cases"]):
            points = item["drawing"]["vertices"]
            fits = all(max(axis) - min(axis) <= LIMIT_MM for axis in zip(*points, strict=True))
            choice = "eligible" if fits else "blocked"
            signed.extend(sign(packet, keys[role], index, role, choice) for role in REVIEWERS)
        samples.append(score(frozen, digest(frozen), signed))
    return samples


def write_private(path, data):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)


def enroll(directory, alias, expiry):
    key = Ed25519PrivateKey.generate()
    public = Reviewer(
        identity=alias,
        key=key.public_key().public_bytes_raw().hex(),
        authority="Synthetic exercise only",
        valid_through=date.fromisoformat(expiry).isoformat(),
    )
    directory.mkdir(mode=0o700)
    write_private(directory / "private.key", key.private_bytes_raw())
    (directory / "public.json").write_bytes(canonical(public.model_dump()))


def read_ballots(paths):
    rows = []
    for path in paths:
        batch = json.loads(path.read_bytes())
        if not isinstance(batch, list):
            raise TypeError("Expected a list of signed ballots")
        rows.extend(batch)
    return rows


def read_return(path, packet, role, conflicts):
    """Check a single participant's complete response before the next handoff."""
    rows = read_ballots([path])
    verified = _verified(packet, packet["review_keys"], rows)
    tokens = set(conflicts) if role == "adjudicator" else {case["token"] for case in packet["cases"]}
    if set(verified) != tokens or any(set(group) != {role} for group in verified.values()):
        raise ValueError("Each assigned drawing needs one signature from the expected reviewer")
    if role == "adjudicator":
        for token, group in verified.items():
            if group[role]["label"]["conflict_sha256"] != dispute(conflicts[token]):
                raise ValueError("The resolution belongs to another pair of signed ballots")
    return rows


def read_limits_packet(path):
    packet = json.loads(path.read_bytes())
    if set(packet) != {"version", "cases", "review_keys", "as_of"} or packet["version"] != 2:
        raise ValueError("Expected a synthetic desk packet")
    keys = TypeAdapter(dict[Role, Digest]).validate_python(packet["review_keys"])
    if set(keys) != set(ROLES) or len(set(keys.values())) != len(ROLES):
        raise ValueError("Missing or duplicate public keys")
    if date.fromisoformat(packet["as_of"]).isoformat() != packet["as_of"]:
        raise ValueError("Invalid packet date")
    tokens = TypeAdapter(list[Digest]).validate_python([c["token"] for c in packet["cases"]])
    if len(set(tokens)) != len(tokens):
        raise ValueError("Duplicate drawing token")
    for item, source in zip(packet["cases"], limits_members().values(), strict=True):
        if item != {
            "token": item["token"],
            "site": LIMITS_SITE,
            "criterion": LIMITS_CRITERION,
            "units": source["units"],
            "source_sha256": source["sha256"],
            **drawing_fields(source),
        }:
            raise ValueError("Unexpected synthetic drawing or criterion")
    return packet


def disputes(packet, ballots, *, adjudicating=False):
    votes = _verified(packet, packet["review_keys"], ballots)
    if not adjudicating and len(votes) != len(packet["cases"]):
        raise ValueError("Missing initial reviews for a drawing")
    pairs = {}
    for token, cast in votes.items():
        if set(cast) != set(REVIEWERS):
            raise ValueError("Two initial reviews are required per drawing")
        if cast["a"]["label"]["decision"] != cast["b"]["label"]["decision"]:
            pairs[token] = [cast["a"], cast["b"]]
        elif adjudicating:
            raise ValueError("Send only disputed drawings for adjudication")
    return pairs


def response(prompt, *, choices=False, optional=False):
    while True:
        value = input(prompt + " ").strip()
        if choices and value not in get_args(Decision):
            print("Use one of the listed decisions.")
        elif len(value) > MAX_TEXT or (not value and not optional):
            print(f"Enter 1 to {MAX_TEXT} characters.")
        else:
            return value


def vote(packet, directory, conflicts, *, expected_role=None):
    key = Ed25519PrivateKey.from_private_bytes((directory / "private.key").read_bytes())
    public = key.public_key().public_bytes_raw().hex()
    role = next((r for r, value in packet["review_keys"].items() if value == public), None)
    if not role or (expected_role and role != expected_role) or (role == "adjudicator") != (conflicts is not None):
        raise ValueError("The signing key or dispute file does not match the role")
    pairs = disputes(packet, read_ballots([conflicts]), adjudicating=True) if conflicts is not None else {}
    signed = []
    for index, item in enumerate(packet["cases"]):
        pair = pairs.get(item["token"])
        if role == "adjudicator" and not pair:
            continue
        print(f"\nDrawing {index + 1}. {item['criterion']}")
        print("X, Y, Z in", item["units"])
        for point in item["drawing"]["vertices"]:
            print(*point, sep=", ")
        for prior in pair or []:
            label = prior["label"]
            print(f"Reviewer {label['role'].upper()} chose {label['decision']}.")
            for field in ("reasoning", "uncertainty", "exception"):
                if label.get(field):
                    print("  " + field.capitalize(), "·", json.dumps(label[field], ensure_ascii=False))
        signed.append(sign(
            packet, key, index, role, response("Choose eligible, blocked or abstained.", choices=True),
            reasoning=response("Explain the decision."),
            uncertainty=response("Record any uncertainty or press Enter.", optional=True) or None,
            exception=response("Record any exception or press Enter.", optional=True) or None,
            conflict=pair,
        ))
    if not signed:
        raise ValueError("No disputed drawings to review")
    return signed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(required=True, dest="action")
    demonstration = sub.add_parser("demo")
    demonstration.add_argument("--family", choices=("FTC07", "limits"), default="FTC07")
    prep = sub.add_parser("prepare")
    prep.add_argument("input", type=Path)
    prep.add_argument("directory", type=Path)
    signup = sub.add_parser("enroll", help="Make a disposable key pair for the synthetic desk exercise")
    signup.add_argument("directory", type=Path)
    signup.add_argument("alias")
    signup.add_argument("valid_through")
    practice = sub.add_parser("prepare-limits", help="Freeze measured desk predictions with separate reviewers")
    practice.add_argument("geometry_report", type=Path)
    practice.add_argument("directory", type=Path)
    for role in ROLES:
        practice.add_argument("--" + role, type=Path, required=True)
    ballot = sub.add_parser("vote", help="Review and sign a synthetic desk packet offline")
    ballot.add_argument("packet", type=Path)
    ballot.add_argument("directory", type=Path)
    ballot.add_argument("output", type=Path)
    ballot.add_argument("--disputes", type=Path)
    split = sub.add_parser("disputes", help="Export only signed disagreements for the adjudicator")
    split.add_argument("packet", type=Path)
    split.add_argument("ballots", type=Path, nargs=2)
    for command in (prep, demonstration):
        command.add_argument("--geometry-report", type=Path, help="Bind a local reference corpus run to the review")
    check = sub.add_parser("score")
    check.add_argument("frozen", type=Path)
    check.add_argument("ballots", type=Path, nargs="+")
    check.add_argument("--expected-sha256", required=True)
    args = parser.parse_args()
    geometry = None
    if args.action in ("prepare", "prepare-limits", "demo") and args.geometry_report:
        geometry = json.loads(args.geometry_report.read_bytes())
        if not isinstance(geometry, dict):
            raise ValueError("Missing geometry report")
    if args.action == "enroll":
        enroll(args.directory, args.alias, args.valid_through)
    elif args.action == "vote":
        signed = vote(read_limits_packet(args.packet), args.directory, args.disputes)
        write_private(args.output, canonical(signed))
    elif args.action == "disputes":
        pairs = disputes(read_limits_packet(args.packet), read_ballots(args.ballots))
        print(json.dumps([entry for pair in pairs.values() for entry in pair]))
    elif args.action in ("prepare", "prepare-limits"):
        if args.action == "prepare-limits":
            roster = {role: json.loads(getattr(args, role).read_bytes()) for role in ROLES}
            try:
                frozen = prepare_limits(geometry, roster)
            except LimitsReportError as exc:
                parser.error(str(exc))
        else:
            frozen = prepare(json.loads(args.input.read_bytes()), geometry)
        args.directory.mkdir(mode=0o700)
        for name, content in (("frozen", frozen), ("packet", frozen["packet"])):
            (args.directory / (name + ".json")).write_bytes(canonical(content))
        print(digest(frozen))
    elif args.action == "score":
        result = score(
            json.loads(args.frozen.read_bytes()), args.expected_sha256, read_ballots(args.ballots)
        )
        print(json.dumps(result, indent=2))
        return int(result["outcome"] == "hold")
    elif args.family == "limits":
        if geometry is None:
            parser.error("The limits demo requires --geometry-report")
        print(json.dumps(limits_demo(geometry), indent=2))
    else:
        print(json.dumps(demo(geometry), indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (EOFError, OSError, KeyError, ValueError, TypeError) as exc:
        raise SystemExit("Blind review refused: " + type(exc).__name__) from None
