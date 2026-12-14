"""Run planning counterexamples in private source copies, without a database or service credentials."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

SOURCE = Path(__file__).resolve().parents[2] / "backend"
CONTROLS = {
    "ReservedToolLife": (
        "tooling",
        "life = min(life, available)",
        "pass",
        "tool_life::test_a_single_new_reservation_breaks_an_exact_fit_without_counting_life_twice",
        "A new reservation did not reduce available life",
        "assert 0 == 1",
    ),
    "PhysicalCalendarSite": (
        "spares",
        "if site and sites[name] == site and (not offered or name in offered)",
        "if not offered or name in offered",
        "calendar_site::test_only_quotes_for_the_physical_site_use_the_dated_schedule",
        "An unmatched facility borrowed a dated price",
        "assert 9625 is None",
    ),
    "DatedOrderSet": (
        "portfolio",
        "and flows and not gap)",
        "and flows)",
        "dated_cash::test_partial_booking_withholds_the_full_dated_estimate_but_keeps_known_annual_net",
        "The missing second order kept its dated cash flow",
        "assert 300 is None",
    ),
    "DatedCandidate": (
        "portfolio",
        "and not candidate_gap and flows",
        "and flows",
        "dated_cash::test_dated_estimate_stays_with_its_route_when_the_same_orders_change_hands",
        "Contract borrowed the extra shift's dated estimate",
        "assert 24650 is None",
    ),
    "OriginLine": (
        "finance",
        'elif references[row["reference"]] > 1:',
        "elif False:",
        "origin::test_repeated_origin_line_withholds_both_claims_without_changing_declared_spend",
        "A repeated origin line earned local credit",
        "assert 6000 == 0",
    ),
    "WeeklyDemand": (
        "family",
        "if accepted < required:",
        "if False:",
        "weekly_demand::test_later_production_cannot_erase_the_first_missed_week",
        "Later production hid a shortfall of 120 pairs in week one",
        "assert 'review' == 'hold'",
    ),
    "KnownMaterial": (
        "tooling",
        '"material_ready": calendar.get("material_ready"),',
        '"material_ready": calendar.get("material_ready", 0),',
        "tool_calendar::test_omitted_readiness_cannot_become_material_available_at_minute_zero",
        "Missing lot supplied an arrival",
        "assert 582 is None",
    ),
    "TransferRecords": (
        "tooling",
        "if not _recorded_tooling(case):",
        "if True:",
        "transfer_record::test_removing_receipt_and_authorization_cannot_turn_a_recorded_transfer_into_a_starter",
        "A transfer lost its receipt and authorization without a hold",
        "assert 'review' == 'hold'",
    ),
    "BidCoverage": (
        "tooling",
        "if _recorded_tooling(case) or \"uses\" in bid or \"route\" in bid:",
        "if False:",
        "tool_bid::test_omission_of_a_scoped_route_withholds_the_converted_bid",
        "A route-free bid kept its full matched amount",
        "assert 27000 is None",
    ),
}


def trial(working, *targets):
    return subprocess.run(
        [
            sys.executable, "-B", "-m", "pytest", "-q", "--color=no", "--tb=short",
            "--noconftest", "-p", "no:cacheprovider", *targets,
        ],
        cwd=working,
        env={
            "PATH": os.environ["PATH"],
            "HOME": str(working),
            "TMPDIR": str(working),
            "PYTHONPATH": str(working),
            "PYTEST_DISABLE_PLUGIN_AUTOLOAD": "1",
        },
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=60,
    )


def intact_suite(working):
    result = trial(working, "tests")
    passed = re.search(r"^(\d+) passed in ", result.stdout, re.MULTILINE)
    if result.returncode or not passed or int(passed[1]) < 46:
        raise SystemExit("Intact planning tests failed or were skipped.\n" + result.stdout[-1400:])
    return int(passed[1])


def main(out):
    with TemporaryDirectory(prefix="sc-planning-controls-") as temp:
        working = Path(temp)
        files = [
            *SOURCE.glob("src/planning/*.py"),
            SOURCE / "src/__init__.py",
            SOURCE / "src/imports/__init__.py",
            SOURCE / "src/imports/contracts.py",
            SOURCE / "src/imports/worksheet.py",
            SOURCE / "src/services/__init__.py",
            SOURCE / "src/services/csv_safe.py",
        ]
        tests = {}
        for name, (_, _, _, target, _, _) in CONTROLS.items():
            suite, case = target.split("::")
            path = Path("tests") / f"test_planning_{suite}.py"
            files.append(SOURCE / path)
            tests[name] = f"{path}::{case}"
        for source in set(files):
            dest = working / source.relative_to(SOURCE)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, dest)
        results = {"baseline_tests_passed": intact_suite(working)}
        for name, (module, old, new, _, message, failure) in CONTROLS.items():
            path = working / "src" / "planning" / f"{module}.py"
            original = path.read_text()
            if original.count(old) != 1:
                raise SystemExit(f"{name} must have exactly one matching guard in {path.name}.")
            path.write_text(original.replace(old, new))
            try:
                broken = trial(working, tests[name])
            finally:
                path.write_text(original)
            if broken.returncode != 1 or message not in broken.stdout or failure not in broken.stdout:
                raise SystemExit(f"{name} missed the expected assertion.\n" + broken.stdout[-1400:])
            results[name] = {"test": tests[name], "detected": message, "assertion": failure}
            print(f"{name} caught by {tests[name]}", flush=True)
        results["restored_tests_passed"] = intact_suite(working)
        if results["baseline_tests_passed"] != results["restored_tests_passed"]:
            raise SystemExit("The restored case count differs from the baseline.")
    with (out / "planning-controls.json").open("x") as artifact:
        json.dump(results, artifact, indent=2)
        artifact.write("\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
