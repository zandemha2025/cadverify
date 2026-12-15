"""Earliest continuous slots on half-open, elapsed-minute calendars."""

from collections import defaultdict
from heapq import heappop, heappush

from .common import unique


def _union(intervals):
    merged = []
    for start, end in sorted(intervals):
        if end <= start:
            raise ValueError("A calendar window must have positive duration.")
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return merged


def _without(windows, start, end):
    out = []
    for left, right in windows:
        if end <= left or start >= right:
            out.append((left, right))
        else:
            if left < start:
                out.append((left, start))
            if end < right:
                out.append((end, right))
    return out


def _slot(free, resources, earliest, duration):
    """Any resource can advance the earliest start. Recheck all others after it does."""
    offsets = dict.fromkeys(resources, 0)
    limiting = None
    while True:
        before = earliest
        for resource in resources:
            windows = free.get(resource, ())
            i = offsets[resource]
            while i < len(windows) and windows[i][1] < earliest + duration:
                i += 1
            if i == len(windows):
                return None, resource
            offsets[resource] = i
            if windows[i][0] > earliest:
                earliest, limiting = windows[i][0], resource
        if earliest == before:
            return earliest, limiting


def _book(job, free, prior, earliest, skills, booking_hold):
    require = sorted(set(job["resources"]))
    if not require or len(require) != len(job["resources"]):
        return None, "missing or repeated resource", None
    for worker, skill in job.get("skills", {}).items():
        if worker not in require or skill not in skills.get(worker, ()):
            return None, f"{worker} lacks {skill}", None
    if job.get("qualified") is False:
        return None, "qualification", None
    if job.get("external") and job.get("lead_min") is None:
        return None, "external lead time unknown", None
    if "material_ready" in job and job["material_ready"] is None:
        return None, "material readiness unknown", None
    if booking_hold:
        return None, booking_hold, None
    earliest = max(earliest, job.get("material_ready", 0), job.get("qualified_at", 0)) + (job.get("lead_min") or 0)
    setup = job.get("setup_min", 0)
    station = job.get("station")
    if station:
        if station not in require:
            return None, "station missing from resources", None
        end, last = prior.get(station, (0, None))
        earliest = max(end, earliest)
        if last and last != job.get("family"):
            setup += job.get("changeover_min", 0)
    units = job.get("units", 1)
    batch = job.get("batch_size", units)
    if units <= 0 or batch <= 0:
        return None, "a positive batch size and order quantity are required", None
    if batch < units and not job.get("minutes_per_unit"):
        return None, "transfer batches need minutes per unit", None
    if (units + batch - 1) // batch > 256:
        return None, "more than 256 batches in one operation", None
    slots = []
    binding = None
    for done in range(0, units, batch):
        size = min(batch, units - done)
        runtime = size * job["minutes_per_unit"] if job.get("minutes_per_unit") else job["minutes"]
        duration = runtime + (setup if not done else 0)
        start, binding = _slot(free, require, earliest, duration)
        if start is None:
            return None, binding, None
        end = start + duration
        slots.append({"start": start, "end": end, "units": size})
        earliest = end + job.get("transfer_min", 0)
    end = slots[-1]["end"]
    if earliest > job["due"]:
        return None, binding or "deadline", earliest
    if "qualified_until" in job and earliest > job["qualified_until"]:
        return None, "qualification expires before completion", earliest
    for window in slots:
        for resource in require:
            free[resource] = _without(free[resource], window["start"], window["end"])
    if station:
        prior[station] = (end, job.get("family"))
    return (
        {
            "id": job["id"],
            "start": slots[0]["start"],
            "end": end,
            "available": earliest,
            "resources": require,
            "batches": slots,
            "setup_min": setup,
        },
        None,
        None,
    )


def _blocked(windows, busy, start, end):
    """First unavailable interval for a fixed reservation, before any jobs move."""
    if windows is None:
        return start, end, "Unknown resource"
    cursor = start
    for left, right in windows:
        if left > cursor or cursor >= end:
            break
        cursor = max(cursor, right)
    unavailable = [
        (max(start, a), min(end, b), f"Overlaps reservation {index}" if index else "Overlaps outage")
        for a, b, index in busy if start < b and end > a
    ]
    if cursor < end:
        resume = next((a for a, _ in windows if a > cursor), end)
        unavailable.append((cursor, min(end, resume), "Outside staffed hours"))
    return min(unavailable, default=None)


def _alternative(shifts, occupied, issue):
    """Vacate only this reservation. Intersect the remaining gaps with the original shifts."""
    if not shifts:
        return None
    gaps = []
    cursor = issue["start"]
    for left, right, index in occupied:
        if index == issue["reservation"]:
            continue
        if left > cursor:
            gaps.append((cursor, left))
        cursor = max(cursor, right)
    if cursor < shifts[-1][1]:
        gaps.append((cursor, shifts[-1][1]))
    start, _ = _slot(
        {"staff": shifts, "space": gaps},
        ["staff", "space"],
        issue["start"],
        issue["end"] - issue["start"],
    )
    return start


def reserved_calendar(case, outage=None):
    free = {name: _union(ranges) for name, ranges in case.get("calendars", {}).items()}
    staffed = free.copy()
    busy = defaultdict(list)
    issues = []
    if outage:
        resource, start, end = outage["resource"], outage["start"], outage["end"]
        if resource not in free or end <= start:
            raise ValueError("Select an existing resource and a positive outage interval.")
        busy[resource].append((start, end, 0))
        free[resource] = _without(free[resource], start, end)
    for index, row in enumerate(case.get("commitments", []), 1):
        resource, start, end = row["resource"], row["start"], row["end"]
        if end <= start:
            raise ValueError("A reservation must end after it starts.")
        conflict = _blocked(staffed.get(resource), busy[resource], start, end)
        if conflict:
            left, right, reason = conflict
            issues.append(
                {
                    "reservation": index,
                    "resource": resource,
                    "start": start,
                    "end": end,
                    "reason": reason,
                    "blocked_start": left,
                    "blocked_end": right,
                }
            )
        busy[resource].append((start, end, index))
        if resource in free:
            free[resource] = _without(free[resource], start, end)
    # Each alternative stands alone. A planner must rerun the jobs before saving.
    for windows in busy.values():
        windows.sort()
    for issue in issues:
        resource = issue["resource"]
        issue["alternative_start"] = _alternative(staffed.get(resource), busy[resource], issue)
    return free, issues


def schedule(case, *, outage=None, booking_hold=None):
    free, issues = reserved_calendar(case, outage)
    conflicts = [f"{row['resource']} at {row['blocked_start']}" for row in issues]
    first_reservation = None
    if issues:
        first = issues[0]
        first_reservation = {
            "id": first["resource"],
            "reason": f"{first['reason']} at minute {first['blocked_start']}",
            "alternative_minute": first["alternative_start"],
        }
    jobs, duplicates = unique(case.get("jobs", []))
    requested = 0
    for job in jobs.values():
        units = job.get("units", 1)
        batch = job.get("batch_size", units)
        requested += min((units + batch - 1) // batch, 256)
    if requested > 4096:
        raise ValueError("Split the plan into groups of at most 4096 transfer batches.")
    conflicts.extend(duplicates)
    assignments = {}
    failed = {}
    prior = {}
    following = defaultdict(list)
    degree = {}
    queue = []

    def enqueue(key):
        j = jobs[key]
        deadline = min(j["due"], j.get("qualified_until", j["due"]))
        heappush(queue, (j.get("priority", 1), deadline, key))

    for key, j in jobs.items():
        requires = set(j.get("after", []))
        degree[key] = len(requires)
        for parent in requires:
            following[parent].append(key)
        if not requires:
            enqueue(key)
    while queue:
        _, _, key = heappop(queue)
        job = jobs[key]
        parents = job.get("after", [])
        if key in duplicates:
            placement, reason, later = None, "conflicting job", None
        elif any(p not in assignments for p in parents):
            placement, reason, later = None, "predecessor unavailable", None
        else:
            ready = max([job["ready"], *(assignments[p]["available"] for p in parents)])
            placement, reason, later = _book(job, free, prior, ready, case.get("skills", {}), booking_hold)
        if placement:
            assignments[key] = placement
        else:
            failed[key] = {"id": key, "reason": reason, "alternative_minute": later}
        for dependent in following[key]:
            degree[dependent] -= 1
            if not degree[dependent]:
                enqueue(dependent)
    for key in sorted(jobs.keys() - failed.keys() - assignments.keys()):
        failed[key] = {"id": key, "reason": "missing or cyclic predecessor", "alternative_minute": None}
    return {
        "booked_count": len(assignments),
        "sequence": list(assignments),
        "assignments": list(assignments.values()),
        "unbooked": list(failed.values()),
        "conflicts": len(conflicts),
        "conflict_keys": conflicts,
        **({"reservation_conflicts": issues} if issues else {}),
        "zone": case.get("zone", "UTC"),
        "first_conflict": first_reservation or next(iter(failed.values()), None),
    }


def _alternate(job, route):
    original, replacement = route["original"], route["replacement"]
    if original not in job["resources"] or replacement in job["resources"]:
        raise ValueError("Choose a distinct alternate for a resource in this job.")
    if route["status"] != "active" or not route.get("qualification") or not job.get("qualified", True):
        return {**job, "qualified": False}
    if route["valid_until"] <= max(job["ready"], route["valid_from"]):
        return {**job, "qualified": False}
    skills = job.get("skills", {})
    return {
        **job,
        "resources": [replacement if name == original else name for name in job["resources"]],
        "station": replacement if job.get("station") == original else job.get("station"),
        "skills": {replacement if name == original else name: skill for name, skill in skills.items()},
        "qualified_at": max(job.get("qualified_at", 0), route["valid_from"]),
        "qualified_until": route["valid_until"],
    }


def simulate(case):
    trial = case.get("trial")
    if not trial:
        return schedule(case)
    jobs, disputes = unique(case["jobs"])
    key = trial["job_id"]
    if key not in jobs or key in disputes:
        raise ValueError("Select one unambiguous job to move.")
    job = dict(jobs[key])
    if trial.get("ready") is not None:
        job["ready"] = trial["ready"]
    outage = trial.get("outage")
    alternates = job.get("alternates", [])
    selected = trial.get("route")
    route_ids = {r["id"] for r in alternates}
    if len(route_ids) != len(alternates) or (selected and selected not in route_ids):
        raise ValueError("Select one alternate from this job.")
    original = schedule(case)
    choices = [(None, job), *((row["id"], _alternate(job, row)) for row in alternates)]
    comparisons = []
    result = None
    before = {item["id"]: item["available"] for item in original["assignments"]}
    for route, proposed in choices:
        options = [proposed if row["id"] == key else row for row in case["jobs"]]
        run = schedule({**case, "jobs": options}, outage=outage)
        after = {item["id"]: item["available"] for item in run["assignments"]}
        conflicts = [row["reason"] for row in run["unbooked"] if row["id"] == key]
        changed = [
            {"id": name, "was": before.get(name), "now": after.get(name)}
            for name in sorted(before.keys() | after.keys())
            if before.get(name) != after.get(name)
        ]
        comparisons.append(
            {
                "id": route,
                "count": run["booked_count"],
                "available": after.get(key),
                "reason": conflicts[0] if conflicts else None,
                "displaced": [entry["id"] for entry in changed if entry["now"] is None],
                "conflicts": run["conflicts"],
            }
        )
        if route == selected:
            run["comparison"] = {
                "job_id": key,
                "selected": selected,
                "changed": changed,
                "routes": comparisons,
            }
            result = run
    if result is None:
        raise ValueError("The selected alternate cannot be compared.")
    return result
