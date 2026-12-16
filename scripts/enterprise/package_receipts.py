"""Join exact, synthetic work-package checks from successful jobs in one CI attempt."""

from __future__ import annotations

import json
import os
import re
import sys
from collections import Counter
from hashlib import sha256
from pathlib import Path

from recovery_receipt import verify_summary
from queue_receipt import verify_summary as verify_queue
from reference_receipt import verify_summary as verify_reference

CASES = Path(__file__).with_name("package_cases.json")
VARIANTS = Path(__file__).with_name("package_variants.json")
CONTRACTS = Path(__file__).with_name("browser_contracts.json")
STAGES = ("backend", "frontend", "lab", "browser")
IDS = tuple(f"{prefix}{i:02}" for prefix, n in
            (("S", 12), ("Q", 5), ("E", 7), ("P", 7), ("I", 10), ("U", 9), ("N", 9), ("A", 12))
            for i in range(1, n + 1))
TESTS = {
    "backend": r"backend/tests/(?:\w+/)*test_\w+\.py::(?:\w+::)?test_\w+",
    "frontend": r"frontend/src/(?:[\w()-]+/)*[\w.-]+\.test\.ts::.+",
    "lab": r"scripts/enterprise/test_\w+\.py::\w+\.test_\w+",
}


class Invalid(ValueError):
    """Only fixed messages and approved package identifiers can reach CI output."""


def require(condition, message="Malformed package evidence"):
    if not condition:
        raise Invalid(message)


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "Repeated JSON key")
    return result


def read(path):
    require(path.is_file() and not path.is_symlink(), "Missing or indirect evidence file")
    return path.read_bytes()


def decode(raw):
    return json.loads(raw, object_pairs_hook=unique)


def digest(data):
    return sha256(json.dumps(data, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()).hexdigest()


def manifest(revision):
    require(re.fullmatch("[0-9a-f]{40}", revision) and os.getenv("GITHUB_SHA", revision) == revision,
            "Expected the exact workflow revision")
    run, attempt = os.getenv("GITHUB_RUN_ID", ""), os.getenv("GITHUB_RUN_ATTEMPT", "")
    require(all(re.fullmatch("[1-9][0-9]{0,19}", value) for value in (run, attempt)), "Missing CI run identity")
    raw = read(CASES)
    cases = decode(raw)
    require(isinstance(cases, dict) and set(cases) == set(IDS), "Expected the complete 71-package registry")
    links = {stage: {} for stage in STAGES}
    for key in IDS:
        case = cases[key]
        require(set(case) == {"title", "shows", "source", "gap", "tests", "browser"})
        require(all(isinstance(case[k], str) and case[k].strip() for k in ("title", "source", "shows", "gap")))
        require(isinstance(case["tests"], list) and isinstance(case["browser"], list))
        require(case["tests"] or case["browser"], f"Missing links for {key}")
        for test in case["tests"]:
            stage = next((s for s, pattern in TESTS.items() if re.fullmatch(pattern, test)), None)
            require(stage and test.isprintable(), f"Invalid test for {key}")
            links[stage].setdefault(key, []).append(test)
        for item in case["browser"]:
            require(set(item) == {"journey", "label"} and re.fullmatch(r"[a-z0-9-]+", item["journey"]))
            require(item["label"].isprintable() and item["label"].strip(), f"Invalid browser label for {key}")
            links["browser"].setdefault(key, []).append((item["journey"], item["label"]))
    for stage in links.values():
        require(stage and all(len(refs) == len(set(refs)) for refs in stage.values()), "Missing or duplicate links")
    titles = {ref for refs in links["frontend"].values() for ref in refs}
    require(len({selector("frontend", ref) for ref in titles}) == len(titles), "Ambiguous TAP title in registry")
    backend_tests = {ref for refs in links["backend"].values() for ref in refs}
    variants = decode(read(VARIANTS))
    require(isinstance(variants, dict) and variants.keys() <= backend_tests, "Unexpected parameterized test")
    for labels in variants.values():
        require(isinstance(labels, list) and labels and
                all(isinstance(v, str) and v.isprintable() and v.startswith("[") and v.endswith("]") for v in labels)
                and labels == sorted(set(labels)), "Invalid pytest parameter IDs")
    expected = {ref: variants.get(ref, [None]) for ref in backend_tests}
    return dict(version=2, revision=revision, run_id=run, attempt=attempt, cases_sha256=sha256(raw).hexdigest(),
                variants_sha256=digest(variants), authority=False), links, expected


def one(pattern, text):
    rows = re.findall(pattern, text, re.MULTILINE)
    require(len(rows) == 1, "Missing or repeated test summary")
    return rows[0]


def backend(text, expected):
    size = int(one(r"^(?:collecting \.\.\. )?collected (\d+) items?$", text))
    passed = int(one(r"^=+ (\d+) passed(?:, \d+ warnings?)? in [\d.]+s(?: \([\d:]+\))? =+$", text))
    nodes = [line for line in text.splitlines() if line.startswith("tests/") and "::" in line]
    require(len(nodes) == size == passed, "Incomplete pytest run")
    seen, counts = set(), Counter()
    for line in nodes:
        match = re.fullmatch(r"(tests/[^\s:]+\.py::(?:\w+::)?test_\w+)(\[.*\])? PASSED +\[ *\d{1,3}%\]", line)
        require(match and match.groups() not in seen, "Failed, skipped or duplicate pytest case")
        name, variant = match.groups()
        require((name, None) not in seen and (variant or not counts[name]), "Ambiguous pytest variants")
        seen.add((name, variant))
        counts[name] += 1
    for ref, labels in expected.items():
        name = selector("backend", ref)
        require(counts[name] == len(labels) and all((name, label) in seen for label in labels),
                "Missing or changed pytest parameters")
    return counts


def frontend(text):
    one(r"^TAP version 13$", text)
    total = int(one(r"^1\.\.(\d+)$", text))
    for field in ("tests", "pass", "fail", "cancelled", "skipped", "todo"):
        expected = total if field in ("tests", "pass") else 0
        require(int(one(rf"^# {field} (\d+)$", text)) == expected, "Incomplete TAP run")
    counts, lines, index = Counter(), text.splitlines(), 0
    for i, line in enumerate(lines):
        if not line.startswith(("ok ", "not ok ")):
            continue
        match = re.fullmatch(r"ok (\d+) - (.+)", line)
        require(match and i and lines[i - 1] == "# Subtest: " + match[2], "Missing or failed TAP assertion")
        index += 1
        require(int(match[1]) == index and not re.search(r" # (?:SKIP|TODO)\b", line, re.I),
                "Skipped or repeated TAP assertion")
        counts[match[2]] += 1
    require(counts.total() == total, "TAP plan does not match results")
    return counts


def lab(text):
    total = int(one(r"^Ran (\d+) tests? in [\d.]+s$", text))
    skipped = int(one(r"^OK(?: \(skipped=(\d+)\))?$", text) or 0)
    results = re.findall(r"^(test_\w+) \((test_\w+\.\w+\.\1)\) \.\.\. (ok|skipped .+)$", text, re.MULTILINE)
    require(len(results) == total == len({r[1] for r in results}) == len(re.findall(r"^test_", text, re.MULTILINE)),
            "Incomplete or duplicate unittest results")
    counts = Counter(name for _, name, status in results if status == "ok")
    require(counts.total() + skipped == total, "Unexpected unittest skip count")
    return counts


def browser(folder, revision):
    status = decode(read(folder / "status.json"))
    contracts = decode(read(CONTRACTS))
    require(status["source"] == revision and re.fullmatch("[a-f0-9]{40}", status["tree"]) and status["passed"] is True and
            status["requested"] == list(contracts) and set(status["journeys"]) == set(contracts),
            "Browser run is incomplete or from another revision")
    counts = Counter()
    for journey, contract in contracts.items():
        info = status["journeys"][journey]
        filename = "progress.json" if journey == "progress" else "results.json"
        require(re.fullmatch("[a-z0-9-]+", journey) and not (folder / journey).is_symlink())
        raw = read(folder / journey / filename)
        require(status["artifacts"].get(f"{journey}/{filename}") == sha256(raw).hexdigest(), "Browser digest mismatch")
        result = decode(raw)
        checks = result["checks"]
        require(info["passed"] is True and result["errors"] == [] and isinstance(checks, list)
                and type(info["checks"]) is int and info["checks"] == len(checks) >= contract["minimum"])
        for item in checks:
            if isinstance(item, dict):
                label, success = item["name"], item["pass"]
            else:
                require(isinstance(item, list) and len(item) == 2)
                label, success = item
            require(isinstance(label, str) and label.strip() and success is True, "Browser assertion did not pass")
            counts[journey, label] += 1
        require(all(counts[journey, name] for name in contract["required"]), "Incomplete browser contract")
    require(type(status["checks"]) is int and counts.total() == status["checks"], "Browser total mismatch")
    return counts


def selector(stage, ref):
    if stage == "browser":
        return ref
    file, name = ref.split("::", 1)
    if stage == "backend":
        return ref.removeprefix("backend/")
    if stage == "lab":
        return Path(file).stem + "." + name
    return name


def receipt(stage, metadata, links, counts, variants):
    packages = {}
    for key, refs in links.items():
        rows = packages[key] = []
        for ref in refs:
            count = counts[selector(stage, ref)]
            expected = len(variants[ref]) if stage == "backend" else 1
            require(type(count) is int and count == expected,
                    f"Missing or ambiguous {stage} evidence for {key}")
            row = {"journey": ref[0], "label": ref[1]} if stage == "browser" else {"test": ref}
            rows.append({**row, "count": count})
    data = {**metadata, "stage": stage, "packages": packages}
    return {**data, "sha256": digest(data)}


def collect(stage, path, revision):
    metadata, links, variants = manifest(revision)
    if stage == "browser":
        counts = browser(path, revision)
    elif stage == "backend":
        counts = backend(read(path).decode("utf-8"), variants)
    else:
        counts = {"frontend": frontend, "lab": lab}[stage](read(path).decode("utf-8"))
    return receipt(stage, metadata, links[stage], counts, variants)


def receipt_files(folder, metadata):
    """CI merges the seven files. GitHub CLI keeps a folder per artifact."""
    require(folder.is_dir() and not folder.is_symlink(), "Expected an evidence directory")
    groups = {stage: [stage] for stage in (*STAGES, "recovery", "reference")}
    groups["browser"].append("queue")
    flat = {name: folder / f"{name}.json" for group in groups.values() for name in group}
    entries = set(folder.iterdir())
    if entries == set(flat.values()):
        return flat

    prefix = f"case-{metadata['run_id']}-{metadata['attempt']}-"
    downloads = {folder / (prefix + stage): names for stage, names in groups.items()}
    require(entries == set(downloads), "Expected one complete set of case artifacts for this attempt")
    paths = {}
    for directory, names in downloads.items():
        require(directory.is_dir() and not directory.is_symlink(), "Expected a case artifact directory")
        files = {name: directory / f"{name}.json" for name in names}
        require(set(directory.iterdir()) == set(files.values()), "Unexpected case artifact contents")
        paths.update(files)
    return paths


def verify(folder, revision, tree):
    """Reconstruct each receipt from reviewed links rather than trusting the collector's package claims."""
    metadata, links, variants = manifest(revision)
    files = receipt_files(folder, metadata)
    packages = {key: {"tests": [], "browser": []} for key in IDS}
    for stage in STAGES:
        data = decode(read(files[stage]))
        require(isinstance(data, dict) and isinstance(data.get("packages"), dict)
                and set(data["packages"]) == set(links[stage]), f"Missing or unexpected {stage} package")
        counts = Counter()
        for key, rows in data["packages"].items():
            require(isinstance(rows, list) and len(rows) == len(links[stage][key]), f"Wrong {stage} count for {key}")
            for row in rows:
                ref = (row["journey"], row["label"]) if stage == "browser" else row["test"]
                counts[selector(stage, ref)] = row["count"]
        expected = receipt(stage, metadata, links[stage], counts, variants)
        require(digest(data) == digest(expected), f"Inconsistent {stage} receipt")
        for key, rows in expected["packages"].items():
            packages[key]["browser" if stage == "browser" else "tests"].extend(rows)
    rehearsal = decode(read(files["recovery"]))
    checked = verify_summary(rehearsal, revision, tree, metadata["run_id"], metadata["attempt"])
    for key, actions in checked.items():
        packages[key]["recovery"] = actions
    queue = decode(read(files["queue"]))
    packages["U09"]["queue"] = verify_queue(queue, revision, tree, metadata["run_id"], metadata["attempt"])
    native = decode(read(files["reference"]))
    packages["E02"]["native"] = verify_reference(native, revision, tree, metadata["run_id"], metadata["attempt"])
    return {**metadata, "tree": tree, "recovery_sha256": rehearsal["sha256"], "reference_sha256": native["sha256"],
            "queue_sha256": queue["sha256"], "package_count": len(packages), "packages": packages,
            "scope": "Synthetic and public reference checks in one CI attempt. TAP identifies test titles only. No customer qualification or release approval."}


def main(args):
    try:
        if len(args) == 6 and args[0] == "collect" and args[1] in STAGES and args[4] == "--revision":
            data = collect(args[1], Path(args[2]), args[5])
            target = Path(args[3])
        elif len(args) == 7 and args[0] == "verify" and args[3::2] == ["--revision", "--tree"]:
            data = verify(Path(args[1]), args[4], args[6])
            target = Path(args[2])
        else:
            raise Invalid("Expected collect with a revision or verify with a revision and tree")
        with target.open("x", encoding="utf-8") as output:
            json.dump(data, output, indent=2)
            output.write("\n")
        return 0
    except Invalid as error:
        print(error, file=sys.stderr)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        print("Cannot validate package evidence", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
