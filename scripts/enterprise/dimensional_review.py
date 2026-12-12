"""Run one person's next step in the offline two-drawing exercise."""

import argparse
import json
import os
import subprocess
import sys
from datetime import date
from pathlib import Path

import blind_review as review
import reference_corpus


class Stop(Exception):
    """A next step that can be shown without echoing any file contents."""


def private_folder(path):
    if path.is_symlink() or not path.is_dir() or path.stat().st_mode & 0o077 or path.stat().st_uid != os.getuid():
        raise Stop("Use a private folder that only you can open.")


def keep(path, value):
    data = review.canonical(value)
    if path.is_symlink() or (path.exists() and path.read_bytes() != data):
        raise Stop(f"{path.name} changed. Keep the original files and check the handoff.")
    if not path.exists():
        review.write_private(path, data)


def waiting(folder, names, instruction=None):
    if any((folder / name).is_symlink() for name in names):
        raise Stop("Copy the named files into receive. Links cannot be used.")
    missing = [name for name in names if not (folder / name).is_file()]
    if missing:
        if instruction:
            print(instruction)
        print("Copy", ", ".join(missing), "into receive and run the same command again.")
    return bool(missing)


def measure():
    backend = str(reference_corpus.ROOT / "backend")
    paths = os.pathsep.join(filter(None, (backend, os.getenv("PYTHONPATH"))))
    result = subprocess.run(
        [sys.executable, reference_corpus.__file__, "--family", "limits"],
        stdout=subprocess.PIPE, check=False,
        env={**os.environ, "PYTHONPATH": paths, "PARSE_POOL_WORKERS": "1"},
    )
    if result.returncode:
        raise Stop("The local importer failed. Check the backend environment before repeating this step.")
    return json.loads(result.stdout)


def checked_return(path, packet, role, conflicts):
    try:
        return review.read_return(path, packet, role, conflicts)
    except (OSError, ValueError, TypeError, KeyError):
        raise Stop(f"Check {path.name}. Use the complete signed response from {role} for this packet.") from None


def reviewer(work, role):
    mine = work / "mine"
    inbox = work / "receive"
    if not mine.exists():
        alias = review.response("Choose a made-up alias for this exercise.")
        try:
            expiry = date.fromisoformat(review.response("Last valid day in YYYY-MM-DD format."))
        except ValueError:
            raise Stop("Choose a valid day in YYYY-MM-DD format.") from None
        if expiry < date.today():
            raise Stop("Choose a date that has not passed.")
        review.enroll(mine, alias, expiry.isoformat())
    private_folder(mine)
    key = mine / "private.key"
    if key.is_symlink() or key.stat().st_mode & 0o077:
        raise Stop("Keep private.key readable only by its owner.")
    public = review.Reviewer.model_validate_json((mine / "public.json").read_bytes())
    keep(work / "send" / f"{role}.json", public.model_dump())
    resolving = role == "adjudicator"
    needed = ["packet.json", "disputes.json"] if resolving else ["packet.json"]
    if not (inbox / "packet.json").exists():
        print(f"Give only send/{role}.json to the coordinator. Keep mine/private.key private.")
    if waiting(inbox, needed):
        return
    packet = review.read_limits_packet(inbox / "packet.json")
    if packet["review_keys"][role] != public.key:
        raise Stop("The packet names a different key for your role. Check with the coordinator.")
    conflicts = inbox / "disputes.json" if resolving else None
    output = work / "send" / ("resolution.json" if resolving else f"{role}-signed.json")
    if output.is_symlink():
        raise Stop("Keep signed responses in your private folder.")
    if output.exists():
        pairs = review.disputes(packet, review.read_ballots([conflicts]), adjudicating=True) if conflicts else {}
        checked_return(output, packet, role, pairs)
    else:
        keep(output, review.vote(packet, mine, conflicts, expected_role=role))
    print(f"Return only send/{output.name} to the coordinator.")


def coordinate(work):
    inbox, outbox = work / "receive", work / "send"
    record = work / "frozen.json"
    packet_file = outbox / "packet.json"
    initial = [f"{role}-signed.json" for role in review.REVIEWERS]
    if waiting(inbox, [role + ".json" for role in review.ROLES]):
        return 0
    roster = {role: json.loads((inbox / f"{role}.json").read_bytes()) for role in review.ROLES}
    if not record.exists():
        if packet_file.exists() or any((inbox / name).exists() for name in (*initial, "resolution.json")):
            raise Stop("Start a new exercise in a fresh folder. Prior work is already present.")
        frozen = review.prepare_limits(measure(), roster)
        keep(record, frozen)
        keep(packet_file, frozen["packet"])
        print("Record this SHA-256 separately before sharing the drawings. It appears only once.")
        print(review.digest(frozen))
    stored = record.read_bytes()
    frozen = json.loads(stored)
    if review.canonical(frozen) != stored:
        raise Stop("The frozen file changed. Keep the original bytes for verification.")
    packet = review.read_limits_packet(packet_file)
    if frozen["packet"] != packet or frozen["run"]["roster"] != roster:
        raise Stop("The packet or roster differs from the frozen record.")
    if waiting(inbox, initial, "Give only send/packet.json to each initial reviewer separately."):
        return 0
    ballots = []
    for role, name in zip(review.REVIEWERS, initial, strict=True):
        ballots.extend(checked_return(inbox / name, packet, role, {}))
    pairs = review.disputes(packet, ballots)
    if pairs:
        keep(outbox / "disputes.json", [row for pair in pairs.values() for row in pair])
        handoff = "Give only send/packet.json and send/disputes.json to the adjudicator."
        if waiting(inbox, ["resolution.json"], handoff):
            return 0
        ballots.extend(checked_return(inbox / "resolution.json", packet, "adjudicator", pairs))
    elif (inbox / "resolution.json").exists() or (outbox / "disputes.json").exists():
        raise Stop("These reviewers agree. Check for files from a different exercise.")
    anchor = review.response("Enter the SHA-256 you recorded before distributing the packet.")
    if review.digest(frozen) != anchor:
        raise Stop("The SHA-256 differs from the frozen record. Check the original record.")
    result = review.score(frozen, anchor, ballots)
    keep(work / "result.json", result)
    counts = result["total"]
    print(result["outcome"], f'{counts["correct"]} of {counts["denominator"]} match.')
    print("Disagreements", counts["disagreements"], "· Resolved", counts["adjudicated"])
    print("Uncertain drawings", counts["uncertain"], "· Exceptions", counts["exceptions"],
          "· Reviewer abstentions", counts["reviewer_abstained"])
    print("See result.json for each drawing and its evidence hashes.")
    print("This exercise cannot verify independent human review or qualify a design.")
    return int(result["outcome"] == "hold")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=("coordinator", *review.ROLES))
    parser.add_argument("folder", type=Path, help="Use the same private folder each time")
    args = parser.parse_args()
    work = args.folder
    if not work.exists():
        work.mkdir(mode=0o700)
        review.write_private(work / "role", args.role.encode())
        for name in ("receive", "send"):
            (work / name).mkdir(mode=0o700)
    private_folder(work)
    if not (work / "role").is_file() or (work / "role").read_text() != args.role:
        raise Stop("This folder is already in use. Start each person in a new folder.")
    private_folder(work / "receive")
    private_folder(work / "send")
    if args.role == "coordinator":
        return coordinate(work)
    reviewer(work, args.role)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Stop as exc:
        print(exc, file=sys.stderr)
    except (EOFError, KeyboardInterrupt):
        print("Input interrupted. Repeat the same command to finish this step.", file=sys.stderr)
    except (OSError, ValueError, TypeError, KeyError):
        print("Review stopped. Check the files, dates and signatures for this exercise.", file=sys.stderr)
    raise SystemExit(2)
