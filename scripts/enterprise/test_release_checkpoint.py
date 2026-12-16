"""Exercise the private checkpoint boundary without starting PostgreSQL."""
import json
import subprocess
import tempfile
import time
import unittest
from hashlib import sha256
from pathlib import Path
from unittest.mock import Mock, patch

import release_checkpoint as cp
import release_quiescence as quiescence
from release_identity import WORKER_SCHEMA


class DrainTests(unittest.TestCase):
    def setUp(self):
        self.queue = Mock()
        self.queue.info.return_value = {"role": "master"}
        self.queue.zcard.return_value = 0
        self.stamp = str(time.time_ns() // 1_000_000)
        self.row = [WORKER_SCHEMA, self.stamp, *(["0"] * len(quiescence.PENDING))]
        self.counts = dict.fromkeys(quiescence.COUNTS, 0)

    def test_counts_only_after_read_only_sample_between_queue_checks(self):
        events = []

        def depth(key):
            events.append(key)
            return 0

        def sql(statement):
            events.append("postgres")
            self.assertIn(quiescence.SQL, statement)
            self.assertIn("READ ONLY", statement)
            for name, value in quiescence.DB_SETTINGS.items():
                self.assertIn(f"SET LOCAL {name} = '{value}';", statement)
            return "|".join(self.row)

        self.queue.zcard.side_effect = depth
        receipt = cp.assert_drained(sql, self.queue)
        self.assertEqual(events, [quiescence.QUEUE, "postgres", quiescence.QUEUE])
        self.assertEqual(receipt, self.counts)
        self.assertTrue(cp.confirmed_drained(receipt))

    def test_each_busy_source_and_queue_change_stops_checkpoint(self):
        for offset, name in enumerate(quiescence.PENDING, 2):
            row = self.row.copy()
            row[offset] = "1"
            with self.subTest(name=name), self.assertRaises(ValueError):
                cp.assert_drained(lambda _: "|".join(row), self.queue)
        for depths in ((0, 1), (1, 0), (False, 0), (0, 0.0)):
            self.queue.zcard.side_effect = depths
            with self.subTest(depths=depths), self.assertRaises(ValueError):
                cp.assert_drained(lambda _: "|".join(self.row), self.queue)

    def test_unverified_sample_never_counts_as_idle(self):
        row = "|".join(self.row)
        for bad in (None, "", row + "|0", row[:-2], row + "\n" + row, row[:-1] + "0.0",
                    row.replace(WORKER_SCHEMA, "0065_draft_editor"), row.replace(self.stamp, "1")):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                cp.assert_drained(lambda _: bad, self.queue)
        self.queue.info.return_value = {"role": "slave"}
        with self.assertRaises(ValueError):
            cp.assert_drained(lambda _: row, self.queue)

    def test_probe_failure_hides_private_diagnostics(self):
        sql = Mock(side_effect=RuntimeError("private connection details"))
        with self.assertRaisesRegex(ValueError, "^Private workload sample unavailable$"):
            cp.assert_drained(sql, self.queue)

    def test_replay_requires_every_count_without_metadata_or_coercions(self):
        for name in quiescence.COUNTS:
            for bad in (False, "0", 0.0, None, -1, 1):
                self.assertFalse(cp.confirmed_drained({**self.counts, name: bad}))
            self.assertFalse(cp.confirmed_drained({k: v for k, v in self.counts.items() if k != name}))
        self.assertFalse(cp.confirmed_drained(None))
        self.assertFalse(cp.confirmed_drained({**self.counts, "schema": WORKER_SCHEMA}))


class CheckpointTests(unittest.TestCase):
    def lab(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="sc-recovery-", dir="/tmp")))
        (root / "pg").mkdir()
        (root / "pg/PG_VERSION").write_text("16")
        return root, dict(TENANT_RECOVERY_LAB=str(root), PATH="/usr/bin", OBJECT_STORE_BACKEND="local",
                          DATABASE_URL=f"postgresql://drill@localhost/pilot?host={root}",
                          OBJECT_STORE_LOCAL_ROOT=str(root / "objects"), SOURCE_ARTIFACT_BLOB_DIR=str(root / "sources"))

    def setUp(self):
        self.base, self.env = self.lab()
        self.target, self.fresh = self.lab()
        self.data = b"synthetic source"
        self.source = Path("objects/source-artifacts/pilot") / sha256(self.data).hexdigest() / "source.stl"
        for name in [self.source, Path("objects/batch/委託品 1.stl"), Path("sources/older/a file")]:
            path = self.base / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(self.data)
        self.sql = self.enterContext(patch.object(cp, "_sql", side_effect=self.query))
        self.run = self.enterContext(patch.object(cp, "_run", side_effect=self.tool))
        self.schema = WORKER_SCHEMA
        self.marker = None
        self.marker_count = 1
        self.same_server = False
        self.occupied = False
        self.records = "pilot|" + sha256(self.data).hexdigest() + "|.stl"

    def query(self, root, env, statement):
        if "pg_control_system" in statement:
            return "1001" if root == self.base or self.same_server else "1002"
        if "pg_class" in statement:
            return "1" if self.occupied else "0"
        if "FROM public.analyses" in statement:
            return self.records if "filename" in statement else self.records.replace("|.stl", "")
        if "CREATE TABLE" in statement:
            self.marker = statement.split("VALUES ('")[1].split("'")[0]
            return ""
        if "s11_checkpoint" in statement:
            return f"{self.marker_count}|{self.marker}"
        if "alembic_version" in statement:
            return self.schema
        self.fail("Unexpected query")

    def tool(self, root, env, name, *args, **kwargs):
        if name == "pg_dump":
            self.assertEqual(root, self.base)
            self.assertIsNotNone(self.marker)
            Path(args[args.index("--file") + 1]).write_bytes(b"synthetic dump")
        elif name == "pg_restore":
            self.assertEqual(root, self.target)
            self.assertIn("--exit-on-error", args)
        else:
            self.fail("Unexpected database tool")

    def test_only_counts_and_digests_leave_the_lab(self):
        point = cp.checkpoint(self.base, self.env)
        (self.base / "objects/late").write_bytes(b"after backup")
        receipt = cp.restore(point, self.target, self.fresh)
        self.assertTrue(cp.verified(receipt))
        self.assertEqual((receipt["files"], receipt["sources"]), (3, 1))
        self.assertEqual((self.target / self.source).read_bytes(), self.data)
        self.assertEqual((self.target / "sources/older/a file").read_bytes(), self.data)
        self.assertFalse((self.target / "objects/late").exists())
        for private in (str(self.base), self.marker, "source.stl", "synthetic", "older"):
            self.assertNotIn(private, json.dumps(receipt))
        for change in ({"extra": "x"}, {"files": True}, {"sources": 0}, {"sources": 4},
                       {"schema": "0065_draft_editor"}, {"dump_sha256": "x"}, {"files_sha256": None}):
            self.assertFalse(cp.verified({**receipt, **change}))
        self.assertFalse(cp.verified(None))

    def test_no_external_target_or_reused_cluster(self):
        for fields in ({"DATABASE_URL": "postgresql://localhost/pilot"}, {"TENANT_RECOVERY_LAB": str(self.target)},
                       {"OBJECT_STORE_LOCAL_ROOT": "/tmp"}, {"OBJECT_STORE_BACKEND": "s3"}):
            with self.assertRaises(ValueError):
                cp.checkpoint(self.base, {**self.env, **fields})
        self.run.assert_not_called()
        self.sql.assert_not_called()
        point = cp.checkpoint(self.base, self.env)
        with self.assertRaises(ValueError):
            cp.restore(point, self.base, self.env)
        self.same_server = True
        with self.assertRaises(ValueError):
            cp.restore(point, self.target, self.fresh)
        self.same_server, self.occupied = False, True
        with self.assertRaises(ValueError):
            cp.restore(point, self.target, self.fresh)
        self.run.assert_called_once()

    def test_invalid_source_byte_or_symlink_stops_backup(self):
        link = self.base / "objects/unexpected"
        link.symlink_to(self.base / self.source)
        with self.assertRaises(ValueError):
            cp.checkpoint(self.base, self.env)
        link.unlink()
        (self.base / self.source).write_bytes(b"different")
        with self.assertRaises(ValueError):
            cp.checkpoint(self.base, self.env)
        self.run.assert_not_called()

    def test_corrupt_dump_or_snapshot_stops_restore(self):
        point = cp.checkpoint(self.base, self.env)
        for path in (point.directory / self.source, point.directory / "pilot.dump"):
            data = path.read_bytes()
            path.write_bytes(b"different")
            with self.assertRaises(ValueError):
                cp.restore(point, self.target, self.fresh)
            path.write_bytes(data)
        self.run.assert_called_once()

    def test_missing_source_for_one_of_two_records_stops_the_drill(self):
        self.records += "\npilot|" + "a" * 64 + "|.stl"
        with self.assertRaises(ValueError):
            cp.checkpoint(self.base, self.env)
        self.run.assert_not_called()

    def test_renamed_or_misplaced_source_does_not_count(self):
        exact = self.base / self.source
        nested = self.base / "objects/source-artifacts/unused" / Path(*self.source.parts[2:])
        for wrong in (nested, exact.with_suffix(".step")):
            wrong.parent.mkdir(parents=True, exist_ok=True)
            exact.rename(wrong)
            with self.assertRaises(ValueError):
                cp.checkpoint(self.base, self.env)
            wrong.rename(exact)
        self.run.assert_not_called()

    def test_default_path_cannot_replace_the_configured_store(self):
        fallback = self.base / "sources" / Path(*self.source.parts[2:])
        fallback.parent.mkdir(parents=True)
        (self.base / self.source).rename(fallback)
        with self.assertRaises(ValueError):
            cp.checkpoint(self.base, self.env)
        self.run.assert_not_called()

    def test_unused_copy_is_restored_but_cannot_supply_a_second_record(self):
        fallback = self.base / "sources/other" / self.source.parent.name / "source.stl"
        fallback.parent.mkdir(parents=True)
        fallback.write_bytes(self.data)
        self.records += "\nother|" + sha256(self.data).hexdigest() + "|.stl"
        with self.assertRaises(ValueError):
            cp.checkpoint(self.base, self.env)
        self.run.assert_not_called()
        self.records = self.records.splitlines()[0]
        point = cp.checkpoint(self.base, self.env)
        summary = cp.restore(point, self.target, self.fresh)
        self.assertEqual((summary["files"], summary["sources"]), (4, 1))
        self.assertEqual((self.target / fallback.relative_to(self.base)).read_bytes(), self.data)

    def test_late_files_are_bound_to_one_store_and_their_actual_bytes(self):
        shared = {sha256(self.data).hexdigest()}
        (self.target / self.source).parent.mkdir(parents=True)
        (self.target / self.source).write_bytes(self.data)
        added = b"new in restored store"
        restored = shared | {sha256(added).hexdigest()}
        relative = self.source.parent.parent / sha256(added).hexdigest() / "source.stl"
        (self.target / relative).parent.mkdir()
        (self.target / relative).write_bytes(added)
        cp.require_originals(self.base, "pilot", shared)
        cp.require_originals(self.target, "pilot", restored)
        for root, owner, expected in ((self.base, "pilot", restored), (self.target, "pilot", shared),
                                      (self.target, "other", restored)):
            with self.subTest(expected=expected), self.assertRaises(ValueError):
                cp.require_originals(root, owner, expected)
        (self.target / relative).write_bytes(self.data)
        with self.assertRaises(ValueError):
            cp.require_originals(self.target, "pilot", restored)

    def test_ambiguous_marker_stops_before_dump(self):
        self.marker_count = 2
        with self.assertRaises(ValueError):
            cp.checkpoint(self.base, self.env)
        self.run.assert_not_called()

    def test_restore_rejects_changed_marker_and_schema(self):
        point = cp.checkpoint(self.base, self.env)
        self.marker = "0" * 64
        with self.assertRaises(ValueError):
            cp.restore(point, self.target, self.fresh)
        self.target, self.fresh = self.lab()
        self.marker = point.marker
        self.schema = "0071_workload"
        with self.assertRaises(ValueError):
            cp.restore(point, self.target, self.fresh)


class ConnectionTests(unittest.TestCase):
    @patch("release_checkpoint.subprocess.run")
    def test_tools_use_only_the_lab_socket_and_never_echo_output(self, run):
        run.return_value = subprocess.CompletedProcess([], 1, stdout="private", stderr="private")
        root = Path("/tmp/sc-recovery-test")
        env = {"PATH": "/usr/bin", "PGSERVICE": "private", "PGHOST": "private"}
        with self.assertRaisesRegex(ValueError, "^psql failed in the private release drill$"):
            cp._sql(root, env, "private")
        args, kwargs = run.call_args
        self.assertEqual(args[0][:7], ["psql", "-h", str(root), "-U", "drill", "-d", "pilot"])
        self.assertNotIn("private", args[0])
        self.assertEqual(kwargs["input"], "private")
        self.assertEqual(kwargs["env"], {"PATH": "/usr/bin", "LC_ALL": "C"})
        self.assertEqual((kwargs["stdout"], kwargs["stderr"]), (subprocess.PIPE, subprocess.DEVNULL))


if __name__ == "__main__":
    unittest.main()
