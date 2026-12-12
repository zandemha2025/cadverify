"""Replay deterministic synthetic inputs through the validated planning engines without external I/O."""

import argparse
import json
import resource
import statistics
import sys
import time
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from src.planning.common import digest
from src.planning.contracts import Facility, ToolPlan
from src.planning.evaluate import evaluate
from src.planning.examples import portfolio, posted_orders, trial
from src.planning.samples import inputs_for
from src.planning.tooling import _facility


def large_import():
    case = trial(1000)
    tools = case["tooling"]
    tools["evidence"] = [{**tools["evidence"][i % 2], "reference": f"report-{i}"} for i in range(1000)]
    tools["order"] = "delivery"
    tools["invoices"] = [
        {
            "id": f"line-{i}",
            "revision": "C",
            "cents": 100,
            "currency": "USD",
            "site": "Y",
            "order": "delivery",
            "accepted": 1,
        }
        for i in range(1000)
    ]
    return case


def run(case):
    fields = ToolPlan.model_validate(case)
    return evaluate("tooling", fields.model_dump(exclude_unset=True))


def verify_portfolio(report, case):
    plan = case["portfolio"]
    data = report["portfolio"]
    jobs = {j["id"]: j for j in plan["jobs"]}
    assert not data["conflicts"] and not data["unbooked"]
    assert {r["id"] for r in data["assignments"]} == set(jobs)
    assert len(data["assignments"]) == len(jobs)
    busy = defaultdict(list)
    for row in plan["commitments"]:
        busy[row["resource"]].append((row["start"], row["end"]))
    for assignment in data["assignments"]:
        job = jobs[assignment["id"]]
        assert set(assignment["resources"]) == set(job["resources"])
        assert assignment["start"] >= job["ready"] and assignment["available"] <= job["due"]
        assert sum(b["units"] for b in assignment["batches"]) == job["units"]
        for batch in assignment["batches"]:
            start, end = batch["start"], batch["end"]
            assert end - start == job["minutes"] + job["setup_min"]
            for asset in assignment["resources"]:
                assert any(a <= start < end <= b for a, b in plan["calendars"][asset])
                assert all(end <= a or start >= b for a, b in busy[asset])
                busy[asset].append((start, end))
    selected = [order for row in data["allocations"] for order in row["orders"]]
    assert sorted(selected) == sorted(jobs) and data["annual_net_cents"] == 20000
    if plan["ledger"].get("lines"):
        assert data["matched_postings"] and len(data["order_ledger"]) == 100
        actual = sum(job["units"] for job in jobs.values()) * 1400 - 5000 + 3383
        assert data["accepted"] == sum(job["units"] for job in jobs.values()) - 10
        assert data["actual_cents"] == actual
        assert data["simulated_benefit_cents"] == data["accepted"] * 2000 - actual
        assert sum(data["allocated_cents"].values()) == 3383
        assert {r["order"]: r["units"] for r in data["order_ledger"]} == {
            key: job["units"] for key, job in jobs.items()
        }
        assert all(r["variance_cents"] == 0 for r in data["order_ledger"])
    else:
        assert (
            data["accepted"] == 8
            and data["actual_cents"] == 15000
            and data["simulated_benefit_cents"] == 1000
        )
        assert sum(data["allocated_cents"].values()) == 2000
    assert data["residual_cents"] == 0
    assert any(row["code"] == "exception" for row in report["blockers"])


def check_import(report):
    data, sites = report
    assert data["sector"]["use_count"] == 1000
    assert data["sector"]["matched_count"] == 1000 and data["sector"]["invoice_cents"] == 100000
    assert len(sites) == 1000 and sites.count("review") == sites.count("unknown") == 500


def import_records(case):
    site = case["tooling"]["facility"]
    statuses = [
        _facility(
            Facility.model_validate(
                {**site, "site": str(i), "qualified_site": str(i) if i % 2 else None}
            ).model_dump(exclude_unset=True)
        )
        for i in range(1000)
    ]
    return run(case), statuses


def check_process(reports):
    assert len(reports) == 100 and all(r["process_review"] and r["plan"] == "hold" for r in reports)
    assert all(o["total_cents"] is None for r in reports for o in r["options"])


def check_family(report):
    assert len(report["sector"]["affected_uses"]) == 100


def measure(source, process, check, max_ms, reps):
    before = digest(source)
    reference = process(source)
    check(reference)
    timings = []
    for _ in range(reps):
        start = time.perf_counter_ns()
        result = process(source)
        timings.append(round((time.perf_counter_ns() - start) / 1_000_000, 3))
        check(result)
        assert result == reference and digest(source) == before
    median = statistics.median(timings)
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return {
        "input_sha256": before,
        "result_sha256": digest(reference),
        "timings_ms": timings,
        "median_ms": median,
        "max_median_ms": max_ms,
        "within_limit": median <= max_ms,
        "process_high_water_bytes": rss if sys.platform == "darwin" else rss * 1024,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--runs", type=int, choices=range(5, 51), default=9)
    args = parser.parse_args()
    plan = portfolio()
    postings = posted_orders()
    assert plan["portfolio"]["jobs"] == postings["portfolio"]["jobs"]
    process = inputs_for("tooling")
    process["tooling"]["process"] = "unsupported_foam"
    checks = {
        "N01_N02_N05_N08": measure(large_import(), import_records, check_import, 5000, args.runs),
        "N03_N04_N06_P01_P07": measure(plan, run, lambda r: verify_portfolio(r, plan), 2000, args.runs),
        "P06_postings": measure(postings, run, lambda r: verify_portfolio(r, postings), 2000, args.runs),
        "N07_engine_only": measure(trial(100), run, check_family, 2000, args.runs),
        "N09": measure(process, lambda x: [run(x)["sector"] for _ in range(100)], check_process, 1000, args.runs),
    }
    if args.baseline:
        baseline = json.loads(args.baseline.read_text())
        for key, row in checks.items():
            previous = baseline[key]
            if previous["input_sha256"] != row["input_sha256"]:
                raise ValueError("Input mismatch for " + key)
            row["relative_median"] = round(row["median_ms"] / previous["median_ms"], 3)
            row["investigate"] = row["relative_median"] > 1.2
    print(json.dumps(checks, indent=2))
    if not all(row["within_limit"] for row in checks.values()):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
