"""Run the planning engine on the standalone synthetic exercise."""

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from src.planning.portfolio import portfolio
from src.planning.spares import spares as compute_spares
from src.planning.tooling import tooling as compute_tooling


def _count(value, minimum=0):
    if type(value) is not int or value < minimum:
        raise ValueError("Counts must be whole numbers in range.")


def spares(case):
    for key in ("on_hand", "reserved"):
        _count(case["stock"][key])
    for day, amount in case["stock"]["events"]:
        _count(day)
        if type(amount) is not int:
            raise ValueError("Stock events need signed unit counts.")
    for row in [case["free_minutes"], *case["jobs"]]:
        for minutes in row.values():
            if minutes is not None:
                _count(minutes)
    return compute_spares(case)


def tooling(case):
    for qty in case["accepted_pairs"].values():
        _count(qty, 1)
    for key in ("shift_min", "committed_min", "setup_min_per_size"):
        _count(case[key])
    _count(case["minutes_per_start"], 1)
    prices = {key: case.get(key) for key in ("target_cents_per_pair", "cost_cents_per_start", "setup_cents_per_size")}
    for value in prices.values():
        if value is not None:
            _count(value)
    options = [{"fee_cents": None, **option} for option in case["options"]]
    for option in options:
        _count(option["stop_min"])
        _count(option["available_cycles"])
        if option["fee_cents"] is not None:
            _count(option["fee_cents"])
    return compute_tooling({**case, **prices, "options": options})


def run(case):
    if case["purpose"] != "synthetic workflow rehearsal":
        raise ValueError("Use only the synthetic exercise")
    tools = case["tooling"]
    if "tool" in tools and "revision" not in tools["tool"]:
        tools = {**tools, "tool": {**tools["tool"], "revision": tools["transfer"]["insert"]}}
    result = {
        "purpose": case["purpose"],
        "spares": spares(case["spares"]),
        "tooling": tooling(tools),
    }
    if "portfolio" in case:
        result["portfolio"] = portfolio(case["portfolio"], require_booking=False)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", type=Path, default=Path(__file__).with_name("scenarios.json"))
    args = parser.parse_args()
    print(json.dumps(run(json.loads(args.input.read_text())), indent=2, sort_keys=True))
