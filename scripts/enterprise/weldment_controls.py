"""Exercise one broken fabrication rule at a time in verify.sh's isolated PostgreSQL lab."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

TEST = "tests/test_weldment_bids_pg.py"
PRICE = "::test_material_only_bid_cannot_supply_a_complete_assembly_price"
RECEIPT = "::test_receipt_requires_exact_operations_even_when_two_prices_have_the_same_total"
HISTORY = "::test_historical_bid_stays_readable_and_retryable_but_cannot_rank_or_verify"
CONTROLS = {
    # Each mutation must hit exactly one guard and fail a specific assertion.
    "CheckGrade": (HISTORY, 'if not part.get("fabrication", {}).get("grade"):', "if False:",
                   "An ungraded request accepted a correction"),
    "CheckAssembly": (PRICE, 'return "Confirm the requested assembly, lot and revision."', "return None",
                      "A different assembly scope was accepted"),
    "CheckManifest": (PRICE, "if bid.manifest_sha256 != digest(manifest):", "if False:",
                      "A different manifest was accepted"),
    "CheckBreakdown": (PRICE, 'return "Provide the eight fabrication costs for one completed assembly."',
                       "return None", "A material-only price was accepted"),
    "CheckAmount": (PRICE, 'if total != Decimal(body["amount"]):', "if False:",
                    "A one-millionth price difference was accepted"),
    "CheckOperations": (RECEIPT, "if fabrication and (not receipt.weldment or", "if False and (not receipt.weldment or",
                        "Two operation splits were treated as equal"),
    "CheckFresh": (RECEIPT, "or current.id != offer.id or", "or", "A corrected price stayed eligible"),
}


def trial(working: Path, test: str):
    return subprocess.run(
        [sys.executable, "-B", "-m", "pytest", "-q", "--color=no", "--tb=short", "-x", TEST + test],
        cwd=working, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=180,
    )


def main(out: Path):
    if not re.fullmatch(r"postgresql\+asyncpg://proof@/postgres\?host=/tmp/scalecad-verify\.[A-Za-z0-9]+",
                        os.getenv("DATABASE_URL", "")):
        raise SystemExit("Use scripts/enterprise/verify.sh with its disposable socket-only database.")
    results = {}
    with TemporaryDirectory(prefix="sc-weldment-guards-") as tmp:
        working = Path(tmp)
        for name in ("src", "tests"):
            shutil.copytree(name, working / name, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        shutil.copy("pyproject.toml", working)
        (working / "data").symlink_to(Path("data").resolve(), target_is_directory=True)
        for guard, (test, old, new, message) in CONTROLS.items():
            module = "supplier_bids.py" if guard == "CheckOperations" else "supplier_inbox.py"
            path = working / "src" / "services" / module
            source = path.read_text()
            if source.count(old) != 1:
                raise SystemExit(f"{guard} no longer maps to a unique guard. Review the model and its source map.")
            path.write_text(source.replace(old, new))
            try:
                broken = trial(working, test)
            finally:
                path.write_text(source)
            expected = {"CheckFresh": "assert not True", "CheckOperations": "['ready', 'ready']"}
            if (broken.returncode != 1 or message not in broken.stdout
                    or expected.get(guard, "200 == 422") not in broken.stdout):
                raise SystemExit(f"{guard} did not fail as expected in {test[2:]} (exit {broken.returncode}).")
            results[guard] = {"test": test[2:], "detected": message}
            print(f"{guard} caught by {test[2:]}", flush=True)
        restored = trial(working, "")
        passed = re.search(r"^(\d+) passed in ", restored.stdout, re.M)
        if restored.returncode != 0 or not passed or int(passed[1]) < 5:
            raise SystemExit("The intact fabrication tests did not all pass after restoring the guards.")
        results["restored_tests_passed"] = int(passed[1])
    (out / "weldment-controls.json").write_text(json.dumps(results, indent=2) + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
