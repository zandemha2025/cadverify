"""Worksheet origin survives a spreadsheet header reformat and historical replay."""

import pytest
from src.imports import worksheet


def stock(title):
    text = f"SKU,Warehouse,Qty on hand,Reserved,Required,UOM,{title}\n00007,East,1250,260,1000,PCS,Yes\n"
    policy = {
        "kind": "stock",
        "delimiter": "comma",
        "header": 1,
        "numbers": "plain",
        "sample": False,
        "mapping": worksheet.columns(text, "stock", "comma", 1)["mapping"],
    }
    return text, policy


@pytest.mark.parametrize(
    "title",
    ["SCALECAD PRACTICE ONLY", "scalecad_practice_only", "Scalecad-Practice-Only", '" ScaleCAD  Practice_Only "'],
)
def test_reformatted_example_cannot_be_an_ordinary_sheet_or_correction(title):
    text, policy = stock(title)
    for changes in ({}, {"previous": "prior", "previous_sha256": "0" * 64}):
        report = worksheet.calculate(text, {**policy, **changes})
        assert report["policy"]["sample"] is True
        assert report["summary"]["short_lines"] == 1
        worksheet.verify(report, text)
        report["policy"]["sample"] = False
        with pytest.raises(ValueError):
            worksheet.verify(report, text)


def test_pairs_marker_cannot_be_hidden_by_mapping_the_column():
    text = (
        "Style\tLocation\tSize\tGood pairs\tYield %\tUnit\tSCALECAD-PRACTICE_ONLY\n"
        "RUN-01\tEast\t038\t60\t90%\tPAIR\tYes\n"
    )
    mapping = worksheet.columns(text, "pairs", "tab", 1)["mapping"]
    mapping["site"] = "SCALECAD-PRACTICE_ONLY"
    policy = {"kind": "pairs", "delimiter": "tab", "header": 1, "numbers": "plain", "mapping": mapping}
    report = worksheet.calculate(text, {**policy, "sample": False})
    assert report["policy"]["sample"] and report["summary"]["starts"] == 67
    assert "SCALECAD-PRACTICE_ONLY" not in report["ignored"]
    assert worksheet.is_practice({**report, "policy": {**policy, "sample": False}})


def test_original_receipts_replay_exactly_without_relaxing_their_byte_checks():
    # Pinned c6935f64 hashes include the old, missed uppercase header.
    for title, expected in (
        ("Comment", "38d75561be7ab671065932580a23985c38334dcc7113b88cd7a0e3c52b4ca369"),
        ("ScaleCAD practice only", "34798ec05b9d84edf06b28f8cb0432b4f54a2a0a5a4b5d7372d9dc80928d2123"),
        ("SCALECAD PRACTICE ONLY", "71bf6d1e65e29da813fad0fa09ffeb1f96cedd1117552683d03471c95dabdfd4"),
    ):
        text, policy = stock(title)
        report = worksheet.calculate(text, policy)
        if title == "SCALECAD PRACTICE ONLY":
            report = {**report, "version": 1, "policy": policy}
        assert worksheet.checksum(report) == expected
        worksheet.verify(report, text)
        assert worksheet.is_practice(report) == (title != "Comment")
        assert worksheet.checksum(report) == expected
        with pytest.raises(ValueError):
            worksheet.verify(report, text.replace("Yes", "No"))


def test_genuine_stock_is_not_marked_by_a_partial_label_or_unrelated_data():
    text, policy = stock("Practice only notes")
    text = text.replace("Yes", "ScaleCAD_PRactice_Only")
    report = worksheet.calculate(text, policy)
    assert not report["policy"]["sample"]
    assert not worksheet.is_practice(report)
    assert report["rows"][0]["result"] == {"available": 990, "gap": 10}
    worksheet.verify(report, text)
    assert worksheet.is_practice(worksheet.calculate(text, {**policy, "sample": True}))
