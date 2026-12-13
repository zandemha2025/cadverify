"""Only an explicitly enabled disposable sandbox can publish built-in examples."""

import asyncio
import json
from typing import get_args

import pytest
from fastapi import FastAPI, HTTPException
from sqlalchemy import text
from src.db.engine import get_session_factory
from src.imports import worksheet
from src.imports.contracts import Source
from src.imports.samples import sample
from src.services import usage_reviews

from tests import test_import_staging_pg as imports
from tests import test_import_worksheet_pg as worksheets
from tests import test_quality_version_pg as quality
from tests import test_release_quality_pg as release
from tests import test_release_watch_pg as governance
from tests.test_usages_pg import grant

plant = imports.plant
lots = quality.lots
exchange = imports.exchange
pytestmark = imports.pytestmark


def ordinary():
    return {
        "source": "sap",
        "schema_version": 1,
        "as_of": sample("sap")["as_of"],
        "cursor": "buyer-export-1",
        "expected_rows": 1,
        "complete": True,
        "allowed_sites": ["BR-01"],
        "format": "csv",
        "content": (
            "kind,source_key,revision,event_time,site_id,part_id,description\n"
            "product,abc,1,2020-01-01T00:00:00Z,BR-01,ABC,Inventory item\n"
        ),
    }


async def send(owner, record):
    return await owner.post(imports.path(record) + "/publish", json={"digest": record["digest"]})


async def test_all_examples_are_preview_only_without_a_lab(exchange, plant, monkeypatch):
    owner = exchange["owner"]
    monkeypatch.delenv("ENABLE_LOCAL_IMPORT_SANDBOX", raising=False)
    for source in get_args(Source):
        example = (await owner.get(imports.BASE + "/samples/" + source)).json()
        draft = await imports.stage(owner, example)
        assert not draft["publishable"] and draft["training"]
        assert draft["counts"]["accepted"] == example["expected_rows"]
        assert (await send(owner, draft)).status_code == 409
        assert (await imports.stage(owner, example))["id"] == draft["id"]
        copied = {**example, "training": False, "cursor": "new-draft"}
        result = await imports.stage(owner, copied)
        assert result["training"] and not result["publishable"]
        assert (await owner.get(imports.path(result))).json()["training"]
    assert (await imports.inspect(plant[0]["org"]))[0][-2:] == [0, 0]
    assert all(row["training"] for row in (await owner.get(imports.BASE)).json()["imports"])
    active = await imports.publish(owner, await imports.stage(owner, ordinary()))
    assert active["active"] and not active["training"]


async def test_publication_rechecks_environment_and_prevents_cross_source_mixing(exchange, monkeypatch):
    owner = exchange["owner"]
    fictional = await imports.stage(owner, sample("sourcing"))
    buyer = await imports.stage(owner, ordinary())
    assert fictional["publishable"] and buyer["publishable"]
    with monkeypatch.context() as release:
        release.setenv("RELEASE", "production")
        assert (await send(owner, fictional)).status_code == 409
        assert not (await owner.get(imports.path(fictional))).json()["publishable"]
    published = await imports.publish(owner, buyer)
    assert published["active"] and not published["training"]
    assert (await send(owner, fictional)).status_code == 409
    changed = await imports.stage(owner, {**sample("sourcing"), "cursor": "practice-again"})
    assert changed["training"] and not changed["publishable"]
    assert (await owner.get(imports.path(published))).json()["active"]


async def test_a_disabled_lab_cannot_reconfirm_a_previously_active_example(exchange, monkeypatch):
    owner = exchange["owner"]
    draft = await imports.stage(owner, sample("sap"))
    published = await imports.publish(owner, draft)
    assert (await send(owner, draft)).json()["applied"] == 0
    monkeypatch.delenv("ENABLE_LOCAL_IMPORT_SANDBOX")
    assert (await send(owner, draft)).status_code == 409
    result = (await owner.get(imports.path(draft))).json()
    assert result["status"] == "blocked" and not result["can_restore"]
    assert result["training"] and result["snapshot_hash"] == published["snapshot_hash"]


async def test_simultaneous_first_publications_cannot_mix_training_and_ordinary_evidence(exchange):
    owner = exchange["owner"]
    a = await imports.stage(owner, ordinary())
    b = await imports.stage(owner, sample("sourcing"))
    responses = await asyncio.gather(send(owner, a), send(owner, b))
    assert sorted(response.status_code for response in responses) == [200, 409]
    entries = (await owner.get(imports.BASE)).json()["imports"]
    assert sum(record["active"] for record in entries) == 1
    assert not any(record["publishable"] for record in entries)


async def test_practice_remains_visible_on_worksheet_history_and_corrections(exchange):
    owner = exchange["owner"]
    body = worksheets.request(sample=True)
    first = await imports.post(owner, worksheets.API, body)
    second = await imports.post(owner, worksheets.API, worksheets.request(previous=first["id"]))
    assert first["id"] != second["id"]
    history = (await owner.get(imports.BASE)).json()["imports"]
    assert len(history) == 2 and all(record["training"] and not record["publishable"] for record in history)
    assert (await imports.stage(owner, ordinary()))["publishable"]


async def test_legacy_marker_is_visible_without_rewriting_the_receipt_or_losing_it_on_correction(
    exchange, monkeypatch
):
    owner = exchange["owner"]
    text = worksheets.FILE.replace("Comment", "SCALECAD_PRACTICE-ONLY").replace("unused-value", "Yes")
    # Seed a real v1 receipt through the original calculator rules, including its missed flag.
    with monkeypatch.context() as original:
        original.setattr(
            worksheet, "calculate", lambda content, policy: worksheet._calculate(content, policy, replay_v1=True)
        )
        first = await imports.post(owner, worksheets.API, worksheets.request(text))
    path = worksheets.API + "/" + first["id"]
    detail = (await owner.get(path)).json()
    recorded = detail["evidence"]
    assert recorded["version"] == 1 and recorded["policy"]["sample"] is False
    assert detail["training"] is True
    worksheet.verify(recorded, text)
    digest = detail["evidence_sha256"]
    assert worksheet.checksum(recorded) == digest
    corrected = await imports.post(owner, worksheets.API, worksheets.request(previous=first["id"]))
    latest = (await owner.get(worksheets.API + "/" + corrected["id"])).json()
    assert latest["training"] and latest["evidence"]["policy"]["sample"]
    assert latest["evidence"]["policy"]["previous_sha256"] == digest
    history = (await owner.get(imports.BASE)).json()["imports"]
    assert {row["id"] for row in history} == {first["id"], corrected["id"]}
    assert all(row["training"] and not row["publishable"] for row in history)
    downloaded = await owner.get(path + "/evidence", params={"digest": digest})
    assert downloaded.status_code == 200 and downloaded.content == worksheet.encoded(recorded)


async def test_example_cannot_supersede_an_existing_ordinary_worksheet(exchange):
    owner = exchange["owner"]
    first = await imports.post(owner, worksheets.API, worksheets.request())
    data = worksheets.request(previous=first["id"], sample=True)
    assert (await owner.post(worksheets.API, json=data)).status_code == 409
    exported = worksheets.FILE.replace("Comment", "ScaleCAD practice only").replace("unused-value", "Yes")
    copied = worksheets.request(exported, previous=first["id"])
    assert (await owner.post(worksheets.API, json=copied)).status_code == 409
    formatted = exported.replace("ScaleCAD practice only", "SCALECAD_Practice-only")
    replacement = worksheets.request(formatted, previous=first["id"], sample=False)
    assert (await owner.post(worksheets.API, json=replacement)).status_code == 409
    original = (await owner.get(worksheets.API + "/" + first["id"])).json()
    assert not original["next_id"] and not original["evidence"]["policy"]["sample"]
    accepted = await imports.post(owner, worksheets.API, worksheets.request(previous=first["id"]))
    assert accepted["id"] != first["id"]


@pytest.mark.parametrize("origin", ["practice", "old_example", "old_event", "ordinary"])
async def test_published_inspection_rechecked_when_leaving_the_lab(plant, lots, monkeypatch, origin):
    tenant, users, *_ = plant
    # A fourth, independent member issues the fully reviewed decision.
    account = {"app": FastAPI(), "buyer": users["owner"], "issuer": users["viewer"], "org": tenant["org"]}
    await governance.configure(account, {"separate_releaser": True})
    async with get_session_factory()() as db:
        await db.execute(
            text("UPDATE memberships SET org_role='member' WHERE org_id=:org AND user_id=:uid"),
            {"org": tenant["org"], "uid": account["issuer"]},
        )
        await db.commit()
    _, _, owner, route, _ = lots
    await grant(owner, route, account["issuer"], "release")
    api, owner, route, usage, clients = await release.setup(plant, lots)
    writer = api["owner"]
    data, rows = imports.editable("quality")
    row = rows[0]
    row.update(
        site_id=usage["site"],
        part_id=usage["design"]["part_number"],
        usage_id=usage["id"],
        usage_version=str(usage["version"]),
        lot="LOT-3",
    )
    if origin == "ordinary":
        del row["ScaleCAD practice only"]
        row.update(certificate="QA-STD-36", source_key="QC-36")
        data.update(cursor="inspection-2026", training=False)
    elif origin == "practice":
        data["cursor"] = "edited-practice"
    data.update(allowed_sites=[usage["site"]], expected_rows=1, content=json.dumps([row]))
    draft = await imports.stage(writer, data)
    await imports.publish(writer, draft)
    if origin == "old_event":
        # A later file with identical events can point to rows from the earlier example.
        draft = await imports.stage(writer, {**data, "cursor": "next-inspection"})
        await imports.publish(writer, draft)
    if origin in {"old_example", "old_event"}:
        # Reproduce a snapshot saved before examples carried explicit provenance.
        async with get_session_factory()() as db:
            await db.execute(
                text("UPDATE import_batches SET settings=settings-'training' WHERE id=:id"),
                {"id": draft["id"]},
            )
            await db.commit()
    path, accepted = await quality._accepted(api, usage)
    decision = await release.calculate(owner, route)
    for seat in ("engineering", "quality", "purchasing"):
        decision = await release.sign(clients, route, decision, seat)
    assert decision["release_ready"] and decision["snapshot"]["review_policy"]["separate_releaser"]

    async def authorize():
        async with get_session_factory()() as db:
            return await usage_reviews.require_release(
                db, governance.ctx(account, "issuer"), usage["id"], decision["id"], decision["snapshot_hash"]
            )

    assert (await authorize())["release_ready"]
    monkeypatch.delenv("ENABLE_LOCAL_IMPORT_SANDBOX")
    held = await quality._assess(usage)
    current = (await writer.get(path + "/export")).json()
    assert current["inspection_at_record"] == accepted["inspection"]
    assert not current["release_authorized"]
    if origin == "ordinary":
        assert (await authorize())["release_ready"]
        assert not held["blocked"] and current["eligible"]
        assert current["inspection"] == accepted["inspection"]
    else:
        with pytest.raises(HTTPException) as refused:
            await authorize()
        assert refused.value.status_code == 409
        assert held["blocked"] and not current["eligible"]
        assert current["inspection"]["held"] and current["inspection"]["training"]
        assert not current["inspection"]["inspections"][0]["current"]
        assert "practice" in current["reasons"][0].lower()
