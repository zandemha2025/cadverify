"""Internal RFQ drafts cannot leave on a link or a ZIP. Run only on test Postgres."""
import os
from decimal import Decimal

import pytest
from sqlalchemy import text

import src.db.engine as eng
from tests.test_rfq_supplier_copy_pg import _cleanup, _seed
from tests.test_supplier_links_pg import _client, kept  # noqa: F401

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires test Postgres")]


async def _review(ulid, status, stale=False):
    async with eng.get_session_factory()() as s:
        await s.execute(text(
            "UPDATE cost_decisions SET approval_status=:status, "
            "stale_at=CASE WHEN :stale THEN now() ELSE NULL END WHERE ulid=:ulid"
        ), {"status": status, "stale": stale, "ulid": ulid})
        await s.commit()


async def test_draft_and_live_review_gate_every_supplier_download(kept):  # noqa: F811
    w = await _seed()
    base = "/api/v1/rfq-packages"
    try:
        async with await _client(w) as client:
            async def package():
                made = await client.post(base, json={
                    "decision_ids": [w["single"], w["rechecked"]], "include_raw_cad": True})
                assert made.status_code == 201, made.text
                return f'{base}/{made.json()["package"]["id"]}'

            await _review(w["single"], "approved")
            await _review(w["rechecked"], "unreviewed")
            draft = await package()
            assert (await client.get(draft)).status_code == 200
            assert (await client.post(draft + "/share", json={})).status_code == 409
            assert (await client.get(draft + "/download.zip")).status_code == 409
            await _review(w["rechecked"], "approved")
            # Approval cannot retroactively bless an earlier package.
            assert (await client.post(draft + "/share", json={})).status_code == 409
            ready = await package()
            link = (await client.post(ready + "/share", json={})).json()["share_url"]
            assert (await client.get(link)).status_code == 200
            for state, stale in [("approved", True), ("unreviewed", False)]:
                await _review(w["rechecked"], state, stale)
                for suffix in ["", "/download.zip", "/cad/1"]:
                    result = await client.get(link + suffix)
                    assert result.status_code == 404
                    assert "approved" not in result.text
                assert (await client.get(ready + "/download.zip")).status_code == 409
                assert (await client.post(ready + "/share", json={})).status_code == 409
            await _review(w["rechecked"], "approved")
            async with eng.get_session_factory()() as s:
                await s.execute(text("UPDATE cost_decisions SET approved_at=now() WHERE ulid=:u"),
                                {"u": w["rechecked"]})
                await s.commit()
            assert (await client.get(link)).status_code == 404
            assert (await client.delete(ready + "/share")).status_code == 200
    finally:
        await _cleanup(w)


@pytest.mark.parametrize("scope", ["org", "part", "tolerance"])
async def test_release_hold_survives_scheduled_marker_and_remains_revocable(kept, scope):  # noqa: F811
    from datetime import datetime, timedelta, timezone
    from src.services.cost_decision_service import mark_org_decisions_stale, mark_part_decisions_stale

    w = await _seed()
    base = "/api/v1/rfq-packages"
    try:
        async with await _client(w) as client:
            pkg = (await client.post(base, json={"decision_ids": [w["single"]]})).json()["package"]
            path = f'{base}/{pkg["id"]}'
            link = (await client.post(path + "/share", json={})).json()["share_url"]
            tomorrow = datetime.now(timezone.utc) + timedelta(days=1)
            async with eng.get_session_factory()() as s:
                await mark_org_decisions_stale(s, w["org"], reason="planned", stale_at=tomorrow)
                await s.commit()
            assert (await client.get(link)).status_code == 200
            async with eng.get_session_factory()() as s:
                if scope == "org":
                    await mark_org_decisions_stale(s, w["org"], reason="equipment_changed")
                elif scope == "part":
                    mesh = await s.scalar(text("SELECT mesh_hash FROM cost_decisions WHERE ulid=:id"),
                                          {"id": w["single"]})
                    await mark_part_decisions_stale(s, w["org"], mesh, reason="spec_changed")
                else:
                    await s.execute(text("""UPDATE part_contexts SET part_specs=part_specs ||
                        '{"general_tolerance":{"iso2768":"m"}}'::jsonb WHERE org_id=:o"""), {"o": w["org"]})
                await mark_org_decisions_stale(s, w["org"], reason="later", stale_at=tomorrow)
                await s.commit()
            assert (await client.get(link)).status_code == 404
            assert (await client.get(path + "/download.zip")).status_code == 409
            assert (await client.get(path)).json()["package"]["release_ready"] is False
            assert (await client.get(base)).json()["packages"][0]["release_ready"] is False
            row = (await client.get("/api/v1/share-links")).json()["links"][0]
            assert row["release_ready"] is False and row["can_switch_off"]
            assert (await client.delete(path + "/share")).status_code == 200
    finally:
        await _cleanup(w)


async def test_only_the_signed_supplier_order_can_leave_the_workspace(kept, monkeypatch):  # noqa: F811
    from src.services import rfq_package_service as rfq

    w = await _seed()
    base = "/api/v1/rfq-packages"
    key = w["single"]

    async def change_price(price, source):
        async with eng.get_session_factory()() as db:
            await db.execute(text(
                "UPDATE part_contexts SET buy_price=jsonb_build_object("
                "'usd_each', CAST(:price AS numeric), 'source', CAST(:source AS text)) WHERE org_id=:org"
            ), {"price": Decimal(str(price)), "source": source, "org": w["org"]})
            await db.commit()

    try:
        async with eng.get_session_factory()() as db:
            await db.execute(text(
                "UPDATE cost_decisions SET user_disposition='supplier', disposition_basis="
                "jsonb_build_object('supplier',true,'quantity',100,'price_source','you','usd_each',0.004) "
                "WHERE ulid=:key"
            ), {"key": key})
            await db.commit()
        await change_price(.004, "you")
        async with await _client(w) as client:
            async def package(order, quantity=None):
                body = {"decision_ids": [order], "include_raw_cad": True}
                if quantity is not None:
                    body["quantities"] = {order: quantity}
                made = await client.post(base, json=body)
                assert made.status_code == 201, made.text
                return f'{base}/{made.json()["package"]["id"]}'

            preview = await client.post(base + "/preview", json={"decision_ids": [key]})
            assert preview.status_code == 200
            line = preview.json()["items"][0]
            assert (line["quantity"], line["quantity_source"]) == (100, "supplier_order")
            ready = await package(key)
            other = await package(w["rechecked"], 250)
            wrong = await package(key, 500)
            assert (await client.post(wrong + "/share", json={})).status_code == 409
            link = (await client.post(ready + "/share", json={})).json()["share_url"]
            unrelated = (await client.post(other + "/share", json={})).json()["share_url"]
            assert (await client.get(link)).status_code == 200
            assert (await client.get(link + "/cad/1")).status_code == 200

            for amount, source in ((.004, "parts_list"), (.0049, "you")):
                await change_price(amount, source)
                for suffix in ("", "/download.zip", "/cad/1"):
                    assert (await client.get(link + suffix)).status_code == 404
                assert (await client.get(unrelated)).status_code == 200
                assert (await client.get(ready + "/download.zip")).status_code == 409
                assert (await client.post(ready + "/share", json={})).status_code == 409
                assert (await client.get(ready)).json()["package"]["release_ready"] is False

            draft = await package(key, 100)
            await change_price(.004, "you")
            assert (await client.post(draft + "/share", json={})).status_code == 409
            assert (await client.get(link)).status_code == 200

            async def change_during_render(*args, **kwargs):
                await change_price(.005, "you")
                return b"archive-content"

            monkeypatch.setattr(rfq, "build_zip", change_during_render)
            for path, status in ((link, 404), (ready, 409)):
                await change_price(.004, "you")
                result = await client.get(path + "/download.zip")
                assert result.status_code == status and b"archive-content" not in result.content
            assert (await client.delete(ready + "/share")).status_code == 200
            await change_price(.004, "you")
            assert (await client.get(link)).status_code == 410
            assert (await client.get(unrelated)).status_code == 200
    finally:
        await _cleanup(w)
