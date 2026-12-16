"""Drive the buyer handoff through a real file set and three temporary signers."""

import html
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import acceptance
import release_policy as policy


class IntakeTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)
        self.files = self.base / "redacted"
        self.files.mkdir()
        self.bundle = self.base / "candidate"
        start = datetime.now(UTC) - timedelta(minutes=5)
        end = start + timedelta(days=4)
        self.draft = acceptance.blank()
        self.request = {key: f"test-{key}" for key in policy.SCOPE}
        self.request.update(starts_at=start.isoformat(), ends_at=end.isoformat(), release="a" * 40)
        self.draft["scope"].update(self.request)
        for index, (key, row) in enumerate(self.draft["evidence"].items()):
            row.update(
                owner="test-review",
                limitations="Test only",
                environment="test-environment",
                kind="provider" if index % 2 else "measured",
                observed=start.isoformat(),
                renew=(end - timedelta(hours=index)).isoformat(),
                file=f"{key}.txt",
            )
            (self.files / row["file"]).write_text(f"Unit test {key}\n")
        self.private = {role: Ed25519PrivateKey.generate() for role in policy.ROLES}
        self.pins = {
            role: {"reviewer": f"Test {role}", "public_key": k.public_key().public_bytes_raw().hex()}
            for role, k in self.private.items()
        }

    def save(self, name, value):
        path = self.base / name
        path.write_text(json.dumps(value))
        return path

    def run_cli(self, module, *args, expect=0):
        cmd = [sys.executable, module.__file__, *map(str, args)]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, expect, proc.stdout + proc.stderr)
        self.assertNotIn("Traceback", proc.stderr)
        return json.loads(proc.stdout)

    def prepare(self, expect=0):
        result = self.run_cli(
            acceptance,
            "prepare",
            self.save("draft", self.draft),
            self.files,
            self.bundle,
            "--request",
            self.save("request", self.request),
            "--trust",
            self.save("pins", self.pins),
            expect=expect,
        )
        self.assertEqual(result["decision"], "hold")
        return result

    def test_worksheet_never_enters_approval(self):
        self.assertEqual(set(acceptance.blank()["scope"]), set(policy.SCOPE))
        self.assertEqual(set(acceptance.blank()["evidence"]), set(policy.REQUIRED))
        self.assertEqual(acceptance.blank()["scope"]["cost_scope"], "unpriced")
        for fresh in [True, False]:
            output = self.base / ("new.html" if fresh else "resume.html")
            self.draft["scope"]["tenant"] = "</template><strong>Review</strong>"
            args = [] if fresh else ["--resume", self.save("draft", self.draft)]
            report = self.run_cli(acceptance, "worksheet", output, *args)
            self.assertEqual(report["decision"], "hold")
            self.assertNotIn("<strong>Review</strong>", output.read_text())
            self.assertEqual(os.stat(output).st_mode & 0o077, 0)
            self.run_cli(acceptance, "worksheet", output, expect=1)

    def test_each_evidence_request_stays_separate_from_new_and_resumed_answers(self):
        for name, draft in [("new", acceptance.blank()), ("resumed", self.draft)]:
            with self.subTest(name=name):
                output = self.base / f"{name}.html"
                args = [] if name == "new" else ["--resume", self.save("draft", draft)]
                self.assertEqual(self.run_cli(acceptance, "worksheet", output, *args)["decision"], "hold")
                raw = output.read_text().split('<template id="form-data">')[1].split("</template>")[0]
                data = json.loads(html.unescape(raw))
                self.assertEqual(data["draft"], draft)
                requests = data.get("guidance", {})
                self.assertEqual(set(requests), set(policy.REQUIRED))
                self.assertEqual(len(set(requests.values())), len(policy.REQUIRED))
                for key, request in requests.items():
                    self.assertRegex(request, r"^Ask .+ for .+\.$", key)
                    self.assertNotIn(request, json.dumps(draft, ensure_ascii=False))

    def test_generate_sign_and_reassess_against_independent_request(self):
        self.assertEqual(self.prepare()["pending"], list(policy.ROLES))
        packet = policy.load(self.bundle / "packet.json")
        signatures = {}
        for role, key in self.private.items():
            msg = (self.bundle / "messages" / f"{role}.json").read_bytes()
            self.assertEqual(msg, policy.message(packet, role, self.pins[role]["reviewer"]))
            signatures[role] = key.sign(msg).hex()

        def assess(code):
            return self.run_cli(
                policy,
                "assess",
                "--packet",
                self.bundle / "packet.json",
                "--signatures",
                self.save("signatures", signatures),
                "--request",
                self.save("request", self.request),
                "--objects",
                self.bundle / "objects",
                "--trust",
                self.base / "pins",
                expect=code,
            )

        result = assess(0)
        self.assertEqual(result["decision"], "eligible")
        self.assertEqual(result["renew_at"], self.draft["evidence"][policy.REQUIRED[-1]]["renew"])
        self.prepare(1)  # A rerun cannot change the packet underneath a reviewer.
        self.request["regions"] = "different"
        self.assertEqual(assess(1)["decision"], "hold")
        self.request["regions"] = "test-regions"
        del signatures["founder"]
        self.assertIn("approval:founder", assess(1)["issues"])

    def test_no_signature_material_for_unknown_scope_or_open_exceptions(self):
        self.draft["scope"]["tenant"] = "Some other party"
        self.draft["scope"]["cost_scope"] = "unpriced"
        self.draft["exceptions"] = [{"owner": "Reviewer", "action": "Confirm retention"}]
        issues = self.prepare(1)["issues"]
        for field in ("request:tenant", "scope:cost_scope", "exceptions"):
            self.assertIn(field, issues)
        self.assertFalse(self.bundle.exists())

    def test_detect_missing_files_rehearsals_and_expiry_together(self):
        (self.files / "S01.txt").unlink()
        (self.files / "S02.txt").write_text('{"environment":"disposable loopback"}')
        (self.files / "S03.txt").write_text(" ")
        self.draft["evidence"]["S04"]["kind"] = "planned"
        self.draft["evidence"]["S05"]["renew"] = self.request["starts_at"]
        self.draft["evidence"]["S06"]["environment"] = "different"
        self.draft["evidence"]["S07"]["observed"] = "not a date"
        self.draft["evidence"]["S08"]["file"] = "../pins"
        (self.files / "S09.txt").unlink()
        (self.files / "S09.txt").symlink_to(self.files / "S10.txt")
        self.pins["founder"] = self.pins["buyer_security"]
        issues = self.prepare(1)["issues"]
        for i in range(1, 10):
            self.assertIn(f"evidence:S{i:02d}", issues)
        self.assertTrue(any(issue.startswith("independence:") for issue in issues))
        self.assertFalse(self.bundle.exists())

    def test_own_worksheet_and_price_practice_cannot_back_a_provider_claim(self):
        acceptance.worksheet(self.draft, self.base / "form")
        price = Path(acceptance.__file__).with_name("price_study.html")
        (self.files / "S01.txt").write_bytes((self.base / "form").read_bytes())
        (self.files / "S02.txt").write_bytes(price.read_bytes())
        (self.files / "S03.txt").write_text('{"checks": [], "errors": [], "network": []}')
        issues = self.prepare(1)["issues"]
        self.assertEqual(issues, ["evidence:S01", "evidence:S02", "evidence:S03"])
        self.assertFalse(self.bundle.exists())

    def test_a_parser_error_does_not_hide_other_missing_proofs(self):
        self.draft["evidence"]["S01"]["observed"] = "unknown"
        self.draft["evidence"]["S08"]["renew"] = ""
        (self.files / "S11.txt").unlink()
        self.assertEqual(self.prepare(1)["issues"], ["evidence:S01", "evidence:S08", "evidence:S11"])
        self.assertFalse(self.bundle.exists())

    def test_local_images_and_uploads_cannot_enter_a_frozen_review(self):
        build = {"claim": "CI_BUILD_PROOF", "source_sha": self.request["release"],
                 "backend_local_image_id": "sha256:" + "b" * 64, "frontend_local_image_id": "sha256:" + "c" * 64}
        upload = {"schema": "0076_test", "revision": self.request["release"], "manifest_sha256": "d" * 64,
                  "cases": [{"case": "warm-box", "status": 200}], "qualified_estimates": 0}
        (self.files / "image_digests.txt").write_text(json.dumps(build))
        (self.files / "build_provenance.txt").write_text(json.dumps({"build_manifest": build}))
        (self.files / "S07.txt").write_text(json.dumps(upload))
        self.assertEqual(
            self.prepare(1)["issues"], ["evidence:S07", "evidence:build_provenance", "evidence:image_digests"]
        )
        self.assertFalse(self.bundle.exists())

    def test_invalid_time_ranges_have_actionable_scope_issues(self):
        for field in ("starts_at", "ends_at"):
            self.draft["scope"][field] = "yesterday"
            report = self.prepare(1)
            self.assertIn("scope:" + field, report["issues"])
            self.draft["scope"][field] = self.request[field]
        self.draft["scope"]["policy_revision"] = ""
        self.draft["scope"]["fallback_owner"] = self.draft["scope"]["support_owner"]
        self.draft["scope"]["release"] = "local"
        report = self.prepare(1)
        for name in ("policy_revision", "fallback_owner", "release"):
            self.assertIn("scope:" + name, report["issues"])

    def test_only_declared_draft_data_is_accepted(self):
        for key in ("trust", "signatures", "decisions", "guidance"):
            self.draft[key] = {"fake": True}
            self.assertEqual(self.prepare(1)["issues"], ["invalid_draft"])
            del self.draft[key]
        self.draft["scope"]["tenant"] = True
        self.assertEqual(self.prepare(1)["issues"], ["invalid_draft"])
        self.assertFalse(self.bundle.exists())
