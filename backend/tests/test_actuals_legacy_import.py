"""Only explicit, attributable job costs can become legacy shop observations."""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess

import pytest
from sqlalchemy import select
from src.db.engine import get_session_factory
from src.db.models import AuditLog, CostDecision, GroundTruthRecordRow
from src.services.pilot_report_service import render_html

from tests.test_actuals_history_pg import get, records  # noqa: F401

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="Needs disposable PostgreSQL"),
]


async def send(client, lines, *, route="/import", mapping=None, labels="Kind", expected=None,
               amount="Cost each", quantity=100):
    data = f"File,Qty,{amount},Process,Reference,{labels}\n"
    data += "".join(f"plate-with-boss.step,{quantity},{cost},3-axis mill,{ref},{kind}\n" for ref, cost, kind in lines)
    form = {"mapping": json.dumps(mapping)} if mapping is not None else {}
    if expected is not None:
        form["preview_sha256"] = expected
    return await client.post(route, files={"file": ("jobs.csv", data.encode(), "text/csv")}, data=form)


async def stored(w):
    async with get_session_factory()() as db:
        return list(await db.scalars(select(GroundTruthRecordRow).filter_by(
            org_id=w["org"], part_id="plate-with-boss.step",
        )))


async def test_broken_origin_never_falls_back_to_a_real_shop_job(records):  # noqa: F811
    client, w = records
    cases = [("row1", 32, "archive"), ("row2", 42, "unknown vendor estimate"),
             ("row3", 53, "not actual"), ("row4", 63, "unverified quote"), ("row5", 17, "仕事不明")]
    dry = (await send(client, cases, route="/preview")).json()
    assert dry["summary"]["matched"] == 0 and dry["summary"]["error"] == len(cases)
    assert all("kind" in r["errors"][0].lower() for r in dry["rows"])
    mapping = dry["mapping"]
    del mapping["columns"]["kind"]
    assert (await send(client, cases, mapping=mapping)).json()["imported"] == 0
    assert not await stored(w)
    assert (await send(client, cases, mapping={**mapping, "test": True})).json()["test"] == len(cases)
    assert all(row.stand_in for row in await stored(w))


async def test_simulation_markers_survive_remapping(records):  # noqa: F811
    client, w = records
    lines = [("f1", 20, "synthetic quote"), ("f2", 23, "fictional job"),
             ("f3", 27, "simulation_only"), ("f4", 31, "sample invoice")]
    mapping = (await send(client, lines, route="/preview")).json()["mapping"]
    mapping["columns"].pop("kind")
    posted = (await send(client, lines, mapping=mapping)).json()
    assert posted["test"] == len(lines) and posted["made"] == posted["bought"] == 0
    practice = await send(client, [("f5", 35, "actual,")], labels="Kind,ScaleCAD practice only")
    assert practice.json()["test"] == 1
    assert all(row.source_type == "demo" and row.stand_in for row in await stored(w))


async def test_import_receipt_excludes_failed_and_replayed_rows(records):  # noqa: F811
    client, w = records
    initial = await send(client, [("job-ref", 53, "actual")])
    assert initial.json()["imported"] == 1, initial.text
    lines = [("job-ref", 23, "actual"), ("fresh-quote", 32, "supplier quote"), ("demo", 42, "test")]
    saved = (await send(client, lines)).json()
    assert saved["imported"] == 2 and saved["made"] == 0 and saved["bought"] == 1 and saved["test"] == 1
    assert len(saved["not_imported"]) == 1
    repeat = (await send(client, lines)).json()
    assert repeat["imported"] == repeat["test"] == repeat["bought"] == repeat["parts"] == 0
    assert repeat["replayed"] == 2 and len(repeat["not_imported"]) == 1
    assert len(await stored(w)) == 3
    async with get_session_factory()() as db:
        events = list(await db.scalars(select(AuditLog.detail_json).filter_by(
            org_id=w["org"], action="actuals.imported",
        ).order_by(AuditLog.id)))
    assert [(event["imported"], event["replayed"]) for event in events] == [(1, 0), (2, 0), (0, 2)]


async def test_concurrent_retries_count_a_new_observation_once(records):  # noqa: F811
    client, w = records
    responses = await asyncio.gather(*(send(client, [("same-observation", 53, "actual")]) for _ in range(3)))
    counts = [r.json() for r in responses]
    assert sum(c["imported"] for c in counts) == 1
    assert sum(c["replayed"] for c in counts) == 2
    assert len(await stored(w)) == 1


async def test_unreferenced_replay_cannot_replace_a_different_job(records):  # noqa: F811
    client, w = records
    first = await send(client, [("", 53, "actual")])
    assert first.json()["imported"] == 1, first.text
    previous, = await stored(w)
    second = (await send(client, [("", 95, "actual")])).json()
    assert second["imported"] == 0 and second["parts"] == second["made"] == 0
    assert "reference" in second["not_imported"][0]["reason"].lower()
    after, = await stored(w)
    assert after.ulid == previous.ulid and after.actual_unit_cost_usd == 53


async def test_invoice_and_quote_survive_pdf_without_accuracy_or_payment_claims(records):  # noqa: F811
    client, w = records
    async with get_session_factory()() as db, db.begin():
        for origin in ("quote", "invoice"):
            db.add(GroundTruthRecordRow(
                org_id=w["org"], user_id=w["user"], part_id=origin, evidence_sha256=w["mesh"],
                quantity=100, process="cnc_3axis", source_type=origin, material_class="aluminum",
                actual_unit_cost_usd=50, source=origin, match_basis="file_hash",
            ))
    query = "?run=" + w["run"]
    report = await get(client, "/report" + query)
    assert report["accuracy"]["bought"]["actuals"] == report["accuracy"]["quoted"]["actuals"] == 1
    document = await client.get("/report.pdf" + query)
    assert document.status_code == 200 and document.content.startswith(b"%PDF")
    copies = [render_html(report)]
    if binary := shutil.which("pdftotext"):
        extracted = await asyncio.to_thread(subprocess.run, [binary, "-", "-"], input=document.content,
                                            capture_output=True, check=True)
        copies.append(extracted.stdout.decode())
    for raw in copies:
        text = " ".join(raw.lower().split())
        assert "a fair picture" not in text and "paid a supplier" not in text and "paid suppliers" not in text
        assert "1 supplier invoice" in text and "1 supplier quote" in text
        assert "estimates saved for this run" in text


async def test_explicit_currency_and_duplicate_labels_cannot_be_ignored(records):  # noqa: F811
    client, w = records
    currency = [("cad", 200, "actual,CAD"), ("sar", 36, "actual,SAR"), ("blank", 21, "actual,"),
                ("usd", 23, "actual,USD")]
    dry = (await send(client, currency, route="/preview", labels="Kind,Currency")).json()
    assert [r["status"] for r in dry["rows"]] == ["error", "error", "error", "matched"]
    assert (await send(client, currency, labels="Kind,Currency")).json()["imported"] == 1
    conflicts = [("mixed", 53, "actual,quote"), ("marker", 55, "actual,stand_in")]
    posted = (await send(client, conflicts, labels="Kind,Source type")).json()
    assert posted["imported"] == posted["test"] == 1 and posted["made"] == 0
    assert {row.source_type for row in await stored(w)} == {"demo", "actual"}


async def test_qualified_invoice_currency_survives_preview_and_import(records):  # noqa: F811
    client, w = records
    labels = "Kind,Invoice Currency,PO CCY"
    rows = [("foreign", 500, "invoice,SAR,SAR"), ("conflict", 300, "invoice,USD,AED"),
            ("missing", 99, "invoice,,USD"), ("paid", 12.34, "invoice,USD,USD")]
    preview = (await send(client, rows, labels=labels, route="/preview")).json()
    assert [r["status"] for r in preview["rows"]] == ["error", "error", "error", "matched"]
    assert not await stored(w)
    result = (await send(client, rows, labels=labels, mapping=preview["mapping"],
                         expected=preview["preview_sha256"])).json()
    assert result["imported"] == result["bought"] == 1
    assert len(result["not_imported"]) == 3
    record, = await stored(w)
    assert (record.source_type, record.actual_unit_cost_usd) == ("invoice", 12.34)


async def test_per_hundred_invoice_keeps_the_price_and_order_size(records):  # noqa: F811
    client, w = records
    rows = [("paid", 500, "invoice,250"), ("conflict", 500, "invoice,500")]
    sheet = dict(amount="Cost per 100", quantity=50, labels="Kind,Total cost")
    preview = (await send(client, rows, route="/preview", **sheet)).json()
    assert [r["status"] for r in preview["rows"]] == ["matched", "error"]
    assert preview["rows"][0]["values"]["cost_each"] == 5
    mapping = preview["mapping"]
    assert mapping["columns"]["cost_per_100"] == 2 and mapping["columns"]["cost_total"] == 6
    wrong = {**mapping, "columns": {**mapping["columns"], "cost_each": 2}}
    del wrong["columns"]["cost_per_100"]
    assert (await send(client, rows, mapping=wrong, **sheet)).json()["imported"] == 0
    assert not await stored(w)
    result = (await send(client, rows, mapping=mapping, expected=preview["preview_sha256"], **sheet)).json()
    assert result["imported"] == result["bought"] == 1 and len(result["not_imported"]) == 1
    record, = await stored(w)
    assert (record.quantity, record.actual_unit_cost_usd, record.source_type) == (50, 5, "invoice")


async def test_seconds_are_normalized_once_before_saving_and_replaying(records):  # noqa: F811
    client, w = records
    rows = [("timed", 900, "actual"), ("wrong-unit", "8 hours", "actual")]
    sheet = dict(amount="Total machine time (s)", quantity=50)
    preview = (await send(client, rows, route="/preview", **sheet)).json()
    assert preview["mapping"]["hours_unit"] == "s"
    assert [r["status"] for r in preview["rows"]] == ["matched", "error"]
    assert preview["rows"][0]["values"]["hours_each"] == pytest.approx(0.005)
    checked = dict(mapping=preview["mapping"], expected=preview["preview_sha256"], **sheet)
    wrong = {**checked, "mapping": {**preview["mapping"], "hours_unit": "h"}}
    assert (await send(client, rows, **wrong)).status_code == 409
    assert not await stored(w)
    first = (await send(client, rows, **checked)).json()
    again = (await send(client, rows, **checked)).json()
    assert first["imported"] == first["made"] == again["replayed"] == 1 and again["imported"] == 0
    record, = await stored(w)
    assert record.quantity == 50 and record.actual_unit_cost_usd is None
    assert record.actual_machine_hours == pytest.approx(0.005)


async def test_changed_file_or_target_requires_fresh_preview(records):  # noqa: F811
    client, w = records
    original = [("incoming", 35, "actual")]
    dry = (await send(client, original, route="/preview")).json()
    posted = {"mapping": dry["mapping"], "expected": dry["preview_sha256"]}
    for changed in ([("incoming", 37, "actual")], [("incoming", 35, "invoice")]):
        assert (await send(client, changed, **posted)).status_code == 409
    async with get_session_factory()() as db, db.begin():
        current = (await db.scalars(select(CostDecision).filter_by(ulid=w["rechecked"]))).one()
        current.stale_reason = "unverified_calibration"
    assert (await send(client, original, **posted)).status_code == 409
    assert not await stored(w)
    refreshed = (await send(client, original, route="/preview")).json()
    assert refreshed["rows"][0]["part"]["record_id"] == w["original"]
    assert refreshed["preview_sha256"] != posted["expected"]
    assert (await send(client, original, expected=refreshed["preview_sha256"])).json()["imported"] == 1
