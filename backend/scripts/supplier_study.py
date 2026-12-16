#!/usr/bin/env python3
"""Local study custodian tool. Raw evidence never leaves the chosen machine."""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
from pathlib import Path

from src.costing import supplier_holdout as gate
from src.costing import supplier_study as study


def output(path, body):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stream:
        stream.write(gate.canonical(body))


def run():
    command = argparse.ArgumentParser()
    sub = command.add_subparsers(dest="action", required=True)
    sub.add_parser("schema")
    for action in ("freeze", "score", "verify"):
        step = sub.add_parser(action)
        step.add_argument("manifest", type=Path)
        if action != "freeze":
            step.add_argument("bids", type=Path)
            step.add_argument("directory", type=Path)
            step.add_argument("--frozen-sha256", required=True)
            step.add_argument("--release", required=True)
        if action == "verify":
            step.add_argument("--public-key", type=Path, required=True)
            step.add_argument("--signature", type=Path, required=True)
    args = command.parse_args()
    if args.action == "schema":
        print(gate.canonical({"manifest": study.Frozen.model_json_schema(),
                              "register": study.Register.model_json_schema()}).decode())
        return 0
    manifest = args.manifest.read_bytes()
    if args.action == "freeze":
        frozen = study.freeze(manifest)
        print(gate.canonical({"frozen_sha256": hashlib.sha256(manifest).hexdigest(),
                              "scope_sha256": [study.scope_digest(p.scope) for p in frozen.predictions]}).decode())
        return 0
    report, payload = study.score(manifest, args.bids.read_bytes(), args.frozen_sha256, args.release)
    if args.action == "score":
        args.directory.mkdir(mode=0o700)
        output(args.directory / "report.json", report)
    gate.validate_evidence(payload, expected_release_sha=args.release)
    if args.action == "score":
        output(args.directory / "unsigned.json", payload)
        print("Unsigned result. Independent review required.")
    else:
        if ((args.directory / "report.json").read_bytes() != gate.canonical(report)
                or (args.directory / "unsigned.json").read_bytes() != gate.canonical(payload)):
            raise ValueError("The stored scoring outputs differ.")
        gate.verify_signature(gate.canonical(payload), args.public_key.read_bytes(), args.signature.read_bytes())
        print("Verified supplier study. Summary SHA-256", hashlib.sha256(gate.canonical(payload)).hexdigest())
    return 0


if __name__ == "__main__":
    try:
        sys.exit(run())
    except (ValueError, OSError, ArithmeticError, RecursionError) as exc:
        print("Study blocked. Inspect file formats, access, dates and review coverage locally.",
              type(exc).__name__, file=sys.stderr)
        sys.exit(1)
