"""Internal RFQ drafts cannot leave on a link or a ZIP. Run only on test Postgres."""
import os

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
