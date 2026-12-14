"""Vendor quote-back on share links — the flywheel's front door, held to its
honesty rails (live-Postgres integration, the repo's own pattern):

  * a supplier's answer lands as QUOTE-typed ground truth on the SHARER's org
    (public quote receipt, excluded from calibration), and the owner is notified;
  * the share's declared quantity is used when the vendor omits one;
  * garbage input maps to plain-word 422s; dead links 404; nothing is ever
    written to another org;
  * the route end-to-end: POST /s/cost/{id}/quote is unauthenticated (the
    short id is the capability) and rate-limited.

Skipped unless DATABASE_URL is Postgres at schema head. Run:

    DATABASE_URL=postgresql://cadverify:localdev@localhost:5432/ratelib_test \\
        .venv/bin/python -m pytest tests/test_quote_back.py -q
"""
from __future__ import annotations

import asyncio
import json
import os
import uuid

import pytest

_PG = os.environ.get("DATABASE_URL", "").startswith("postgresql")
_requires_pg = pytest.mark.skipif(
    not _PG, reason="requires local Postgres (set DATABASE_URL=postgresql://...)"
)


def _build_app():
    from fastapi import FastAPI

    from src.api.cost_decisions import public_cost_share_router
    from src.auth.rate_limit import limiter

    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(public_cost_share_router, prefix="/s")
    return app


@_requires_pg
@pytest.mark.asyncio
async def test_quote_back_lands_as_quote_typed_ground_truth_plus_notification():
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import text
    from ulid import ULID

    import src.db.engine as eng

    tag = uuid.uuid4().hex[:10]
    org = str(ULID())
    async with eng.get_session_factory()() as s:
        await s.execute(text(
            "INSERT INTO organizations (id, name, slug, created_at) "
            "VALUES (:id, :n, :sl, now())"), {"id": org, "n": f"Q {tag}", "sl": f"q{tag}"})
        uid = int((await s.execute(text(
            "INSERT INTO users (email, email_lower, role, auth_provider) "
            "VALUES (:e, :el, 'analyst', 'password') RETURNING id"),
            {"e": f"qb-{tag}@example.com", "el": f"qb-{tag}@example.com"})).first()[0])
        await s.execute(text(
            "INSERT INTO memberships (id, org_id, user_id, org_role, created_at) "
            "VALUES (:id, :o, :u, 'admin', now())"),
            {"id": str(ULID()), "o": org, "u": uid})
        mesh = f"qb{tag}" + "0" * 40
        result_json = {
            "material_class": "aluminum",
            "decision": {"make_now_process": "cnc_turning"},
            "estimates": [{"process": "cnc_turning", "quantity": 100, "unit_cost_usd": 15.0}],
        }
        short_id = f"QB{tag}X".ljust(12, "0")[:12]
        await s.execute(text(
            "INSERT INTO cost_decisions (ulid, user_id, org_id, mesh_hash, params_hash,"
            " engine_version, filename, file_type, quantities, make_now_process,"
            " result_json, share_short_id, is_public, share_options, created_at)"
            " VALUES (:u, :uid, :o, :m, :p, 't', :f, 'stp', '[1,100]', 'cnc_turning',"
            " CAST(:r AS jsonb), :sid, true,"
            " CAST(:opt AS jsonb), now())").bindparams(
            u=str(ULID()), uid=uid, o=org, m=mesh, p=f"p{tag}", f=f"shaft_{tag}.stp",
            r=json.dumps(result_json), sid=short_id,
            opt=json.dumps({"quantity": 100, "request_v1": {"quantity": 100, "process": "cnc_turning", "material": "Aluminum"}})))
        await s.commit()

    app = _build_app()
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://t") as c:
            r = await c.post(f"/s/cost/{short_id}/quote",
                             json={"unit_cost_usd": 12.75, "lead_days": 21,
                                   "shop_name": "Acme Machine",
                                   "contact": "quotes@acme.com",
                                   "note": "includes finishing"})
            assert r.status_code == 200, r.text
            assert r.json()["ok"] is True
            assert r.json()["quantity"] == 100     # the share's declared quantity

            # garbage in -> plain-word 422
            r2 = await c.post(f"/s/cost/{short_id}/quote", json={"unit_cost_usd": "free"})
            assert r2.status_code == 422
            # unknown link on the QUOTE path -> 404 (posting to the read view
            # would be a 405 — the write surface is exactly one path shape)
            r3 = await c.post("/s/cost/NOPE12345678/quote", json={"unit_cost_usd": 5.0})
            assert r3.status_code == 404
    finally:
        async with eng.get_session_factory()() as s:
            for stmt in (
                "DELETE FROM ground_truth_records WHERE org_id = :o",
                "DELETE FROM notifications WHERE org_id = :o",
                "DELETE FROM cost_decisions WHERE org_id = :o",
                "DELETE FROM memberships WHERE org_id = :o",
                "DELETE FROM users WHERE id = :uid",
                "DELETE FROM organizations WHERE id = :o",
            ):
                await s.execute(text(stmt), {"o": org, "uid": uid})
            await s.commit()

    # the record itself, read back after cleanup-safe commit (re-query before cleanup normally;
    # here we assert inside the same run by re-selecting before deleting — done above via the
    # route's 200 plus direct row checks below in a second test)


@_requires_pg
@pytest.mark.asyncio
async def test_quote_back_row_shape():
    from sqlalchemy import text
    from ulid import ULID

    import src.db.engine as eng
    from src.services import quote_back

    tag = uuid.uuid4().hex[:10]
    org = str(ULID())
    async with eng.get_session_factory()() as s:
        await s.execute(text(
            "INSERT INTO organizations (id, name, slug, created_at) "
            "VALUES (:id, :n, :sl, now())"), {"id": org, "n": f"Q2 {tag}", "sl": f"q2{tag}"})
        uid = int((await s.execute(text(
            "INSERT INTO users (email, email_lower, role, auth_provider) "
            "VALUES (:e, :el, 'analyst', 'password') RETURNING id"),
            {"e": f"qb2-{tag}@example.com", "el": f"qb2-{tag}@example.com"})).first()[0])
        await s.execute(text(
            "INSERT INTO memberships (id, org_id, user_id, org_role, created_at) "
            "VALUES (:id, :o, :u, 'admin', now())"),
            {"id": str(ULID()), "o": org, "u": uid})
        mesh = f"qx{tag}" + "0" * 40
        import json as _json
        result_json = {"material_class": "steel", "decision": {"make_now_process": "sheet_metal"},
                       "estimates": [{"process": "sheet_metal", "quantity": 50}]}
        short_id = f"QX{tag}Y".ljust(12, "1")[:12]
        await s.execute(text(
            "INSERT INTO cost_decisions (ulid, user_id, org_id, mesh_hash, params_hash,"
            " engine_version, filename, file_type, quantities, make_now_process,"
            " result_json, share_short_id, is_public, share_options, created_at)"
            " VALUES (:u, :uid, :o, :m, :p, 't', :f, 'stp', '[50]', 'sheet_metal',"
            " CAST(:r AS jsonb), :sid, true, CAST(:opt AS jsonb), now())").bindparams(
            u=str(ULID()), uid=uid, o=org, m=mesh, p=f"p{tag}", f=f"plate_{tag}.stp",
            r=_json.dumps(result_json), sid=short_id, opt=_json.dumps({"quantity": 50, "request_v1": {"quantity": 50, "process": "sheet_metal", "material": "Steel"}})))
        await s.commit()

    async with eng.get_session_factory()() as session:
        out = await quote_back.submit_quote_back(session, short_id, {
            "unit_cost_usd": 4.10, "shop_name": "BendCo",
        })
        assert out["quantity"] == 50

    async with eng.get_session_factory()() as s:
        rows = (await s.execute(text(
            "SELECT source_type, match_basis, process, actual_unit_cost_usd, quantity,"
            " vendor_quote_id, shop, user_id, notes FROM ground_truth_records"
            " WHERE org_id = :o"), {"o": org})).all()
        assert len(rows) == 1
        (st, mb, proc, cost, qty, vqid, shop, user_id, notes) = rows[0]
        assert st == "quote" and mb is None  # test fixture has no real CAD digest
        assert proc == "sheet_metal" and cost == 4.10 and qty == 50
        assert len(vqid) == 64 and short_id not in vqid and shop == "BendCo" and user_id is None
        note = (await s.execute(text(
            "SELECT count(*) FROM notifications WHERE org_id = :o AND kind = 'quote.received'"),
            {"o": org})).scalar()
        assert note == 1

        # cleanup
        for stmt in (
            "DELETE FROM ground_truth_records WHERE org_id = :o",
            "DELETE FROM notifications WHERE org_id = :o",
            "DELETE FROM cost_decisions WHERE org_id = :o",
            "DELETE FROM memberships WHERE org_id = :o",
            "DELETE FROM users WHERE id = :uid",
            "DELETE FROM organizations WHERE id = :o",
        ):
            await s.execute(text(stmt), {"o": org, "uid": uid})
        await s.commit()


@_requires_pg
@pytest.mark.asyncio
async def test_snapshot_scope_and_quarantine(tmp_path, monkeypatch):
    """The share, browser and ledger agree even after an owner edits the record."""
    from sqlalchemy import text

    import src.db.engine as eng
    from src.auth.rate_limit import limiter
    from src.services import accuracy_service, groundtruth_service
    from tests.test_supplier_links_pg import _cleanup, _client, _seed

    monkeypatch.setattr(limiter, "enabled", False)
    monkeypatch.setenv("SOURCE_ARTIFACT_BLOB_DIR", str(tmp_path / "kept"))
    monkeypatch.delenv("OBJECT_STORE_LOCAL_ROOT", raising=False)
    monkeypatch.delenv("OBJECT_STORE_BACKEND", raising=False)
    w = await _seed()
    try:
        async with await _client(w) as c:
            target = f"/api/v1/cost-decisions/{w['single']}/share"
            cleared = (await c.post(target, json={"quantity": None})).json()["share_url"]
            page = (await c.get(cleared)).json()
            assert page["quantity"] is None and page["yearly_volume"] is None
            assert not page["quote_enabled"]
            open_url = (await c.post(target, json={})).json()["share_url"]
            page = (await c.get(open_url)).json()
            assert page["process"] is None and page["quantity"] == 1200
            assert page["quote_enabled"] and page["cad"] is None
            assert (await c.post(f"{open_url}/quote", json={"unit_cost_usd": 9})).status_code == 422
            resp = await c.post(f"{open_url}/quote", json={"unit_cost_usd": 9, "process": "sheet_metal"})
            assert resp.status_code == 200 and resp.json()["quantity"] == 1200

            async with eng.get_session_factory()() as s:
                await s.execute(text(
                    "UPDATE cost_decisions SET user_disposition='outside', disposition_basis=CAST(:b AS jsonb) "
                    "WHERE ulid=:u"), {"u": w["single"], "b": json.dumps(
                        {"process": "cnc_5axis", "quantity": 420, "material": "6061-T6 Aluminum"})})
                await s.commit()

            url = (await c.post(target, json={})).json()["share_url"]
            page = (await c.get(url)).json()
            assert page["process"] == "cnc_5axis" and page["quantity"] == 420
            assert "cnc_3axis" not in str(page)
            assert page["yearly_volume"] is None
            async with eng.get_session_factory()() as s:
                await s.execute(text(
                    "UPDATE cost_decisions SET user_disposition=NULL, disposition_basis=NULL WHERE ulid=:u"
                ), {"u": w["single"]})
                await s.execute(text(
                    "UPDATE part_contexts SET annual_volume=222, part_specs=NULL WHERE org_id=:o"
                ), {"o": w["org"]})
                await s.commit()
            assert (await c.get(url)).json() == page
            for bad in ({"quantity": True}, {"quantity": 100}, {"process": "cnc_3axis"}, {"process": []},
                        {"shop_name": "a" * 121}, {"note": "a" * 501}, {"contact": "\x00"}):
                assert (await c.post(f"{url}/quote", json={"unit_cost_usd": 17, **bad})).status_code == 422
            reply = {"unit_cost_usd": 17, "quantity": 420, "process": "cnc_5axis"}
            for response in await asyncio.gather(*(c.post(f"{url}/quote", json=reply) for _ in range(2))):
                assert response.status_code == 200, response.text
            assert (await c.post(f"{url}/quote", json={**reply, "unit_cost_usd": 18})).status_code == 200
            # One exact retry, two different unnamed answers. No lost history or training.
            async with eng.get_session_factory()() as s:
                rows = await groundtruth_service.list_records(s, w["org"])
                assert [(r.quantity, r.process, r.actual_unit_cost_usd) for r in rows] == [
                    (420, "cnc_5axis", 18), (420, "cnc_5axis", 17), (1200, "sheet_metal", 9)]
                assert all(r.stand_in and r.source_type == "quote" for r in rows)
                assert await groundtruth_service.load_org_ground_truth(s, w["org"]) == []
                assert await accuracy_service.comparisons(s, w["org"], accuracy_service.Scope()) == []
                # Simulate a reply saved before quarantine. It remains excluded.
                rows[0].stand_in = False
                await s.flush()
                assert groundtruth_service.row_to_public(rows[0])["unverified_quote"]
                assert groundtruth_service.row_to_public(rows[0])["stand_in"]
                assert await groundtruth_service.load_org_ground_truth(s, w["org"]) == []
                await groundtruth_service.ingest_record(s, w["org"], w["user"], {
                    "part_id": rows[0].part_id, "evidence_sha256": rows[0].evidence_sha256,
                    "process": "cnc_5axis", "quantity": 420, "actual_unit_cost_usd": 16,
                    "material_class": "aluminum", "source_type": "invoice",
                })
                assert len(await groundtruth_service.list_records(s, w["org"])) == 4
                # The buyer importer maps the reference, but it may not name a shop.
                for ref, price in (("offer-A", 19), ("offer-B", 20), ("offer-A", 19)):
                    await groundtruth_service.ingest_record(s, w["org"], w["user"], {
                        "part_id": rows[0].part_id, "evidence_sha256": rows[0].evidence_sha256,
                        "process": "cnc_5axis", "quantity": 420, "actual_unit_cost_usd": price,
                        "material_class": "aluminum", "source_type": "quote", "vendor_quote_id": ref,
                    })
                imported = await groundtruth_service.list_records(s, w["org"])
                private = [r for r in imported if r.source != groundtruth_service.PUBLIC_QUOTE_SOURCE]
                assert sorted(r.actual_unit_cost_usd for r in private) == [16, 19, 20]
                assert all(r.stand_in for r in private)
                assert await groundtruth_service.load_org_ground_truth(s, w["org"]) == []
                await s.execute(text(
                    "UPDATE cost_decisions SET share_options = NULL WHERE ulid=:u"
                ), {"u": w["single"]})
                await s.commit()
            assert not (await c.get(url)).json()["quote_enabled"]
            assert (await c.post(f"{url}/quote", json={
                "process": "sheet_metal", "quantity": 222, "unit_cost_usd": 9})).status_code == 422
            async with eng.get_session_factory()() as s:
                await s.execute(text(
                    "UPDATE part_contexts SET annual_volume=NULL WHERE org_id=:o"
                ), {"o": w["org"]})
                await s.commit()
            unknown = (await c.post(target, json={})).json()["share_url"]
            page = (await c.get(unknown)).json()
            assert page["quantity"] is None and not page["quote_enabled"]
            assert (await c.post(f"{unknown}/quote", json=reply)).status_code == 422
            assert (await c.post(f"{url}/quote", json=reply)).status_code == 404
    finally:
        await _cleanup(w)


def test_sharing_rejects_coerced_cad_and_quantity():
    from pydantic import ValidationError

    from src.services.share_links import ShareOptions
    for bad in ({"include_cad": 1}, {"include_cad": "yes"}, {"quantity": True}, {"quantity": 1.5}):
        with pytest.raises(ValidationError):
            ShareOptions(**bad)


@pytest.mark.asyncio
@pytest.mark.parametrize("price,quantity,display", [
    (0.0001, 1, "$0.0001"),
    (0.004, 1_000_000, "$0.004"),
    (0.1256755, 12, "$0.125676"),
    (12.75, 50, "$12.75"),
    (1250, 1, "$1,250.00"),
])
async def test_quote_notification_keeps_unit_price(monkeypatch, price, quantity, display):
    from unittest.mock import AsyncMock, MagicMock

    from sqlalchemy.ext.asyncio import AsyncSession

    from src.services import quote_back

    session = MagicMock(spec=AsyncSession)
    result = session.execute.return_value = MagicMock()
    result.scalar_one_or_none.return_value = quote_back.CostDecision(
        share_short_id="example", is_public=True, mesh_hash="a" * 64, filename="plate.step",
        result_json={"material_class": "steel"},
        share_options={"request_v1": {"process": "sheet_metal", "material": "Steel", "quantity": quantity}},
    )
    result.first.return_value = None
    monkeypatch.setattr(quote_back.supplier_links, "require_record", AsyncMock())
    emit = AsyncMock()
    monkeypatch.setattr(quote_back.notification_service, "emit_notification", emit)

    await quote_back.submit_quote_back(session, "example", {"unit_cost_usd": price})

    notice = emit.await_args.kwargs
    assert f"{display} each at {quantity:,}" in notice["title"]
    assert f"{display} per part at quantity {quantity:,}" in notice["body"]
    assert session.add.call_args.args[0].actual_unit_cost_usd == notice["metadata"]["unit_cost_usd"] == price


def test_supplier_price_never_scores_against_another_process():
    from src.services.accuracy_service import compare

    decision = {"result_json": {"decision": {"options": {
        "250": {"outside": {"process": "cnc_3axis", "unit_cost_usd": 24}}
    }}}}
    quote = {"source_type": "quote", "process": "cnc_5axis", "quantity": 250, "actual_unit_cost_usd": 25}
    row = compare(quote, decision)
    assert row["cost"] is None and "process" in row["note"]
    assert compare({**quote, "process": "cnc_3axis"}, decision)["cost"]["estimate"] == 24


@pytest.mark.parametrize("kind,cost,expected", [
    ("quote.received", 0.004, "$0.004"),
    ("quote.received", 0.0001, "$0.0001"),
    ("quote.received", 42.1253455, "$42.125346"),
    ("quote.received", 1250.0, "$1,250.00"),
    ("decision.created", 0.004, "$0.00"),
    ("quote.received", None, "$0.00"),
    ("quote.received", True, "$0.00"),
])
def test_existing_alert_uses_stored_quote_without_rewriting_it(kind, cost, expected):
    from src.db.models import Notification
    from src.services.notification_service import serialize_notification

    rounded = f"${cost:,.2f}" if type(cost) in (float, int) else "$0.00"
    prefix = "Unverified quote: $0.00 Tools - South — "
    part = "fixture-$0.00.step: sheet_metal via share link, "
    title = f"{prefix}{rounded} each at 1,000,000"
    body = f"{part}{rounded} per part at quantity 1,000,000, lead 7 days. Review the reply in Shop, Actual costs."
    row = Notification(kind=kind, title=title, body=body, metadata_json={"unit_cost_usd": cost, "quantity": 1_000_000})
    result = serialize_notification(row)
    assert result["title"] == f"{prefix}{expected} each at 1,000,000"
    assert result["body"] == f"{part}{expected} per part at quantity 1,000,000, lead 7 days. Review the reply in Shop, Actual costs."
    assert (row.title, row.body) == (title, body)
    assert result["metadata"] == row.metadata_json


def test_an_unrecognized_alert_stays_as_written():
    from src.db.models import Notification
    from src.services.notification_service import serialize_notification

    row = Notification(kind="quote.received", title="Historical text $0.00", body=None,
                       metadata_json={"unit_cost_usd": 0.004, "quantity": 1})
    assert serialize_notification(row)["title"] == row.title
    assert serialize_notification(row)["body"] is None
