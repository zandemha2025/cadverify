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


def _book(job, free, prior, earliest, skills):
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


def schedule(case):
    free = {name: _union(ranges) for name, ranges in case.get("calendars", {}).items()}
    busy = defaultdict(list)
    conflicts = []
    for row in case.get("commitments", []):
        r, start, end = row["resource"], row["start"], row["end"]
        if end <= start:
            raise ValueError("A reservation must end after it starts.")
        if r not in free or any(start < b and end > a for a, b in busy[r]):
            conflicts.append(f"{r} at {start}")
        busy[r].append((start, end))
        free[r] = _without(free.get(r, []), start, end)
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
        heappush(queue, (j.get("priority", 1), j["due"], key))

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
            placement, reason, later = _book(job, free, prior, ready, case.get("skills", {}))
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
        "zone": case.get("zone", "UTC"),
        "first_conflict": next(iter(failed.values()), None),
    }
