"""Export two synthetic, read-only decisions from the ScaleCAD planning engine."""

import argparse
import json
import re
import sys
from copy import deepcopy
from pathlib import Path

HERE = Path(__file__).resolve().parent
if __name__ == "__main__":
    sys.path.insert(0, str(HERE))

import lab
from src.planning.tooling import needs_tooling_review


def _require(ok):
    if not ok:
        raise ValueError("The planning result no longer matches this exercise.")


def cases():
    """Only the balances and durations used by the exercise leave this process."""
    source = json.loads((HERE / "scenarios.json").read_text())
    _require(source["purpose"] == "synthetic workflow rehearsal")
    stock, tools = {}, {}
    for day in (12, 9):
        case = deepcopy(source["spares"])
        inventory = case["stock"]
        _require(inventory == {"on_hand": 6, "reserved": 2, "events": [[10, -5], [12, 1]]})
        inventory["events"][1][0] = day
        _require(case["supplier_price_cents"] is None and case["purchase_cost_cents"] is None)
        result = lab.spares(case)
        _require(result["plan"] == "hold" and not result["stock_change_authorized"]
                 and not result["source_writes"] and result["realized_savings"] is None
                 and result["plant_holds"] == {"X": "expired", "Y": "wrong commodity"}
                 and result["overload_min"]["mill"] == 120)
        _require(result["first_shortage"] == ({"day": 10, "units": 1} if day == 12 else None))
        timeline = result["timeline"]
        stock[day] = [next(r["balance"] for r in reversed(timeline) if r["day"] <= d) for d in (0, 9, 10, 12)]
        _require(stock[day][-1] == result["end_balance"] == 0)

    for minutes in (390, 450, 580):
        case = deepcopy(source["tooling"])
        case.update(shift_min=minutes + case["committed_min"], target_cents_per_pair=None,
                    cost_cents_per_start=None, setup_cents_per_size=None)
        for option in case["options"]:
            option["fee_cents"] = None
        _require(case["paired_yield_percent"] == 90 and case["minutes_per_start"] == 2
                 and case["setup_min_per_size"] == 15 and case["accepted_pairs"] == {"S": 60, "M": 120})
        result = lab.tooling(case)
        _require(result["plan"] == "hold" and result["free_min"] == minutes
                 and result["pairs"] == 180 and result["starts"] == {"S": 67, "M": 134}
                 and result["cycles"] == 201 and not needs_tooling_review(case, result))
        options = result["options"]
        _require(len(options) == 2 and {r["action"] for r in options} == {"refurbish", "replace"})
        for row in options:
            _require(row["plan"] == "hold" and row["total_cents"] is None and row["variance_cents"] is None)
        tools[minutes] = {r["action"]: r["required_min"] for r in options}
    return {"stock": stock, "tools": tools}


def document(revision, run, attempt):
    if not (re.fullmatch("[0-9a-f]{40}", revision)
            and all(re.fullmatch("[1-9][0-9]{0,19}", v) for v in (run, attempt))):
        raise ValueError("An exact revision, run and attempt are required.")
    page = (HERE / "trial.html").read_text(encoding="utf8")
    data = json.dumps(cases(), sort_keys=True, allow_nan=False, separators=(",", ":"))
    _require("<" not in data and page.count("@CASES@") == page.count("@SOURCE@") == 1)
    label = f"Run {run} · Attempt {attempt} · {revision}"
    return page.replace("@CASES@", data).replace("@SOURCE@", label).encode("utf8")


def write(file, revision, run, attempt):
    data = document(revision, run, attempt)
    with file.open("xb") as output:
        output.write(data)


def verify(file, revision, run, attempt):
    if file.read_bytes() != document(revision, run, attempt):
        raise ValueError("The exercise differs from a fresh run of the planning engine.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--run", required=True)
    parser.add_argument("--attempt", required=True)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    (verify if args.verify else write)(args.output, args.revision, args.run, args.attempt)
