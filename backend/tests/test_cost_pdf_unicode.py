"""Regression coverage for exact, readable governance text in cost PDFs."""
from __future__ import annotations

import shutil
import subprocess
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from src.services.cost_pdf_service import _render_cost_pdf_sync, render_cost_html


SPECIAL_NOTE = (
    "QA edit α/β — “quoted” <tag> & gears ⚙️\n"
    "Line 2: $3.80/unit; path C:\\fixtures\\cube.step"
)


def _decision():
    return SimpleNamespace(
        ulid="01TESTCOSTPDFUNICODE0000000",
        org_id="org-local-pdf-test",
        filename="unicode.step",
        file_type="step",
        label=None,
        created_at=datetime(2026, 7, 13, tzinfo=timezone.utc),
        engine_version="test",
        mesh_hash="a" * 64,
        result_json={},
        approval_status="approved",
        approved_by_user_id=42,
        approved_at=datetime(2026, 7, 13, tzinfo=timezone.utc),
        approval_note=SPECIAL_NOTE,
        user_disposition="outside",
        disposition_note=f"Disposition: {SPECIAL_NOTE}",
        disposition_updated_at=datetime(2026, 7, 13, tzinfo=timezone.utc),
        disposition_updated_by_user_id=42,
        stale_at=None,
        stale_reason=None,
    )


def test_cost_pdf_names_signer_and_labels_mesh_geometry_without_exposing_them_to_supplier():
    decision = _decision()
    decision.result_json = {"geometry": {"face_count": 185308}}
    signer = "Dana <QA> & Review"

    html = render_cost_html(decision, signed_by=signer)
    assert "Signed by:</strong> Dana &lt;QA&gt; &amp; Review" in html
    assert "User 42" not in html
    assert "<th>Mesh triangles</th>" in html
    assert '<td class="num">185,308</td>' in html

    supplier = render_cost_html(decision, outbound={}, signed_by=signer)
    assert "Signed by:" not in supplier
    assert "Dana" not in supplier
    assert "QA edit" not in supplier


@pytest.mark.asyncio
@pytest.mark.parametrize("people,expected", [([(42, "Dana Reviewer", "qa@example.com")], "Dana Reviewer"), ([], "Deleted account")])
async def test_owned_pdf_resolves_signer_before_rendering(monkeypatch, people, expected):
    from src.services import cost_pdf_service as service, length_units, rate_card_basis

    decision = _decision()
    record = MagicMock()
    record.scalar_one_or_none.return_value = decision
    names = MagicMock()
    names.all.return_value = people
    session = AsyncMock()
    session.execute.side_effect = [record, names]
    monkeypatch.setattr(rate_card_basis, "basis_for", AsyncMock(return_value={}))
    monkeypatch.setattr(length_units, "length_unit_for", AsyncMock(return_value="mm"))
    render = AsyncMock(return_value=b"%PDF-test")
    monkeypatch.setattr(service, "cached_cost_pdf", render)

    assert await service.get_or_generate_cost_pdf(decision.ulid, 42, session) == (b"%PDF-test", decision.filename)
    assert render.await_args.kwargs["signed_by"] == expected


def test_cost_pdf_has_accessibility_tags(tmp_path):
    pdfinfo = shutil.which("pdfinfo")
    if not pdfinfo:
        pytest.skip("pdfinfo is required for PDF accessibility-tag regression coverage")

    decision = _decision()
    pdf_path = tmp_path / "tagged-cost.pdf"
    pdf_path.write_bytes(_render_cost_pdf_sync(decision, render_cost_html(decision, signed_by="Dana Reviewer")))
    info = subprocess.run([pdfinfo, str(pdf_path)], check=True, capture_output=True, text=True).stdout
    assert any(line.split(":", 1)[-1].strip() == "yes" for line in info.splitlines() if line.startswith("Tagged:"))
    structure = subprocess.run([pdfinfo, "-struct", str(pdf_path)], check=True, capture_output=True, text=True).stdout
    assert "H1" in structure and "Table" in structure


def test_cost_pdf_keeps_special_note_symbols_inline(tmp_path):
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        pytest.skip("pdftotext is required for PDF glyph-position regression coverage")

    decision = _decision()
    html = render_cost_html(decision)
    assert "QA edit α/β — “quoted” &lt;tag&gt; &amp; gears ⚙" in html
    assert "⚙️" not in html
    assert "Disposition: QA edit α/β — “quoted” &lt;tag&gt; &amp; gears ⚙" in html

    pdf_path = tmp_path / "unicode-governance.pdf"
    pdf_path.write_bytes(_render_cost_pdf_sync(decision, html))
    extracted = subprocess.run(
        [pdftotext, str(pdf_path), "-"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    lines = [line.strip() for line in extracted.splitlines() if line.strip()]

    assert "QA edit α/β — “quoted” <tag> & gears ⚙" in lines
    assert "Line 2: $3.80/unit; path C:\\fixtures\\cube.step" in lines
    assert "Disposition: QA edit α/β — “quoted” <tag> & gears ⚙" in lines
    assert "⚙" not in lines, "the symbol must not float onto its own PDF line"


def test_cost_pdf_explains_asymptotic_split_and_repeats_table_headers(tmp_path):
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        pytest.skip("pdftotext is required for PDF pagination regression coverage")

    decision = _decision()
    decision.result_json = {"estimates": [{
        "process": "mjf", "material": "PP", "quantity": 50,
        "unit_cost_usd": 3.8, "fixed_cost_usd": 0, "variable_cost_usd": 3.48,
        "line_items": {"material": 0.01, "machine": 0.61, "labor": 2.83, "setup": 0.35},
    }] * 100}
    html = render_cost_html(decision)
    assert "Unit cost = fixed (amortized) + variable" not in html
    assert "One-time $" in html and "Long-run $/unit" in html
    pdf_path = tmp_path / "paginated-cost.pdf"
    pdf_path.write_bytes(_render_cost_pdf_sync(decision, html))
    pages = subprocess.run(
        [pdftotext, "-layout", str(pdf_path), "-"],
        check=True, capture_output=True, text=True,
    ).stdout.split("\f")
    assert "Nylon powder printing (MJF)" in pages[1]
    assert "One-time $" in pages[1], "continuation pages must repeat estimate headings"
    line_item_pages = [p for p in pages if "2.83" in p]
    assert len(line_item_pages) >= 2
    assert all("Σ unit" in p for p in line_item_pages), "repeat line-item headings too"


def test_cost_pdf_keeps_table_row_together_at_page_boundary(tmp_path):
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        pytest.skip("pdftotext is required for PDF row-pagination regression coverage")

    decision = _decision()
    decision.result_json = {"estimates": [{
        "process": "mjf", "material": "ROWSTART " + "nylon powder resin " * 20 + "ROWEND", "quantity": 50,
        "unit_cost_usd": 3.8, "fixed_cost_usd": 0, "variable_cost_usd": 3.48,
        "line_items": {"material": 0.01, "machine": 0.61, "labor": 2.83, "setup": 0.35},
    }] * 8}
    pdf_path = tmp_path / "whole-rows.pdf"
    pdf_path.write_bytes(_render_cost_pdf_sync(decision, render_cost_html(decision)))
    pages = subprocess.run(
        [pdftotext, "-layout", str(pdf_path), "-"],
        check=True, capture_output=True, text=True,
    ).stdout.split("\f")

    # A multiline material and its numeric cost must stay on the same page.
    # Stop before provenance, which names the material without pricing it.
    assert len(pages) > 3
    table_text = "\f".join(pages).split("Per-Process Estimates (should-cost, USD)", 1)[1]
    table_pages = table_text.split("Cost Drivers & Provenance", 1)[0].split("\f")
    assert sum(p.count("ROWSTART") for p in table_pages) == 16  # Two matrices.
    assert all(p.count("ROWSTART") == p.count("ROWEND") == p.count("$3.80") for p in table_pages), "keep each table row on one page"


def _fractional_estimate():
    return {
        "process": "fdm", "material": "PLA", "quantity": 100000, "dfm_ready": True,
        "unit_cost_usd": 0.0149, "fixed_cost_usd": 400, "variable_cost_usd": 0.0109,
        "confidence": {"low_usd": 0.0099, "high_usd": 0.0199, "level": 0.8,
                       "half_width_pct": 33.6, "basis": "Synthetic rates", "validated": False},
        "line_items": {"machine": 0.004, "labor": 0.0109}, "drivers": [],
        "est_error_band_pct": 33.6, "dfm_blockers": [],
        "lead_time": {"components": {}, "low_days": 4, "high_days": 8},
    }


def test_text_report_and_print_table_preserve_the_charged_fractions():
    from src.costing.report import render_text

    decision = _decision()
    line = _fractional_estimate()
    decision.result_json = {"estimates": [line]}
    report = SimpleNamespace(filename="part.stl", geometry={"bbox_mm": [1, 1, 1], "watertight": True,
                             "volume_cm3": 0.001, "face_count": 12}, status="OK", material_class="polymer",
                             estimates=[line], decision=None, assumptions=[], notes=[], engine_feasibility=[])
    html = render_cost_html(decision)
    text = render_text(report)
    for price in ("$0.0149", "$0.0109", "$0.0040", "$0.0099", "$0.0199"):
        assert price in text and price in html
    assert "rounded to cents" not in html


def test_low_cost_pdf_keeps_its_prices_in_print(tmp_path):
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        pytest.skip("pdftotext is required for printed amount coverage")
    decision = _decision()
    decision.result_json = {"estimates": [_fractional_estimate()]}
    output = tmp_path / "unit-price.pdf"
    output.write_bytes(_render_cost_pdf_sync(decision))
    text = subprocess.run([pdftotext, "-layout", str(output), "-"],
                          check=True, capture_output=True, text=True).stdout
    assert text.count("$0.0149") >= 2
    for amount in ("$0.0040", "$0.0109", "$0.0099", "$0.0199"):
        assert amount in text


def test_print_keeps_the_price_with_its_unit_next_to_a_long_redesign_note(tmp_path):
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        pytest.skip("pdftotext is required to check printed prices")
    decision = _decision()
    pick = {"process": "mjf", "material": "PA12 (Nylon 12)", "quantity": 10000, "unit_cost_usd": 2.4791}
    other = {"process": "injection_molding", "unit_cost_usd": 2.24,
             "caveat": "Requires a redesign before the order can be made. Validate the tool and final quote with the supplier."}
    decision.result_json = {
        "quantities": [10000],
        "estimates": [pick],
        "decision": {"recommendation": {"10000": pick}, "if_redesigned": {"10000": other}},
    }
    html = render_cost_html(decision).replace(
        '"Helvetica Neue", Arial, sans-serif', '"DejaVu Sans", sans-serif',
    )
    path = tmp_path / "recommendation.pdf"
    path.write_bytes(_render_cost_pdf_sync(decision, html))
    text = subprocess.run([pdftotext, "-layout", str(path), "-"], check=True, capture_output=True, text=True).stdout
    table = text.split("Recommended pick by quantity")[1].split("Per-Process Estimates")[0]
    assert "$2.4791/unit" in table and "$2.24/unit" in table
    _assert_print_margins(pdftotext, path)


@pytest.mark.parametrize("unit,material", [(6000, 0.02), (6000.004, 0.024)])
def test_cost_pdf_full_line_item_matrix_stays_inside_page(tmp_path, unit, material):
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        pytest.skip("pdftotext is required for PDF column-boundary regression coverage")

    decision = _decision()
    decision.result_json = {"estimates": [{
        "process": "injection_molding", "material": "PP (Polypropylene)",
        "quantity": 10000, "unit_cost_usd": unit,
        "line_items": {
            "nre": 105, "labor": 17.50, "machine": 3.17, "material": material,
            "inspection": 28, "consumables": 0.16, "amortized_fixed": 5791.10,
            "min_charge_floor": 55.05,
        },
    }]}
    pdf_path = tmp_path / "wide-line-items.pdf"
    # Render's slim image uses DejaVu Sans; CI/macOS can otherwise choose
    # narrower Arial glyphs and miss production-only table overflow.
    html = render_cost_html(decision).replace(
        '"Helvetica Neue", Arial, sans-serif', '"DejaVu Sans", sans-serif',
    )
    pdf_path.write_bytes(_render_cost_pdf_sync(decision, html))
    _assert_print_margins(pdftotext, pdf_path)


def _assert_print_margins(pdftotext, pdf_path):
    bounds = subprocess.run(
        [pdftotext, "-bbox", str(pdf_path), "-"],
        check=True, capture_output=True, text=True,
    ).stdout
    ns = {"x": "http://www.w3.org/1999/xhtml"}
    pages = ET.fromstring(bounds).findall(".//x:page", ns)
    assert pages
    for page in pages:
        words = page.findall(".//x:word", ns)
        assert words
        # A4's 1.4cm margins are ~40pt. Allow glyph overhang, not clipping.
        for word in words:
            assert 35 <= float(word.attrib["xMin"]), word.text
            assert float(word.attrib["xMax"]) <= float(page.attrib["width"]) - 35, word.text


def test_supplier_pdf_review_stays_private_and_keeps_an_independent_rate_warning():
    from src.services.cost_decision_service import governance_fields

    decision = _decision()
    decision.user_disposition = "supplier"
    decision.disposition_basis = {"supplier": True, "quantity": 1, "usd_each": 0.004, "price_source": "parts_list"}
    gov = {**governance_fields(decision), "supplier_basis_changed": True}
    rates = {"out_of_date": True, "text": "Rates changed."}
    html = render_cost_html(decision, rates=rates, governance=gov)
    assert "1 part " in html and "1 parts " not in html
    assert "$0.004 each" in html and "parts list" in html and "None /" not in html
    assert "Rates changed." in html and "Review the supplier price" in html
    supplier = render_cost_html(decision, outbound={}, governance=gov, rates=rates)
    assert supplier == render_cost_html(decision, outbound={})
    assert "$0.004" not in supplier and "Review the supplier price" not in supplier
    decision.disposition_basis.update(usd_each=None, price_source=None)
    assert "No price entered" in render_cost_html(decision)


def test_supplier_pdf_shows_only_saved_lot_terms_in_the_internal_copy():
    decision = _decision()
    decision.user_disposition = "supplier"
    basis = {"supplier": True, "quantity": 10000000, "usd_each": 1.0000001, "price_source": "you"}
    decision.disposition_basis = basis
    old = render_cost_html(decision)
    assert "$1.0000001 each" in old and "Order total" not in old
    basis.update(lot={"price_usd": 1000.0001, "per": 1000}, order_usd="10000001.00")
    internal = render_cost_html(decision)
    assert "$1,000.0001 per 1,000" in internal and "$10,000,001.00" in internal
    assert "$1.0000001 each" in internal and "entered manually" in internal
    external = render_cost_html(decision, outbound={})
    assert all(value not in external for value in ("$1.0000001", "$1,000.0001", "$10,000,001.00", "entered manually"))
    basis.update(usd_each=1 / 3, lot={"price_usd": 1, "per": 3}, order_usd="3333333.33")
    assert "about $0.333333 each" in render_cost_html(decision)


def test_supplier_price_and_prior_approval_are_readable_in_print(tmp_path):
    from src.services.cost_decision_service import governance_fields

    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        pytest.skip("pdftotext is required to check the printed decision")
    decision = _decision()
    decision.user_disposition = "supplier"
    decision.disposition_basis = {"supplier": True, "quantity": 50, "usd_each": 0.004, "price_source": "you"}
    gov = {**governance_fields(decision), "supplier_basis_changed": True}
    html = render_cost_html(decision, governance=gov)
    output = tmp_path / "prior-approval.pdf"
    output.write_bytes(_render_cost_pdf_sync(decision, html))
    text = subprocess.run([pdftotext, str(output), "-"], check=True, capture_output=True, text=True).stdout
    content = " ".join(text.split())
    for phrase in ("Out of date.", "Review the supplier price", "Prior approval", "50 parts", "$0.004 each", "entered manually"):
        assert phrase in content
