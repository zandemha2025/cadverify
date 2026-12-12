"""Negative controls for the release gate and acceptance evidence."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import release_policy as policy

END = datetime(2030, 1, 31, tzinfo=timezone.utc)
SHA = "a" * 40


class ReleaseTests(unittest.TestCase):
    def test_versions_must_be_exact_and_healthy(self):
        levels = dict(web=SHA, api=SHA, worker=SHA, schema="0071_workload", healthy=True)
        self.assertTrue(policy.release_ready(levels, SHA, "0071_workload"))
        for key, value in (("api", "unknown"), ("worker", SHA[:7]), ("web", "b"*40),
                           ("schema", "0070_tenant_controls"), ("healthy", False)):
            self.assertFalse(policy.release_ready({**levels, key: value}, SHA, "0071_workload"))
        self.assertFalse(policy.release_ready(dict.fromkeys(levels, "unknown"), "unknown", "unknown"))
        self.assertFalse(policy.release_ready(levels, None, None))

    def test_complete_thirty_days_and_missing_minutes(self):
        sample = dict(file_class="STEP", outcome="completed", queue_ms=5, duration_ms=900)
        records = [{**sample, "minute": (END - timedelta(minutes=i)).isoformat()} for i in range(1, 43201)]
        records[0].update(duration_ms=1001)
        records[1].update(outcome="failed")
        result = policy.window(records[:-214], END, 1000)
        self.assertEqual((result["bad"], result["unknown"], result["budget_minutes"]), (216, 214, 216))
        self.assertTrue(result["within_budget"])
        self.assertFalse(result["complete"])
        self.assertIsNone(result["availability_fraction"])
        self.assertEqual(result["by_class"]["STEP"]["completed"], 42985)
        self.assertFalse(policy.window(records[:-215], END, 1000)["within_budget"])
        self.assertEqual(policy.window(records, END, 1000)["availability_fraction"], 43198 / 43200)
        self.assertEqual(policy.window([records[3], records[3]], END, 1000)["good"], 0)
        self.assertEqual(policy.window([], END, 1000)["bad"], 43200)


class AcceptanceTests(unittest.TestCase):
    def setUp(self):
        self.private = {name: Ed25519PrivateKey.generate() for name in policy.ROLES}
        self.pins = {name: (f"{name}-reviewer", key.public_key()) for name, key in self.private.items()}
        self.scope = {name: "synthetic-" + name for name in policy.SCOPE}
        self.scope.update(release=SHA, starts_at=(END - timedelta(days=1)).isoformat(),
                          ends_at=(END + timedelta(days=1)).isoformat())
        self.records = {policy.digest(name.encode()): name.encode() for name in policy.REQUIRED}
        self.packet = {"scope": self.scope, "exceptions": [], "evidence": {
            name: {"digest": policy.digest(name.encode()), "kind": "measured", "owner": "lab-owner",
                   "limitations": "fixture only", "environment": self.scope["environment"],
                   "observed": self.scope["starts_at"], "renew": self.scope["ends_at"]}
            for name in policy.REQUIRED}}

    def evaluate(self, packet=None, *, approvals=None, request=None, now=END):
        content = packet or self.packet
        if approvals is None:
            approvals = {role: key.sign(policy.message(content, role, self.pins[role][0])).hex()
                         for role, key in self.private.items()}
        return policy.assess(content, request or self.scope, approvals, self.pins, self.records, now)

    def test_holds_on_expiry_unsigned_changes_and_wrong_scope(self):
        self.assertEqual(self.evaluate()["decision"], "eligible")
        self.assertEqual(self.evaluate(approvals={})["decision"], "hold")
        for key in policy.SCOPE:
            self.assertEqual(self.evaluate(request={**self.scope, key: "changed"})["decision"], "hold", key)
        for changed in ({"kind": "simulation"}, {"kind": "planned"}, {"owner": ""},
                        {"environment": "somewhere"}, {"renew": END.isoformat()}, {"digest": "1"*64}):
            copy = deepcopy(self.packet)
            copy["evidence"]["S04"].update(changed)
            self.assertEqual(self.evaluate(copy)["decision"], "hold")
        self.assertEqual(self.evaluate(now=END + timedelta(days=1))["decision"], "hold")
        self.assertEqual(self.evaluate({**self.packet, "exceptions": ["open"]})["decision"], "hold")
        self.packet["evidence"].pop("S02")
        self.assertEqual(self.evaluate()["decision"], "hold")

    def test_forgery_malformed_approval_and_same_reviewer(self):
        signatures = {role: key.sign(policy.message(self.packet, role, self.pins[role][0])).hex()
                      for role, key in self.private.items()}
        for broken in ("zz", "aa" * 64, signatures["founder"]):
            self.assertEqual(self.evaluate(approvals={**signatures, "counsel": broken})["decision"], "hold")
        self.pins["counsel"] = self.pins["founder"]
        self.private["counsel"] = self.private["founder"]
        self.assertEqual(self.evaluate()["decision"], "hold")

    def test_assess_cli_reads_real_bytes_and_rejects_a_changed_or_missing_object(self):
        now = datetime.now(timezone.utc)
        self.scope.update(starts_at=(now - timedelta(hours=1)).isoformat(),
                          ends_at=(now + timedelta(hours=1)).isoformat())
        for row in self.packet["evidence"].values():
            row.update(observed=self.scope["starts_at"], renew=self.scope["ends_at"])
        trust = {role: dict(reviewer=person, public_key=key.public_bytes_raw().hex())
                 for role, (person, key) in self.pins.items()}
        signatures = {role: key.sign(policy.message(self.packet, role, self.pins[role][0])).hex()
                      for role, key in self.private.items()}
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            cmd = [sys.executable, policy.__file__, "assess", "--objects", folder]
            for name, value in dict(packet=self.packet, request=self.scope, trust=trust, signatures=signatures).items():
                (root / name).write_text(json.dumps(value))
                cmd.extend(["--" + name, str(root / name)])
            for sha, content in self.records.items():
                (root / sha).write_bytes(content)

            def review():
                process = subprocess.run(cmd, capture_output=True, text=True)
                return process.returncode, json.loads(process.stdout)["decision"]

            self.assertEqual(review(), (0, "eligible"))
            changed = root / self.packet["evidence"]["S01"]["digest"]
            changed.write_bytes(b"modified")
            self.assertEqual(review(), (1, "hold"))
            changed.unlink()
            self.assertEqual(review(), (1, "hold"))
