"""Real file handoffs in disposable folders. No ScaleCAD install or credentials."""

import csv
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOL = Path(__file__).with_name("assemble_export.py")
MARKER = "ScaleCAD practice only"
HEADER = ["kind", "source_key", "revision", "event_time", "site_id", "part_id", "description"]
META = ["page", "expected_pages", "mapping_version"]


def save(path, rows, delimiter=",", bom=False):
    with path.open("w", encoding="utf-8-sig" if bom else "utf-8", newline="") as stream:
        csv.writer(stream, delimiter=delimiter).writerows(rows)


def read(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.reader(stream))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Handoff(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name) / "صفحات 大阪"
        self.folder.mkdir()
        self.control = self.folder / "controls.csv"
        self.manifest = self.folder / "page-hashes.csv"
        self.pages = [self.folder / f"page-{i}.csv" for i in (1, 2, 3)]
        self.records = [
            ["product", f"{i:06}", "0001", "2026-01-01T00:00:00Z", "A", f"{i:09}", 'قطعة "A", 大阪']
            for i in range(1, 4)
        ]
        self.setup_file()
        self.write_pages()

    def command(self, *args, input="", success=True):
        result = subprocess.run(
            [sys.executable, "-I", "-S", str(TOOL), *args, str(self.folder)],
            input=input,
            text=True,
            capture_output=True,
            timeout=10,
            check=False,
        )
        self.assertEqual(result.returncode, 0 if success else 2, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        return result.stdout + result.stderr

    def stop(self, phrase):
        self.assertIn(phrase.lower(), self.command(success=False).lower())
        self.assertFalse(list(self.folder.glob("review-*")))

    def setup_file(self, **overrides):
        controls = {
            "source": "sap",
            "cursor": "office-B",
            "as_of": "2026-01-02T00:00:00Z",
            "expected_pages": "3",
            "expected_rows": "3",
            "mapping_version": "v3",
            "delimiter": "comma",
            "allowed_sites": "A",
            "training": "no",
        }
        controls.update(overrides)
        save(self.control, [controls.keys(), controls.values()])

    def write_pages(self, numbered=True, delimiter=","):
        for i in (3, 1, 2):
            fields = HEADER + (META if numbered else [])
            cells = self.records[i - 1] + ([str(i), "3", "v3"] if numbered else [])
            save(self.pages[i - 1], [fields, cells], delimiter, bom=True)

    def hashes(self):
        save(
            self.manifest,
            [
                ["page", "file", "rows", "sha256"],
                *[[i, self.pages[i - 1].name, 1, sha(self.pages[i - 1])] for i in (3, 1, 2)],
            ],
        )

    def collect(self):
        self.command()
        [folder] = self.folder.glob("review-*")
        return folder, json.loads((folder / "receipt.json").read_text(encoding="utf-8"))

    def test_retains_exact_cells_and_original_pages_and_replays_without_overwriting(self):
        before = [sha(p) for p in self.pages]
        folder, receipt = self.collect()
        self.assertEqual([sha(p) for p in self.pages], before)
        self.assertEqual([p["sha256"] for p in receipt["pages"]], before)
        self.assertEqual(receipt["sha256"], sha(folder / "import.csv"))
        self.assertEqual(receipt["fields"]["expected_rows"], 3)
        self.assertFalse(receipt["fields"]["training"])
        self.assertFalse(receipt["compared_hashes"])
        self.assertEqual(read(folder / "import.csv")[1:], [read(p)[1] for p in self.pages])
        self.assertEqual(self.collect()[0], folder)
        (folder / "import.csv").write_bytes(b"changed")
        self.assertIn("modified", self.command(success=False).lower())
        self.assertEqual((folder / "import.csv").read_bytes(), b"changed")

    def test_missing_then_restored_third_page_and_wrong_hash(self):
        self.hashes()
        final = self.pages[-1]
        original = final.read_bytes()
        final.unlink()
        self.stop("page 3")
        final.write_bytes(original.replace(b"000003", b"009003"))
        self.stop("sha-256")
        final.write_bytes(original)
        folder, receipt = self.collect()
        self.assertTrue(receipt["compared_hashes"])
        self.assertEqual([p["page"] for p in receipt["pages"]], [1, 2, 3])
        self.assertEqual(read(folder / "import.csv")[-1][1], "000003")

    def test_file_number_and_declared_page_must_agree(self):
        a, b = [p.read_bytes() for p in self.pages[:2]]
        self.pages[0].write_bytes(b)
        self.pages[1].write_bytes(a)
        self.stop("page 1")

    def test_repeated_filename_number_and_relabelled_page_are_not_duplicates_to_ignore(self):
        extra = self.folder / "page-01.csv"
        extra.write_bytes(self.pages[0].read_bytes())
        self.stop("duplicate page")
        extra.unlink()
        fields, row = read(self.pages[0])
        row[-3] = "2"
        save(self.pages[1], [fields, row], bom=True)
        self.stop("repeats")

    def test_reordering_the_rows_does_not_hide_a_repeated_page(self):
        header, first = read(self.pages[0])
        second = first.copy()
        second[1] = "000004"
        save(self.pages[0], [header, first, second])
        first[-3] = second[-3] = "2"
        save(self.pages[1], [header, second, first])
        self.stop("repeats")

    def test_inconsistent_page_metadata_is_refused(self):
        header, row = read(self.pages[1])
        save(self.pages[1], [header + ["complete"], row + ["false"]])
        self.stop("header")
        for path in self.pages:
            header, row = read(path)
            if "complete" not in header:
                save(path, [header + ["complete"], row + ["true"]])
        self.stop("incomplete")

    def test_alternate_delimiters_and_utf8_are_recorded(self):
        self.setup_file(delimiter="semicolon")
        self.write_pages(delimiter=";")
        folder, receipt = self.collect()
        self.assertEqual(read(folder / "import.csv")[2][: len(HEADER)], self.records[1])
        self.assertEqual(receipt["input_sha256"]["controls.csv"], sha(self.control))
        self.assertEqual(receipt["source_delimiter"], "semicolon")

    def test_unnumbered_pages_need_external_hashes_then_receive_page_fields(self):
        self.write_pages(numbered=False)
        self.stop("page-hashes.csv")
        self.hashes()
        folder, receipt = self.collect()
        self.assertEqual(receipt["added_columns"], ["page", "expected_pages"])
        rows = read(folder / "import.csv")
        self.assertEqual(rows[0], HEADER + ["page", "expected_pages"])
        self.assertEqual(rows[1:], [row + [str(i), "3"] for i, row in enumerate(self.records, 1)])

    def test_bad_input_never_creates_an_output(self):
        for bad, message in [
            (b"\xff\xfe", "UTF-8"),
            (b"invalid\x00data", "null"),
            (b"wrong,columns\n1,2\n", "header"),
            (b"a,b\n1\n", "header"),
        ]:
            with self.subTest(message=message):
                self.pages[1].write_bytes(bad)
                self.stop(message)

    def test_conflicting_rows_mapping_scope_and_blank_records(self):
        fields, row = read(self.pages[1])
        for pos, replacement, message in [
            (-1, "v2", "mapping version"),
            (-2, "4", "page"),
            (4, "Elsewhere", "facility"),
            (1, "000001", "conflict"),
            (1, "", "source_key"),
        ]:
            broken = row.copy()
            broken[pos] = replacement
            save(self.pages[1], [fields, broken], bom=True)
            self.stop(message)
        save(self.pages[1], [fields, row, []], bom=True)
        self.stop("column")

    def test_control_totals_and_physical_limit(self):
        self.setup_file(expected_rows="4")
        self.stop("distinct")
        self.setup_file()
        fields, row = read(self.pages[1])
        save(self.pages[1], [fields] + [row] * 10000, bom=True)
        self.stop("10,000")

    def test_mapping_is_explicit_and_stays_with_the_handoff(self):
        for path in self.pages:
            fields, row = read(path)
            fields[1] = "Material"
            save(path, [fields, row])
        self.stop("source_key")
        mapping = self.folder / "mapping.csv"
        rows = [["mapping_version", "column", "field"]]
        rows.extend([["v3", name, "source_key" if name == "Material" else name] for name in fields])
        save(mapping, rows[:-1])
        self.stop("mapping")
        rows[1][0] = "v2"
        save(mapping, rows)
        self.stop("mapping version")
        rows[1][0] = "v3"
        save(mapping, rows)
        folder, receipt = self.collect()
        self.assertEqual(receipt["fields"]["mapping"]["Material"], "source_key")
        self.assertEqual(read(folder / "import.csv")[0], fields)

    def test_practice_marker_survives_user_label_and_reformatted_file(self):
        self.setup_file(delimiter="tab", training="no")
        for path in self.pages:
            header, row = read(path)
            save(path, [header + [MARKER], row + ["Yes"]], "\t")
        folder, result = self.collect()
        self.assertTrue(result["fields"]["training"])
        self.assertEqual(read(folder / "import.csv")[0][-1], MARKER)
        self.assertTrue(all(row[-1] == "Yes" for row in read(folder / "import.csv")[1:]))
        self.assertIn("Fictional", (folder / "review.html").read_text(encoding="utf-8"))

    def test_practice_only_mode_adds_a_durable_marker_and_escapes_html(self):
        self.setup_file(training="yes", cursor="<script>window.bad=true</script>")
        folder, receipt = self.collect()
        self.assertEqual(receipt["added_columns"], [MARKER])
        self.assertEqual(read(folder / "import.csv")[-1][-1], "Yes")
        review = (folder / "review.html").read_text(encoding="utf-8")
        self.assertNotIn("<script>", review)
        self.assertIn("default-src 'none'", review)
        self.assertNotIn(self.records[0][-1], review)

    def test_refuses_path_escape_and_symlinks(self):
        self.hashes()
        manifest = read(self.manifest)
        manifest[1][1] = "../page-3.csv"
        save(self.manifest, manifest)
        self.stop("filename")
        self.manifest.unlink()
        self.pages[1].unlink()
        self.pages[1].symlink_to(self.pages[0])
        self.stop("link")

    def test_manifest_cannot_repeat_a_page_or_hide_the_wrong_row_count(self):
        self.hashes()
        header, *rows = read(self.manifest)
        save(self.manifest, [header, *rows, rows[0]])
        self.stop("duplicate page")
        rows[0][2] = "2"
        save(self.manifest, [header, *rows])
        self.stop("wrong row count")

    def test_legacy_cursor_cannot_turn_a_sample_into_an_ordinary_upload(self):
        self.setup_file(cursor="local-2026-02-01")
        folder, receipt = self.collect()
        self.assertTrue(receipt["fields"]["training"])
        self.assertEqual(read(folder / "import.csv")[-1][-1], "Yes")

    def test_cannot_remove_practice_from_only_one_page(self):
        for index, page in enumerate(self.pages):
            header, row = read(page)
            save(page, [header + [MARKER], row + ["Yes" if index != 1 else ""]])
        self.stop("practice marker")

    def test_large_file_incomplete_metadata_and_blank_control(self):
        self.pages[0].write_bytes(b"x" * 8_000_001)
        self.stop("file size limit")
        self.setup_file(as_of="2026-01-20T12:01:00")
        self.stop("UTC offset")
        self.setup_file(mapping_version="")
        self.stop("mapping_version")

    def test_source_metadata_cannot_be_truncated_or_normalized(self):
        self.setup_file(as_of="2026-01-20T00:00:00+02:75")
        self.stop("UTC offset")
        self.setup_file(as_of="0001-01-01T00:00:00+02:00")
        self.stop("UTC offset")
        self.setup_file(cursor="🌎" * 81)
        self.stop("cursor")
        self.control.unlink()
        message = self.command(
            "--setup", input="sap\n office-B\n2026-01-02T00:00:00Z\n3\n3\nv3\ncomma\nA\nno\n", success=False
        )
        self.assertIn("cursor", message)
        self.assertFalse(self.control.exists())

    def test_ambiguous_marker_and_missing_revision_are_caught_before_review(self):
        header, row = read(self.pages[0])
        header[6] = MARKER + " (copied)"
        save(self.pages[0], [header, row])
        self.stop("practice marker")
        header[6] = "description"
        row[2] = ""
        save(self.pages[0], [header, row])
        self.stop("revision on page 1, row 1")

    def test_interruption_keeps_prior_complete_output_intact(self):
        original, prior = self.collect()
        changed = self.pages[1].read_bytes().replace(b"000002", b"000222")
        self.pages[1].unlink()
        self.assertIn("Missing page 2", self.command(success=False))
        self.assertEqual([original], list(self.folder.glob("review-*")))
        self.pages[1].write_bytes(changed)
        self.command()
        updated = set(self.folder.glob("review-*")) - {original}
        self.assertEqual(len(updated), 1)
        self.assertNotEqual(prior["sha256"], sha(updated.pop() / "import.csv"))
        self.assertEqual(prior["sha256"], sha(original / "import.csv"))

    def test_one_row_and_one_page_have_singular_labels(self):
        self.setup_file(expected_pages="1", expected_rows="1")
        self.pages[1].unlink()
        self.pages[2].unlink()
        fields, row = read(self.pages[0])
        row[-2] = "1"
        save(self.pages[0], [fields, row])
        folder, _ = self.collect()
        html = (folder / "review.html").read_text(encoding="utf-8")
        self.assertIn("1 page · 1 distinct key", html)
        self.assertIn("1 row", html)
        self.assertNotIn("1 rows", html)

    def test_preserves_example_after_exporter_drops_unknown_columns_and_controls(self):
        self.folder = self.folder.parent / "Demo"
        self.command("--example")
        [old] = self.folder.glob("review-*")
        old.rename(self.folder.parent / "old")
        (self.folder / "page-hashes.csv").unlink()
        path = self.folder / "controls.csv"
        heading, controls = read(path)
        controls[-1] = "no"
        save(path, [heading, controls])
        for page in self.folder.glob("page-*.csv"):
            save(page, [row[:-1] for row in read(page)])
        folder, result = self.collect()
        self.assertTrue(result["fields"]["training"])
        self.assertEqual(read(folder / "import.csv")[0][-1], MARKER)

    def test_guided_setup_and_fictional_example(self):
        self.control.unlink()
        self.command("--setup", input="sap\noffice-B\n2026-01-02T00:00:00Z\n3\n3\nv3\ncomma\nA\nno\n")
        _, receipt = self.collect()
        self.assertEqual(receipt["fields"]["mapping_version"], "v3")
        self.folder = self.folder.parent / "Demo"
        self.command("--example")
        folder, receipt = self.collect()
        self.assertEqual(receipt["fields"]["expected_rows"], 100)
        self.assertTrue(receipt["fields"]["training"])
        self.assertEqual(len(read(folder / "import.csv")), 102)
        self.assertIn("new folder", self.command("--example", success=False).lower())


if __name__ == "__main__":
    unittest.main()
