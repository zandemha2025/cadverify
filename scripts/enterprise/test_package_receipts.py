"""Offline controls for the hosted work-package evidence join."""

import io
import json
import os
import unittest
from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import package_receipts as proof
import recovery_receipt as recovery
from test_reference_receipt import example_summary
from test_queue_receipt import example_summary as queue_example

TREE = "a" * 40

REV = "c" * 40
BACK = "backend/tests/test_price.py::test_total"
FRONT = "frontend/src/shop.test.ts::Shows the lot price"
LAB = "scripts/enterprise/test_guard.py::Guard.test_stop"
LINK = {"journey": "progress", "label": "A stale approval cannot pass"}
PYTEST = """collecting ... collected 2 items
tests/test_price.py::test_total[first] PASSED [ 50%]
tests/test_price.py::test_total[second] PASSED [100%]
==================== 2 passed in 0.10s ====================
"""
TAP = """TAP version 13
# Subtest: Shows the lot price
ok 1 - Shows the lot price
1..1
# tests 1
# suites 0
# pass 1
# fail 0
# cancelled 0
# skipped 0
# todo 0
"""
LAB_LOG = """test_stop (test_guard.Guard.test_stop) ... ok
test_db (test_guard.Hosted.test_db) ... skipped 'different suite'
Ran 2 tests in 0.003s

OK (skipped=1)
"""


class RegistryTests(unittest.TestCase):
    def test_links_start_at_the_named_decision_and_reference_existing_tests(self):
        root = Path(__file__).resolve().parents[2]
        registry = proof.decode(proof.read(proof.CASES))
        for key in proof.IDS:
            case = registry[key]
            with self.subTest(package=key):
                path, anchor = case["source"].split("#L")
                self.assertRegex(path, r"^docs/enterprise/[a-z-]+\.md$")
                self.assertRegex(anchor, r"^[1-9][0-9]*$")
                source = (root / path).read_text(encoding="utf-8").splitlines()
                self.assertRegex(source[int(anchor) - 1], rf"^(?:### |\*\*|\| ){key}\b")
                for test in case["tests"]:
                    file, *parts = test.split("::")
                    title = parts[-1] if file.startswith("frontend/") else parts[-1].split(".")[-1]
                    self.assertIn(title, (root / file).read_text(encoding="utf-8"))


class ReceiptTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.folder = self.base / "receipts"
        self.folder.mkdir()
        self.cases = self.base / "cases.json"
        self.registry = {
            key: dict(title="Price", source="docs/enterprise/quotes.md#L1", shows="A test.", gap="Review.",
                      tests=[BACK], browser=[])
            for key in proof.IDS
        }
        self.registry["Q01"].update(tests=[FRONT, LAB], browser=[LINK])
        self.registry["U09"].update(tests=[], browser=[LINK])
        self.cases.write_text(json.dumps(self.registry))
        contracts = self.base / "contracts.json"
        contracts.write_text(json.dumps({"progress": {"minimum": 1, "required": [LINK["label"]]}}))
        self.variants = self.base / "variants.json"
        self.variants.write_text(json.dumps({BACK: ["[first]", "[second]"]}))
        self.enterContext(patch.object(proof, "VARIANTS", self.variants))
        self.enterContext(patch.object(proof, "CASES", self.cases))
        self.enterContext(patch.object(proof, "CONTRACTS", contracts))
        self.enterContext(patch.dict(os.environ, GITHUB_RUN_ID="893", GITHUB_RUN_ATTEMPT="2", GITHUB_SHA=REV))
        for stage, raw in [("backend", PYTEST), ("frontend", TAP), ("lab", LAB_LOG)]:
            (self.base / stage).write_text(raw)
        self.ui = self.base / "browser"
        (self.ui / "progress").mkdir(parents=True)
        self.checks = [{"name": LINK["label"], "pass": True}]
        self.browser()

    def browser(self, **changes):
        result = self.ui / "progress/progress.json"
        result.write_text(json.dumps(dict(checks=self.checks, errors=[])))
        n = len(self.checks)
        status = dict(source=REV, tree="a" * 40, requested=["progress"], passed=True, checks=n,
                      journeys={"progress": dict(passed=True, checks=n)},
                      artifacts={"progress/progress.json": sha256(result.read_bytes()).hexdigest()})
        (self.ui / "status.json").write_text(json.dumps({**status, **changes}))

    def collect(self, stage):
        return proof.collect(stage, self.base / stage, REV)

    def generate(self):
        data = recovery.summary(REV, TREE, "893", "2", "b" * 64, recovery.EXPECTED)
        (self.folder / "recovery.json").write_text(json.dumps(data))
        (self.folder / "queue.json").write_text(json.dumps(queue_example(REV, TREE, "893", "2")))
        (self.folder / "reference.json").write_text(json.dumps(example_summary(REV, TREE, "893", "2")))
        for stage in ("backend", "frontend", "lab", "browser"):
            (self.folder / f"{stage}.json").write_text(json.dumps(self.collect(stage)))

    def test_all_packages_include_exact_evidence_and_no_log_material(self):
        self.generate()
        report = proof.verify(self.folder, REV, TREE)
        self.assertEqual(len(report["packages"]), 71)
        self.assertFalse(report["authority"])
        self.assertEqual(report["tree"], TREE)
        queue = report["packages"]["U09"]["queue"]
        self.assertEqual(queue["warm_trials_per_width"], 5)
        self.assertEqual(queue["comparison"], "not_run")
        self.assertEqual(report["queue_sha256"], json.loads((self.folder / "queue.json").read_text())["sha256"])
        native = report["packages"]["E02"]["native"]
        self.assertEqual(native["cases"], 12)
        self.assertEqual(native["ap242"], 2)
        self.assertEqual(native["step_recoveries"], 5)
        self.assertEqual(report["reference_sha256"], json.loads((self.folder / "reference.json").read_text())["sha256"])
        for key, checks in recovery.EXPECTED.items():
            self.assertEqual(report["packages"][key]["recovery"], checks)
        self.assertEqual(report["packages"]["S01"]["tests"], [{"test": BACK, "count": 2}])
        self.assertEqual(report["packages"]["U09"]["browser"], [{**LINK, "count": 1}])
        self.assertEqual({t["test"] for t in report["packages"]["Q01"]["tests"]}, {LAB, FRONT})
        self.assertNotIn("different suite", json.dumps(report))

    def download(self):
        self.generate()
        folder = self.base / "download"
        for path in self.folder.iterdir():
            group = "browser" if path.stem == "queue" else path.stem
            target = folder / f"case-893-2-{group}"
            target.mkdir(parents=True, exist_ok=True)
            (target / path.name).write_bytes(path.read_bytes())
        return folder

    def test_six_downloaded_artifacts_produce_the_same_report_as_the_flat_ci_input(self):
        download = self.download()
        output = self.base / "packages.json"
        self.assertEqual(proof.main(["verify", str(download), str(output), "--revision", REV, "--tree", TREE]), 0)
        joined = json.loads(output.read_text())
        self.assertEqual(joined, proof.verify(self.folder, REV, TREE))
        self.assertEqual(joined["packages"]["S11"]["recovery"]["Results reproduced after restore"], 2)
        self.assertEqual(joined["recovery_sha256"], json.loads((self.folder / "recovery.json").read_text())["sha256"])

    def test_rehashed_tenant_recovery_alone_cannot_complete_the_release_rehearsal(self):
        download = self.download()
        for root, path in ((self.folder, self.folder / "recovery.json"),
                           (download, download / "case-893-2-recovery/recovery.json")):
            data = json.loads(path.read_text())
            del data["sha256"]
            tenant = {key: data["checks"][key] for key in ("S09", "S10")}
            for version in (1, 2):
                partial = {**data, "version": version, "checks": tenant}
                path.write_text(json.dumps({**partial, "sha256": proof.digest(partial)}))
                with self.subTest(version=version, folder=root.name), self.assertRaises(ValueError):
                    proof.verify(root, REV, TREE)

    def test_join_requires_exactly_one_layout_for_the_requested_attempt(self):
        download = self.download()
        backend = download / "case-893-2-backend"
        for wrong in ("case-894-2-backend", "case-893-3-backend", "backend"):
            other = backend.rename(download / wrong)
            with self.assertRaises(proof.Invalid):
                proof.verify(download, REV, TREE)
            other.rename(backend)
        for folder in (self.folder, download, backend):
            extra = folder / ("backend.json" if folder == download else "other.json")
            extra.write_bytes((backend / "backend.json").read_bytes())
            with self.assertRaises(proof.Invalid):
                proof.verify(folder, REV, TREE)
            extra.unlink()
        (download / "case-893-2-browser/queue.json").rename(backend / "queue.json")
        with self.assertRaises(proof.Invalid):
            proof.verify(download, REV, TREE)

    def test_download_checks_the_files_inside_each_artifact(self):
        download = self.download()
        frontend = download / "case-893-2-frontend"
        path = frontend / "frontend.json"
        path.write_text(path.read_text().replace(REV, "b" * 40))
        with self.assertRaises(proof.Invalid):
            proof.verify(download, REV, TREE)
        path.unlink()
        path.symlink_to(self.folder / "frontend.json")
        with self.assertRaises(proof.Invalid):
            proof.verify(download, REV, TREE)
        path.unlink()
        frontend.rmdir()
        original = self.base / "frontend-original"
        original.mkdir()
        (original / "frontend.json").write_bytes((self.folder / "frontend.json").read_bytes())
        frontend.symlink_to(original, target_is_directory=True)
        with self.assertRaises(proof.Invalid):
            proof.verify(download, REV, TREE)

    def test_no_queue_trace_no_complete_report(self):
        self.generate()
        path = self.folder / "queue.json"
        path.write_text(json.dumps(queue_example(REV, TREE, "894", "2")))
        with self.assertRaises(ValueError):
            proof.verify(self.folder, REV, TREE)
        path.unlink()
        with self.assertRaises(ValueError):
            proof.verify(self.folder, REV, TREE)

    def test_no_native_run_no_complete_report(self):
        self.generate()
        path = self.folder / "reference.json"
        for foreign in [(REV, TREE, "893", "1"), (REV, "f" * 40, "893", "2")]:
            path.write_text(json.dumps(example_summary(*foreign)))
            with self.assertRaises(ValueError):
                proof.verify(self.folder, REV, TREE)
        path.unlink()
        with self.assertRaises(ValueError):
            proof.verify(self.folder, REV, TREE)

    def test_no_recovery_drill_no_complete_report(self):
        self.generate()
        path = self.folder / "recovery.json"
        out = self.base / "summary.json"
        args = ["verify", str(self.folder), str(out), "--revision", REV, "--tree", TREE]
        self.assertEqual(proof.main(args), 0)
        self.assertEqual(json.loads(out.read_bytes()), proof.verify(self.folder, REV, TREE))
        with self.assertRaises(ValueError):
            proof.verify(self.folder, REV, "f" * 40)
        path.write_text(path.read_text().replace('"S11":', '"S11": {}, "S11":'))
        with self.assertRaises(ValueError):
            proof.verify(self.folder, REV, TREE)
        for run, attempt in (("893", "1"), ("894", "2")):
            path.write_text(json.dumps(recovery.summary(REV, TREE, run, attempt, "b" * 64, recovery.EXPECTED)))
            with self.assertRaises(ValueError):
                proof.verify(self.folder, REV, TREE)
        path.unlink()
        with self.assertRaises(ValueError):
            proof.verify(self.folder, REV, TREE)

    def test_every_registered_parameter_must_pass_exactly_once(self):
        log = self.base / "backend"
        one = PYTEST.replace("2 items", "1 item").replace("2 passed", "1 passed")
        one = "\n".join(row for row in one.splitlines() if "test_total[first]" not in row)
        for partial in (one, one.replace("[second]", ""), PYTEST.replace("[second]", "[other]")):
            with self.subTest(log=partial), self.assertRaises(ValueError):
                log.write_text(partial)
                self.collect("backend")
        log.write_text(PYTEST.replace("[first]", "[swap]").replace("[second]", "[first]").replace("[swap]", "[second]"))
        self.collect("backend")
        self.variants.write_text("{}")
        with self.assertRaises(ValueError):
            self.collect("backend")

    def test_join_rechecks_parameter_count_and_the_identity_of_the_matrix(self):
        self.generate()
        path = self.folder / "backend.json"
        original = path.read_text()
        data = json.loads(original)
        for entries in data["packages"].values():
            for row in entries:
                row["count"] = 1
        del data["sha256"]
        path.write_text(json.dumps({**data, "sha256": proof.digest(data)}))
        with self.assertRaises(ValueError):
            proof.verify(self.folder, REV, TREE)
        path.write_text(original)
        self.variants.write_text(json.dumps({BACK: ["[first]", "[other]"]}))
        with self.assertRaises(ValueError):
            proof.verify(self.folder, REV, TREE)

    def test_invalid_variant_specification_cannot_become_a_single_case(self):
        for registry in ({BACK: []}, {BACK: ["[one]", "[one]"]}, {BACK: ["one"]},
                         {BACK + "_gone": ["[first]"]}, {BACK: "[one]"}, {BACK: [True]}):
            with self.subTest(spec=registry), self.assertRaises(ValueError):
                self.variants.write_text(json.dumps(registry))
                self.collect("backend")

    def test_logs_need_exact_passes_and_a_complete_summary(self):
        for stage, raw, changes in [
            ("backend", PYTEST, [("test_total", "test_total_extra"), ("test_price.py", "test_other.py"),
                                 ("second", "first"), ("PASSED [100", "SKIPPED [100"),
                                 ("PASSED [100", "FAILED [100"), ("2 passed", "1 passed")]),
            ("frontend", TAP, [("lot price", "lot price again"), ("ok 1", "not ok 1"),
                               ("price\n1..", "price # SKIP\n1.."), ("# fail 0", "# fail 1"), ("1..1", "1..2")]),
            ("lab", LAB_LOG, [("Guard.test", "Other.test"), ("test_stop", "test_stop_more"),
                              (" ... ok", " ... skipped 'reason'"), (" ... ok", " ... FAIL"),
                              ("Ran 2", "Ran 3"), ("OK (skipped=1)", "")]),
        ]:
            for old, new in changes:
                with self.subTest(stage=stage, changed=old), self.assertRaises(ValueError):
                    (self.base / stage).write_text(raw.replace(old, new))
                    self.collect(stage)
            for bad in (raw + raw, raw[:len(raw) // 2]):
                with self.assertRaises(ValueError):
                    (self.base / stage).write_text(bad)
                    self.collect(stage)

    def test_browser_checks_the_digest_and_each_exact_result(self):
        for change in [dict(passed=False), dict(checks=2), dict(source="a" * 40), dict(artifacts={}),
                       dict(requested=[]), dict(journeys={"progress": dict(passed=False, checks=1)})]:
            self.browser(**change)
            with self.assertRaises(ValueError):
                self.collect("browser")
        self.browser()
        with (self.ui / "progress/progress.json").open("a") as f:
            f.write(" ")
        with self.assertRaises(ValueError):
            self.collect("browser")
        for checks in [[[LINK["label"], False]], [[LINK["label"], 1]], [[LINK["label"] + " later", True]],
                       self.checks * 2, self.checks + [["unrelated", False]]]:
            self.checks = checks
            self.browser()
            with self.assertRaises(ValueError):
                self.collect("browser")

    def test_duplicate_title_or_qualified_skip_cannot_cover_a_case(self):
        duplicate = TAP.replace("1..1", "# Subtest: Shows the lot price\nok 2 - Shows the lot price\n1..2")
        (self.base / "frontend").write_text(duplicate.replace("tests 1", "tests 2").replace("pass 1", "pass 2"))
        with self.assertRaises(ValueError):
            self.collect("frontend")
        swapped = LAB_LOG.replace(" ... ok", " ... skipped 'no access'").replace("skipped 'different suite'", "ok")
        for text in (swapped, "test_stop (test_guard.Guard.test_stop) ... FAIL\n" + LAB_LOG):
            (self.base / "lab").write_text(text)
            with self.assertRaises(ValueError):
                self.collect("lab")

    def test_rehashed_receipt_cannot_substitute_evidence_or_borrow_a_shared_match(self):
        self.generate()
        path = self.folder / "browser.json"
        original = path.read_text()
        for row in [[], [{**LINK, "count": True}], [{**LINK, "count": 2}],
                    [{**LINK, "count": 1, "label": "Some other result"}]]:
            data = json.loads(original)
            data["packages"]["Q01"] = row
            del data["sha256"]
            data["sha256"] = proof.digest(data)
            path.write_text(json.dumps(data))
            with self.assertRaises(ValueError):
                proof.verify(self.folder, REV, TREE)

    def test_join_rejects_mixed_runs_tampering_and_missing_cases(self):
        self.generate()
        path = self.folder / "backend.json"
        original = path.read_text()
        for env in (dict(GITHUB_RUN_ID="900"), dict(GITHUB_RUN_ATTEMPT="1")):
            with patch.dict(os.environ, **env):
                path.write_text(json.dumps(self.collect("backend")))
            with self.assertRaises(ValueError):
                proof.verify(self.folder, REV, TREE)
        for bad in [original.replace(REV, "b" * 40), original.replace("S01", "X01"),
                    original.replace('"count": 2', '"count": 1'), '{"stage":"lab",' + original[1:], '{}']:
            path.write_text(bad)
            with self.assertRaises(ValueError):
                proof.verify(self.folder, REV, TREE)
        path.write_text(original)
        self.cases.write_text(self.cases.read_text() + "\n")
        with self.assertRaises(ValueError):
            proof.verify(self.folder, REV, TREE)
        self.cases.write_text(json.dumps(self.registry))
        path.unlink()
        with self.assertRaises((ValueError, OSError)):
            proof.verify(self.folder, REV, TREE)

    def test_omitted_extra_and_empty_packages_never_collect(self):
        for cases in [dict(self.registry, S13=self.registry["S01"]),
                      {k: v for k, v in self.registry.items() if k != "P05"},
                      dict(self.registry, Q01=dict(self.registry["Q01"], tests=[], browser=[]))]:
            self.cases.write_text(json.dumps(cases))
            with self.assertRaises(ValueError):
                self.collect("backend")

    def test_cli_refuses_to_echo_sensitive_input(self):
        private = self.base / "private-value"
        private.write_text("::warning::private-value")
        output = self.base / "proof.json"
        stream = io.StringIO()
        with redirect_stdout(stream), redirect_stderr(stream):
            result = proof.main(["collect", "lab", str(private), str(output), "--revision", REV])
        self.assertNotEqual(result, 0)
        self.assertFalse(output.exists())
        self.assertNotIn("private-value", stream.getvalue())
        self.assertNotIn(str(self.base), stream.getvalue())
        self.assertNotIn("::warning", stream.getvalue())
