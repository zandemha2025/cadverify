"""Run the planning engine on the standalone synthetic exercise."""

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from src.planning.portfolio import portfolio
from src.planning.spares import spares
from src.planning.tooling import tooling


def run(case):
    if case["purpose"] != "synthetic workflow rehearsal":
        raise ValueError("Use only the synthetic exercise")
    tools = case["tooling"]
    if "tool" in tools and "revision" not in tools["tool"]:
        tools = {**tools, "tool": {**tools["tool"], "revision": tools["transfer"]["insert"]}}
    return {
        "purpose": case["purpose"],
        "spares": spares(case["spares"]),
        "tooling": tooling(tools),
        "portfolio": portfolio(case.get("portfolio", {})),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", type=Path, default=Path(__file__).with_name("scenarios.json"))
    args = parser.parse_args()
    print(json.dumps(run(json.loads(args.input.read_text())), indent=2, sort_keys=True))
