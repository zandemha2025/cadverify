"""Confusion, evidence and misuse checks, with new disposable signer keys per test."""

import copy
import json
import unittest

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
        self.assertFalse(result["qualified"])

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
