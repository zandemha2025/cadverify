"""Local arithmetic rehearsals on deliberately synthetic inputs. No imports into ScaleCAD."""
import argparse
import json
from pathlib import Path


def count(value, minimum=0):
    if type(value) is not int or value < minimum:
        raise ValueError(f"Expected an integer of at least {minimum}")
    return value


def spares(case):
    uses, seen = [], set()
    for use in case["usages"]:
        key = tuple(use[k] for k in ("org", "part", "revision", "site", "duty"))
        if not all(isinstance(k, str) and k.strip() for k in key) or key in seen:
            raise ValueError("Missing or repeated usage identity")
        seen.add(key)
        uses.append({"key": key, "geometry": use["geometry"],
                     "status": "review" if use["criticality"] == "noncritical" else "hold"})

    stock = case["stock"]
    balance = count(stock["on_hand"]) - count(stock["reserved"])
    first = {"day": 0, "units": -balance} if balance < 0 else None
    for day, change in sorted(stock["events"]):
        count(day)
        if type(change) is not int:
            raise ValueError("Stock events need signed unit counts")
        balance += change
        if first is None and balance < 0:
            first = {"day": day, "units": -balance}

    holds = {}
    for plant in case["plants"]:
        if plant["valid_through"] is None or plant["valid_through"] < case["review_day"]:
            holds[plant["name"]] = "expiry missing" if plant["valid_through"] is None else "expired"
        elif not case["commodity"] or plant["approved_for"] != case["commodity"]:
            holds[plant["name"]] = "wrong commodity"
    free = case["free_minutes"]
    resources = set(free).union(*case["jobs"])
    overload = {}
    for resource in sorted(resources):
        needs = [job.get(resource) for job in case["jobs"]]
        overload[resource] = None if free.get(resource) is None or None in needs else max(
            0, sum(count(need) for need in needs) - count(free[resource]))
    return {"uses": uses, "first_shortage": first, "end_balance": balance, "plant_holds": holds,
            "overload_min": overload, "realized_savings": None, "plan": "hold",
            "reason": "No independent qualification, cost evidence or release in this rehearsal"}


def tooling(case):
    rate = case["paired_yield_percent"]
    if rate is None:
        return {"plan": "hold", "missing": "paired yield"}
    if count(rate, 1) > 100:
        raise ValueError("Yield above 100%")
    orders = [count(q, 1) for q in case["accepted_pairs"].values()]
    if not orders:
        return {"plan": "hold", "missing": "orders"}
    cycles = sum((100 * qty + rate - 1) // rate for qty in orders)
    free = count(case["shift_min"]) - count(case["committed_min"])
    target = sum(orders) * count(case["target_cents_per_pair"])
    runtime = cycles * count(case["minutes_per_start"], 1) + len(orders) * count(case["setup_min_per_size"])
    base = cycles * count(case["cost_cents_per_start"]) + len(orders) * count(case["setup_cents_per_size"])
    options = []
    for opt in case["options"]:
        mins = runtime + count(opt["stop_min"])
        cost = base + count(opt["fee_cents"])
        life = count(opt["available_cycles"])
        options.append({"action": opt["action"], "required_min": mins,
                        "short_min": max(0, mins - free), "total_cents": cost,
                        "over_target_cents": max(0, cost - target), "cycles_short": max(0, cycles - life),
                        "plan": "hold" if mins > free or cost > target or cycles > life else "review"})
    return {"cycles": cycles, "free_min": free, "options": options}


def run(case):
    if case["purpose"] != "synthetic workflow rehearsal":
        raise ValueError("Use only the synthetic exercise")
    return {"purpose": case["purpose"], "spares": spares(case["spares"]), "tooling": tooling(case["tooling"])}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", type=Path, default=Path(__file__).with_name("scenarios.json"))
    args = parser.parse_args()
    print(json.dumps(run(json.loads(args.input.read_text())), indent=2, sort_keys=True))
