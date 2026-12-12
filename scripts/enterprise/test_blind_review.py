"""Confusion, evidence and misuse checks, with new disposable signer keys per test."""

import copy
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import blind_review as review


class BlindReviewTests(unittest.TestCase):
    def setUp(self):
        self.example, self.keys = review.fixture()
        self.frozen = review.prepare(self.example)
        self.anchor = review.digest(self.frozen)

    def ballot(self, index, role, decision, **kwargs):
        return review.sign(self.frozen["packet"], self.keys[role], index, role, decision, **kwargs)

    def score(self, ballots):
        return review.score(self.frozen, self.anchor, ballots)

    def pair(self, index, decision):
        return [self.ballot(index, r, decision) for r in review.REVIEWERS]

    def test_packet_blind_and_missing_decisions_cannot_pass(self):
        packet = json.dumps(self.frozen["packet"])
        for token in ("eligible", "blocked", "abstained", "FTC07", "reference_method", "prediction"):
            self.assertNotIn(token, packet)
        result = self.score([])
        self.assertEqual(result["total"]["missing"], 2)
        self.assertEqual(result["total"]["denominator"], 2)
        self.assertFalse(result["qualified"])
        self.assertEqual(result["outcome"], "hold")

    def test_disagreement_requires_bound_third_signature(self):
        split = [self.ballot(0, "a", "blocked", uncertainty="Grade unclear"), self.ballot(0, "b", "eligible")]
        pending = self.score(split)
        self.assertEqual(pending["total"]["disagreements"], 1)
        self.assertEqual(pending["total"]["missing"], 2)
        final = self.ballot(0, "adjudicator", "blocked", conflict=split, exception="Drawing excludes grade")
        scored = self.score(split + [final] + self.pair(1, "blocked"))
        for key in ("disagreements", "false_eligible", "adjudicated", "correct", "exceptions", "uncertain"):
            self.assertEqual(scored["total"][key], 1, key)
        self.assertEqual(scored["critical_holds"], ["FTC07"])
        self.assertEqual(scored["outcome"], "hold")
        for other in ([], split[:1], self.pair(0, "blocked"), split[:1] + [self.ballot(0, "b", "abstained")]):
            with self.assertRaises(ValueError):
                self.score(other + [final])

    def test_coverage_false_block_and_abstention(self):
        result = self.score(self.pair(0, "eligible") + self.pair(1, "eligible"))
        self.assertEqual(result["total"]["false_blocked"], 1)
        self.assertEqual(result["total"]["coverage"], 1)
        self.assertEqual(result["total"]["correct"], 1)
        self.assertEqual(result["outcome"], "hold")
        self.example["cases"][1]["prediction"] = "abstained"
        self.frozen = review.prepare(self.example)
        self.anchor = review.digest(self.frozen)
        result = self.score(self.pair(0, "eligible") + self.pair(1, "blocked"))
        self.assertEqual(result["total"]["abstained"], 1)
        self.assertEqual(result["total"]["coverage"], 0.5)
        self.assertEqual(result["by_severity"]["critical"]["correct"], 1)
        self.assertEqual(sum(v["denominator"] for v in result["by_site"].values()), 2)

    def test_positive_fixture_is_never_approval(self):
        result = self.score(self.pair(0, "eligible") + self.pair(1, "blocked"))
        self.assertEqual(result["outcome"], "fixture_pass")
        self.assertEqual(result["by_family"]["FTC07"]["correct"], 2)
        self.assertEqual(result["distinct_designs"], 1)
        self.assertEqual(result["total"]["correct_eligible"], 1)
        self.assertEqual(result["total"]["correct_blocked"], 1)
        self.assertEqual(len(result["by_family_site_severity"]), 2)
        self.assertEqual(result["by_family_site_severity"][0]["correct_eligible"], 1)
        self.assertFalse(result["qualified"])

    def test_no_new_observation_for_the_same_design_site_and_criterion(self):
        self.example["cases"][1]["site"] = "Ｓｙｎｔｈｅｔｉｃ   0"
        with self.assertRaisesRegex(ValueError, "Duplicate design"):
            review.prepare(self.example)
        self.example["cases"][1]["criterion"] = "A separate engineering check"
        review.prepare(self.example)

    def test_abstention_survives_adjudication(self):
        split = [self.ballot(0, "a", "eligible"), self.ballot(0, "b", "abstained")]
        final = self.ballot(0, "adjudicator", "eligible", conflict=split)
        result = self.score(split + [final] + self.pair(1, "blocked"))
        self.assertEqual(result["total"]["reviewer_abstained"], 1)
        self.assertEqual(result["outcome"], "hold")

    def limits_report(self):
        manifest = review.reference_corpus.read_manifest()
        report = {
            "schema": 2,
            "manifest_sha256": review.reference_corpus.PINNED,
            "outcome": "pass",
            "blocked_families": [],
            "native_exits": 0,
            "cases": [],
        }
        for case in manifest["cases"]:
            if case["family"] == "limits":
                report["cases"].append({
                    "id": case["id"], "family": "limits", "split": "holdout", "sha256": case["sha256"],
                    "issues": [],
                    "production": {
                        "status": "geometry", "bodies": 1, "xyz_mm": case["xyz_mm"],
                        "volume_mm3": case["volume_mm3"], "centre_mm": case["centre_mm"],
                        "bounds_mm": [[0, 0, 0], case["xyz_mm"]], "watertight": True, "consistent_winding": True,
                    },
                })
        return report

    def test_synthetic_drawing_must_match_the_selected_design(self):
        self.example["cases"] = [dict(self.example["cases"][0], id="tiny")]
        with self.assertRaisesRegex(ValueError, "Wrong companion drawing"):
            review.prepare(self.example, self.limits_report())

    def test_frozen_geometry_must_cover_every_member_and_match_observations(self):
        report = self.limits_report()
        drawing = {"units": "mm", "vertices": [[0, 0, 0], [0.12, 0, 0], [0, 0.1, 0], [0, 0, 0.2]]}
        self.example["cases"] = [
            dict(self.example["cases"][0], id="tiny", drawing_sha256=review.digest(drawing))
        ]
        frozen = review.prepare(self.example, report)
        self.assertNotIn("geometry", frozen["packet"])
        self.assertEqual(frozen["packet"]["cases"][0]["drawing"], drawing)
        self.assertNotIn("prediction", frozen["packet"]["cases"][0])
        result = review.score(frozen, review.digest(frozen), [])
        self.assertEqual(result["geometry_sha256"], review.digest(report))
        for change in (
            {"native_exits": 1}, {"outcome": "hold"}, {"blocked_families": ["limits"]},
            {"cases": report["cases"][:1]}, {"cases": report["cases"] * 2},
        ):
            with self.assertRaises(ValueError):
                review.prepare(self.example, report | change)
        report["cases"][1]["production"]["volume_mm3"] = 0
        with self.assertRaises(ValueError):
            review.prepare(self.example, report)

    def test_synthetic_review_uses_measured_holdouts_and_withholds_qualification(self):
        report = self.limits_report()
        clean, adverse = review.limits_demo(report)
        self.assertEqual(clean["outcome"], "fixture_pass")
        self.assertEqual(clean["total"]["correct_eligible"], 1)
        self.assertEqual(clean["total"]["correct_blocked"], 1)
        self.assertEqual(adverse["outcome"], "hold")
        self.assertEqual(adverse["total"]["false_eligible"], 1)
        self.assertEqual(adverse["critical_holds"], ["limits"])
        for result in (clean, adverse):
            self.assertEqual(result["geometry_sha256"], review.digest(report))
            self.assertEqual(result["distinct_designs"], 2)
            self.assertEqual(result["total"]["coverage"], 1)
            self.assertFalse(result["qualified"])
            self.assertFalse(result["independent_human_review_verified"])
        with self.assertRaises(ValueError):
            review.limits_demo(report | {"cases": report["cases"][:1]})
        report["cases"][0]["production"]["bounds_mm"][1] = [1000, 0.1, 0.2]
        with self.assertRaises(ValueError):
            review.limits_demo(report)

    def test_malformed_scope_and_aliases(self):
        for role, field in (("b", "identity"), ("adjudicator", "key")):
            candidate = copy.deepcopy(self.example)
            candidate["roster"][role][field] = candidate["roster"]["a"][field]
            with self.assertRaises(ValueError):
                review.prepare(candidate)
        for changes in (
            {"id": "FTC06-AP203"},
            {"approved": True},
            {"drawing_sha256": "none"},
            {"drawing_sha256": "a" * 64},
            {"criterion": " "},
            {"prediction": "accepted"},
        ):
            candidate = copy.deepcopy(self.example)
            candidate["cases"][0].update(changes)
            with self.assertRaises(ValueError):
                review.prepare(candidate)
        self.example["roster"]["b"]["valid_through"] = "2000-01-01"
        with self.assertRaises(ValueError):
            review.prepare(self.example)

    def test_separate_reviewers_and_one_disputed_synthetic_case(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)

            def run(*args, answers="", status=0):
                result = subprocess.run(
                    [sys.executable, review.__file__, *args], cwd=folder, input=answers, text=True,
                    capture_output=True, check=False, timeout=10,
                )
                self.assertEqual(result.returncode, status, result.stderr)
                return result.stdout.strip()

            for role in review.ROLES:
                run("enroll", role, "participant-" + role, "2099-01-01")
                self.assertEqual((folder / role / "private.key").stat().st_mode & 0o077, 0)
            run("enroll", "a", "replacement", "2099-01-01", status=1)
            (folder / "geometry.json").write_text(json.dumps(self.limits_report()))
            roster = (
                "--a", "a/public.json", "--b", "b/public.json", "--adjudicator", "adjudicator/public.json",
            )
            (folder / "archive.json").write_text(json.dumps(self.limits_report() | {"archive_sha256": "0" * 64}))
            run("prepare-limits", "archive.json", "batch", *roster, status=2)
            self.assertFalse((folder / "batch").exists())
            anchor = run("prepare-limits", "geometry.json", "batch", *roster)
            packet = "batch/packet.json"
            public = (folder / packet).read_text()
            for private in ("participant-", "prediction", "geometry", "eligible", "blocked"):
                self.assertNotIn(private, public)
            damaged = json.loads(public)
            damaged["cases"][0]["drawing"]["vertices"][1][0] = 999
            (folder / "damaged.json").write_text(json.dumps(damaged))
            fits = "eligible\nAll three spans fit.\n\n\n"
            too_large = "blocked\nAn axis is longer than the available space.\n\n\n"
            run("vote", "damaged.json", "a", "a.json", answers=fits + too_large, status=1)
            for field in ("token", "as_of"):
                damaged = json.loads(public)
                target = damaged if field == "as_of" else damaged["cases"][0]
                target[field] = "eligible"
                (folder / "damaged.json").write_text(json.dumps(damaged))
                run("vote", "damaged.json", "a", "a.json", answers=fits + too_large, status=1)
            prompts = run("vote", packet, "a", "a.json", answers="unsure\n" + fits + too_large)
            self.assertIn("Use one of the listed decisions", prompts)
            run("vote", packet, "b", "b.json", answers=too_large + too_large)
            score = ("score", "batch/frozen.json", "a.json", "b.json")
            pending = json.loads(run(*score, "--expected-sha256", anchor, status=1))
            self.assertEqual(pending["total"]["missing"], 1)
            for role in review.REVIEWERS:
                signed = json.loads((folder / (role + ".json")).read_text())
                (folder / (role + "-partial.json")).write_text(json.dumps(signed[1:]))
            run("disputes", packet, "a-partial.json", "b-partial.json", status=1)
            disputed = run("disputes", packet, "a.json", "b.json")
            self.assertEqual(len(json.loads(disputed)), 2)
            self.assertNotIn("prediction", disputed)
            (folder / "disputes.json").write_text(disputed)
            changed = json.loads(disputed)
            changed[0]["label"]["reasoning"] = "Changed after signing"
            (folder / "altered.json").write_text(json.dumps(changed))
            run("vote", packet, "adjudicator", "third.json", "--disputes", "altered.json", answers=fits, status=1)
            run("vote", packet, "adjudicator", "third.json", answers=fits, status=1)
            run("vote", packet, "a", "third.json", "--disputes", "disputes.json", answers=fits, status=1)
            all_votes = review.read_ballots([folder / "a.json", folder / "b.json"])
            (folder / "all.json").write_text(json.dumps(all_votes))
            run("vote", packet, "adjudicator", "third.json", "--disputes", "all.json", answers=fits, status=1)
            prompts = run("vote", packet, "adjudicator", "third.json", "--disputes", "disputes.json", answers=fits)
            self.assertNotIn("Drawing 2", prompts)
            result = json.loads(run(*score, "third.json", "--expected-sha256", anchor))
            self.assertEqual(result["total"]["adjudicated"], 1)
            self.assertEqual(result["total"]["correct"], 2)
            self.assertFalse(result["independent_human_review_verified"])
            self.assertFalse(result["qualified"])

    def test_tampering_duplicate_replay_and_case_swaps(self):
        ballots = self.pair(0, "eligible")
        with self.assertRaises(ValueError):
            self.score(ballots + ballots)
        tampered = copy.deepcopy(ballots)
        tampered[0]["label"]["decision"] = "blocked"
        with self.assertRaises(ValueError):
            self.score(tampered)
        self.frozen["run"]["cases"][0]["prediction"] = "blocked"
        with self.assertRaises(ValueError):
            self.score(ballots)
        self.frozen = review.prepare(self.example)
        self.anchor = review.digest(self.frozen)
        with self.assertRaises(ValueError):
            self.score(ballots)


class DimensionalHandoffTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name)
        self.coordinator = self.work / "coordinator"

    def resume(self, role, answers="", *, status=0, folder=None):
        result = subprocess.run(
            [sys.executable, str(Path(review.__file__).with_name("dimensional_review.py")), role, folder or role],
            cwd=self.work, input=answers, text=True, capture_output=True, check=False, timeout=60,
        )
        self.assertEqual(result.returncode, status, result.stderr)
        return result.stdout + result.stderr

    def transfer(self, sender, recipient, name):
        payload = (self.work / sender / "send" / name).read_bytes()
        (self.work / recipient / "receive" / name).write_bytes(payload)
        return payload

    def begin(self):
        self.assertIn("a.json", self.resume("coordinator"))
        for role in review.ROLES:
            name = role + ".json"
            self.assertIn(name, self.resume(role, f"alias-{role}\n2099-01-01\n"))
            self.assertEqual([p.name for p in (self.work / role / "send").iterdir()], [name])
            public = self.transfer(role, "coordinator", name)
            self.assertEqual(set(json.loads(public)), set(review.Reviewer.model_fields))
        created = self.resume("coordinator")
        frozen = (self.coordinator / "frozen.json").read_bytes()
        anchor = hashlib.sha256(frozen).hexdigest()
        self.assertIn(anchor, created)
        self.assertNotIn(anchor, self.resume("coordinator"))
        self.assertEqual((self.coordinator / "frozen.json").read_bytes(), frozen)
        return anchor

    def test_repeat_one_command_across_separate_sessions(self):
        anchor = self.begin()
        fits = "eligible\nعينة\n\n\n"
        over = "blocked\nサイズを確認\n\n\n"
        for role in review.REVIEWERS:
            packet = self.transfer("coordinator", role, "packet.json")
            for secret in (b"alias-", b"prediction", b"geometry", b"blocked", b"eligible"):
                self.assertNotIn(secret, packet)
            name = role + "-signed.json"
            self.resume(role, "eligible\n", status=2)
            self.assertFalse((self.work / role / "send" / name).exists())
            answers = (fits if role == "a" else over) + over
            self.assertIn(name, self.resume(role, answers))
            original = self.transfer(role, "coordinator", name)
            self.assertIn(name, self.resume(role))
            self.assertEqual((self.work / role / "send" / name).read_bytes(), original)
        returned = self.coordinator / "receive/b-signed.json"
        original = returned.read_bytes()
        returned.write_bytes((self.coordinator / "receive/a-signed.json").read_bytes())
        self.assertIn("b-signed.json", self.resume("coordinator", status=2))
        self.assertFalse((self.coordinator / "send/disputes.json").exists())
        returned.write_bytes(original)
        self.assertIn("resolution.json", self.resume("coordinator"))
        self.assertFalse((self.coordinator / "result.json").exists())
        self.transfer("coordinator", "adjudicator", "packet.json")
        pairs = self.transfer("coordinator", "adjudicator", "disputes.json")
        self.assertEqual(len(json.loads(pairs)), 2)
        prompts = self.resume("adjudicator", fits)
        self.assertIn("Reviewer A chose eligible", prompts)
        self.assertIn("عينة", prompts)
        self.assertNotIn("Drawing 2", prompts)
        self.transfer("adjudicator", "coordinator", "resolution.json")
        self.resume("coordinator", "0" * 64 + "\n", status=2)
        self.assertFalse((self.coordinator / "result.json").exists())
        self.assertIn("fixture_pass", self.resume("coordinator", anchor + "\n"))
        result = json.loads((self.coordinator / "result.json").read_bytes())
        self.assertEqual(result["frozen_sha256"], anchor)
        self.assertEqual(result["total"]["adjudicated"], 1)
        self.assertFalse(result["qualified"])
        self.assertFalse(result["independent_human_review_verified"])

    def test_agreement_with_uncertainty_stays_on_hold_and_retains_exact_records(self):
        anchor = self.begin()
        for role in review.REVIEWERS:
            self.transfer("coordinator", role, "packet.json")
            note = "uncertain" if role == "b" else ""
            self.resume(role, f"eligible\nChecked dimensions\n{note}\n\nblocked\nChecked dimensions\n\n\n")
            self.transfer(role, "coordinator", role + "-signed.json")
        record = self.coordinator / "frozen.json"
        original = record.read_bytes()
        record.write_bytes(original + b" ")
        self.resume("coordinator", anchor + "\n", status=2)
        self.assertFalse((self.coordinator / "result.json").exists())
        record.write_bytes(original)
        outcome = self.resume("coordinator", anchor + "\n", status=1)
        self.assertIn("hold", outcome)
        self.assertIn("Uncertain drawings 1", outcome)
        self.assertFalse((self.coordinator / "send/disputes.json").exists())
        report = json.loads((self.coordinator / "result.json").read_bytes())
        self.assertEqual(report["total"]["correct"], 2)
        self.assertEqual(report["total"]["uncertain"], 1)
        self.assertFalse(report["qualified"])

    def test_reject_shared_folders_role_switches_and_stale_handoffs(self):
        self.resume("a", "oak\n2099-01-01\n")
        self.resume("b", folder="a", status=2)
        self.resume("coordinator", folder="a", status=2)
        self.resume("b", folder=".", status=2)
        (self.work / "a").chmod(0o755)
        self.resume("a", status=2)
        (self.work / "a").chmod(0o700)
        (self.work / "a/mine/private.key").chmod(0o644)
        self.resume("a", status=2)
        (self.work / "a/mine/private.key").chmod(0o600)
        (self.work / "a/send/a.json").write_bytes(b"changed")
        self.resume("a", status=2)
        self.assertEqual((self.work / "a/send/a.json").read_bytes(), b"changed")
