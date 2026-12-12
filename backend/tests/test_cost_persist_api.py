"""End-to-end tests for cost-decision persistence (Phase 2 gap #3).

Covers: save-on-cost (returns id/url) + demo stays ephemeral + dedup + feature
flag; list/detail ownership (404 for others); PDF template content (cost +
crossover + assumptions + the HONEST confidence label, never "validated"); PDF
endpoint contract; JSON + CSV export; share round-trip + public sanitization
(no owner leak); compare.

Meshes are procedural (conftest fixtures); the costing layer is pure-local so no
Redis/Postgres/network is needed. WeasyPrint's system libs are unavailable in
CI, so PDF *content* is asserted at the HTML-render layer (what feeds WeasyPrint)
and the PDF *endpoint* is exercised with the renderer mocked — mirrors the
existing analysis-report PDF tests.
"""
from __future__ import annotations

import copy
import csv
import importlib
import io
import json
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient

from src.auth.require_api_key import AuthedUser, require_api_key
from src.db.engine import get_db_session
from src.db.models import CostDecision, UsageEvent


# ---------------------------------------------------------------------------
# Real cost-decision JSON (run the engine once)
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def real_result_json():
    import trimesh

    from src.api.routes import _run_cost_engine
    from src.costing import EstimateOptions, estimate_decision, report_to_dict

    mesh = trimesh.creation.box(extents=(20.0, 20.0, 20.0))
    result, m, features = _run_cost_engine(mesh, "cube.stl")
    opts = EstimateOptions(
        quantities=[50, 5000],
        material_class="polymer",
        material_class_is_user=False,
        region="US",
        region_is_user=False,
        shop=None,
        rate_overrides={},
        n_cavities=1,
        n_cavities_is_user=False,
        complexity="moderate",
        complexity_is_user=False,
    )
    report = estimate_decision(result, m, features, opts)
    # JSON round-trip so the shape matches what routes/services actually read
    # back out of JSONB (object keys become strings, e.g. recommendation["50"]).
    import json

    return json.loads(json.dumps(report_to_dict(report)))


def _make_decision(
    ulid: str,
    result_json: dict,
    *,
    user_id: int = 42,
    label: str | None = None,
    share_short_id: str | None = None,
    is_public: bool = False,
) -> CostDecision:
    dec = CostDecision(
        ulid=ulid,
        org_id="persistence-test-org",
        user_id=user_id,
        api_key_id=1,
        mesh_hash="mesh_" + ulid,
        params_hash="params_" + ulid,
        engine_version="test",
        filename="cube.stl",
        file_type="stl",
        result_json=result_json,
        make_now_process=(result_json.get("decision") or {}).get("make_now_process"),
        crossover_qty=(result_json.get("decision") or {}).get("crossover_qty"),
        quantities=result_json.get("quantities"),
        label=label,
        is_public=is_public,
        share_short_id=share_short_id,
    )
    dec.id = 1
    dec.created_at = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    return dec


# ---------------------------------------------------------------------------
# Client / override helpers (mirror test_history_api.py)
# ---------------------------------------------------------------------------


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("MAX_UPLOAD_MB", "100")
    import main

    importlib.reload(main)  # conftest re-applies the auth/DB bypass on reload
    return TestClient(main.app), main.app


def _session_returning(*, scalar_one=None, all_rows=None, first=None):
    session = AsyncMock()
    session.scalar.return_value = None  # This fixture has no tenant restrictions.
    session.add = MagicMock()
    exec_result = MagicMock()
    exec_result.scalar_one_or_none.return_value = scalar_one
    exec_result.scalars.return_value.all.return_value = all_rows or []
    exec_result.scalars.return_value.first.return_value = first
    session.execute.return_value = exec_result
    session.commit = AsyncMock()
    session.flush = AsyncMock()
    return session


def _override(app, session, user_id=42):
    async def _fake_session():
        yield session

    def _fake_user():
        return AuthedUser(user_id=user_id, api_key_id=1, key_prefix="t", role="analyst")

    app.dependency_overrides[get_db_session] = _fake_session
    app.dependency_overrides[require_api_key] = _fake_user


# ---------------------------------------------------------------------------
# Save-on-cost
# ---------------------------------------------------------------------------


def test_computed_snapshot_is_identical_across_worker_hash_seeds():
    """Identical re-uploads must retain one snapshot identity across workers."""
    import os
    from pathlib import Path
    import subprocess
    import sys

    code = """
import json
import trimesh
from src.api.routes import _run_cost_engine
from src.costing import EstimateOptions, estimate_decision, report_to_dict
mesh = trimesh.creation.box(extents=(20, 20, 20))
result, mesh, features = _run_cost_engine(mesh, "cube.stl")
report = estimate_decision(result, mesh, features, EstimateOptions(
    quantities=[1, 100], material_class="stainless", material_class_is_user=True,
))
print(json.dumps(report_to_dict(report), sort_keys=True))
"""
    reports = [subprocess.check_output(
        [sys.executable, "-c", code], cwd=Path(__file__).resolve().parents[1],
        env=dict(os.environ, PYTHONHASHSEED=str(seed)), text=True,
    ) for seed in (1, 2)]
    assert reports[0] == reports[1], "same evidence acquired a different snapshot identity"


def _post_cost(client, path, name, data, **form):
    return client.post(
        path,
        files={"file": (name, data, "application/octet-stream")},
        data=form,
    )


def test_validate_cost_persists_and_returns_saved(client, cube_10mm, stl_bytes_of):
    cl, _ = client
    r = _post_cost(cl, "/api/v1/validate/cost", "cube.stl", stl_bytes_of(cube_10mm),
                   qty="50,5000", material_class="polymer", region="US")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "OK"
    # The flagship decision now leaves a durable artifact pointer.
    assert "saved" in body, "authed cost decision must persist and return {id,url}"
    assert body["saved"]["id"]
    assert body["saved"]["url"] == f"/api/v1/cost-decisions/{body['saved']['id']}"

    # Honesty preserved in the persisted dict: confidence is assumption-based,
    # never laundered into a validated/certified number.
    ci = body["estimates"][0]["confidence"]
    assert ci["validated"] is False
    assert "not yet validated" in ci["label"]


def test_validate_cost_demo_is_ephemeral(client, cube_10mm, stl_bytes_of):
    cl, _ = client
    r = _post_cost(cl, "/api/v1/validate/cost/demo", "cube.stl", stl_bytes_of(cube_10mm),
                   qty="50,5000", material_class="polymer")
    assert r.status_code == 200, r.text
    # Demo path must NOT persist (honest to its docstring).
    assert "saved" not in r.json()


def test_cost_saved_pointer_tracks_units_and_engine_version(client, cube_10mm, stl_bytes_of, monkeypatch):
    """Re-costing must not link a new live result to an incompatible old receipt."""
    from types import SimpleNamespace
    import src
    from src.services import cost_decision_service

    stored = {}

    async def persist(session, user, **kwargs):
        key = (kwargs["mesh_hash"], kwargs["params_hash"])
        if key not in stored:
            stored[key] = SimpleNamespace(ulid=str(len(stored)), result_json=kwargs["result_json"])
        return stored[key]

    monkeypatch.setattr(cost_decision_service, "persist_cost_decision", persist)
    cl, _ = client
    data = stl_bytes_of(cube_10mm)

    def cost(units):
        response = _post_cost(cl, "/api/v1/validate/cost", "cube.stl", data, units=units)
        assert response.status_code == 200, response.text
        return response.json()

    mm, inch, repeat = cost("mm"), cost("inch"), cost("mm")
    assert mm["geometry"] != inch["geometry"]
    assert mm["saved"]["id"] != inch["saved"]["id"]
    assert mm["saved"]["id"] == repeat["saved"]["id"]
    monkeypatch.setattr(src, "__version__", "next-analysis-version")
    assert cost("mm")["saved"]["id"] != mm["saved"]["id"]


def test_validate_cost_flag_off_does_not_persist(
    client, cube_10mm, stl_bytes_of, monkeypatch
):
    monkeypatch.setenv("COST_PERSIST_ENABLED", "false")
    cl, _ = client
    r = _post_cost(cl, "/api/v1/validate/cost", "cube.stl", stl_bytes_of(cube_10mm),
                   qty="50,5000", material_class="polymer")
    assert r.status_code == 200, r.text
    assert "saved" not in r.json()


def test_validate_cost_persist_failure_is_graceful_and_observable(
    client, cube_10mm, stl_bytes_of, caplog
):
    """A broken persist must still degrade gracefully (200, no `saved`) —
    but the failure must no longer be silent: a WARNING log line carrying
    the exception, plus a queryable `usage_events` row (CORE-hygiene #2)."""
    cl, app = client
    session = _session_returning()
    # First flush (the real persist attempt) blows up; second flush (our own
    # best-effort usage-event write) succeeds so we can assert it happened.
    session.flush = AsyncMock(side_effect=[RuntimeError("db exploded"), None])
    _override(app, session)

    with caplog.at_level("WARNING", logger="cadverify.cost_decision_service"):
        r = _post_cost(cl, "/api/v1/validate/cost", "cube.stl", stl_bytes_of(cube_10mm),
                       qty="50,5000", material_class="polymer", region="US")

    # Graceful degrade unchanged: still 200, still a full decision, just unsaved.
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "OK"
    assert "saved" not in body

    # Observable #1: a WARNING log line naming the exception (was silent before).
    warnings = [rec for rec in caplog.records if rec.levelname == "WARNING"]
    assert any("Cost-decision persistence failed" in rec.getMessage() for rec in warnings)
    assert any("db exploded" in rec.getMessage() for rec in warnings)

    # Observable #2: a usage_events row so the failure rate is queryable, not
    # just grep-able in logs.
    added_events = [
        c.args[0] for c in session.add.call_args_list
        if isinstance(c.args[0], UsageEvent)
    ]
    assert len(added_events) == 1
    assert added_events[0].event_type == "cost_persist_failed"
    assert added_events[0].user_id == 42

    # The session was rolled back before the usage-event write (the failed
    # flush left the transaction unusable otherwise).
    assert session.rollback.await_count >= 1


async def _run_persist(session, result_json, user_id=42):
    from src.services.cost_decision_service import persist_cost_decision

    user = AuthedUser(user_id=user_id, api_key_id=1, key_prefix="t", role="analyst")
    return await persist_cost_decision(
        session,
        user,
        mesh_hash="abc",
        params_hash="p1",
        engine_version="test",
        filename="cube.stl",
        file_type="stl",
        result_json=result_json,
    )


def test_persist_dedup_returns_existing(real_result_json):
    import asyncio

    existing = _make_decision("01EXISTING000000000000000", real_result_json)
    session = _session_returning(first=existing)  # dedup lookup finds a row
    session.add = MagicMock()

    got = asyncio.get_event_loop().run_until_complete(
        _run_persist(session, real_result_json)
    )
    assert got is existing
    session.add.assert_not_called()  # no duplicate insert


def test_persist_denormalizes_columns(real_result_json):
    import asyncio

    session = _session_returning(first=None)
    added = {}

    def _add(obj):
        added["obj"] = obj

    session.add = _add

    got = asyncio.get_event_loop().run_until_complete(
        _run_persist(session, real_result_json)
    )
    assert got.make_now_process == real_result_json["decision"]["make_now_process"]
    assert got.crossover_qty == real_result_json["decision"]["crossover_qty"]
    assert got.quantities == real_result_json["quantities"]


# ---------------------------------------------------------------------------
# List / detail (ownership)
# ---------------------------------------------------------------------------


def test_list_cost_decisions(client, real_result_json):
    cl, app = client
    rows = [_make_decision(f"01ROW{str(i).zfill(20)}", real_result_json) for i in range(3)]
    _override(app, _session_returning(all_rows=rows))

    r = cl.get("/api/v1/cost-decisions")
    assert r.status_code == 200
    body = r.json()
    assert len(body["cost_decisions"]) == 3
    item = body["cost_decisions"][0]
    assert item["make_now_process"]
    assert "crossover_qty" in item
    assert item["quantities"] == [50, 5000]
    assert item["approval_status"] == "unreviewed"
    assert item["approved_at"] is None
    assert item["is_stale"] is False
    assert item["stale_reason"] is None
    assert item["user_disposition"] is None
    assert item["user_disposition_label"] is None
    assert body["has_more"] is False


def test_list_pagination_has_more(client, real_result_json):
    cl, app = client
    rows = [_make_decision(f"01P{str(i).zfill(22)}", real_result_json) for i in range(11)]
    _override(app, _session_returning(all_rows=rows))
    r = cl.get("/api/v1/cost-decisions?limit=10")
    assert r.status_code == 200
    body = r.json()
    assert len(body["cost_decisions"]) == 10
    assert body["has_more"] is True
    assert body["next_cursor"] is not None


def test_list_requires_auth(client):
    cl, app = client
    # Remove the autouse bypass so the real require_api_key runs.
    app.dependency_overrides.pop(require_api_key, None)
    r = cl.get("/api/v1/cost-decisions", headers={})
    assert r.status_code == 401


def test_detail_owner_ok(client, real_result_json):
    cl, app = client
    dec = _make_decision("01DETAIL0000000000000000A", real_result_json, user_id=42)
    _override(app, _session_returning(scalar_one=dec), user_id=42)
    r = cl.get("/api/v1/cost-decisions/01DETAIL0000000000000000A")
    assert r.status_code == 200
    body = r.json()
    assert body["id"] == "01DETAIL0000000000000000A"
    assert body["result"]["status"] == "OK"
    assert body["make_now_process"]
    assert body["mesh_hash"] == dec.mesh_hash
    assert body["approval_status"] == "unreviewed"
    assert body["is_stale"] is False
    assert body["user_disposition"] is None


def _member_may_sign_off(monkeypatch):
    """The mocked session has no membership row; state the org's sign-off rule."""
    from src.services import signoff_service

    async def _role(*_a, **_k):
        return "member"

    monkeypatch.setattr(signoff_service, "get_role", _role)
    monkeypatch.setattr(signoff_service, "org_role_of", _role)

    async def _names(*_a, **_k):
        return {}

    monkeypatch.setattr(signoff_service, "names_for", _names)


def test_approve_and_reopen_cost_decision(client, real_result_json, monkeypatch):
    _member_may_sign_off(monkeypatch)
    cl, app = client
    dec = _make_decision("01APPROVE000000000000000A", real_result_json, user_id=42)
    _override(app, _session_returning(scalar_one=dec), user_id=42)

    r = cl.post(
        "/api/v1/cost-decisions/01APPROVE000000000000000A/approve",
        json={"note": "Approved for RFQ packet"},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["approval_status"] == "approved"
    assert body["approved_by_user_id"] == 42
    assert body["approved_at"] is not None
    assert body["approval_note"] == "Approved for RFQ packet"
    assert dec.result_json["status"] == "OK"  # signoff never mutates the artifact

    r = cl.delete("/api/v1/cost-decisions/01APPROVE000000000000000A/approve")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["approval_status"] == "unreviewed"
    assert body["approved_by_user_id"] is None
    assert body["approved_at"] is None
    assert body["approval_note"] is None


def test_approval_note_boundary_is_exact_and_overflow_is_rejected(
    client, real_result_json, monkeypatch
):
    _member_may_sign_off(monkeypatch)
    cl, app = client
    dec = _make_decision("01APPROVELIMIT000000000000A", real_result_json, user_id=42)
    _override(app, _session_returning(scalar_one=dec), user_id=42)
    exact_note = "L" * 1000

    accepted = cl.post(
        "/api/v1/cost-decisions/01APPROVELIMIT000000000000A/approve",
        json={"note": exact_note},
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["approval_note"] == exact_note
    assert dec.approval_note == exact_note

    rejected = cl.post(
        "/api/v1/cost-decisions/01APPROVELIMIT000000000000A/approve",
        json={"note": "X" * 1001},
    )
    assert rejected.status_code == 422, rejected.text
    error = rejected.json()
    assert error["code"] == "VALIDATION_ERROR"
    assert "string_too_long" in error["message"]
    assert "('body', 'note')" in error["message"]
    assert "'max_length': 1000" in error["message"]
    assert dec.approval_note == exact_note


def test_approval_note_limit_is_documented_in_openapi(client):
    cl, _ = client
    schema = cl.get("/openapi.json").json()["components"]["schemas"]["ApprovalBody"]
    note_schema = next(
        item for item in schema["properties"]["note"]["anyOf"] if item.get("type") == "string"
    )
    assert note_schema["maxLength"] == 1000


def test_four_way_disposition_persists_withdraws_and_preserves_engine_artifact(
    client, real_result_json
):
    cl, app = client
    owned = copy.deepcopy(real_result_json)
    owned["verification"] = {"per_route": {owned["decision"]["make_now_process"]: {"verdict": "makeable_in_house"}}}
    dec = _make_decision("01DISPOSITION0000000000000A", owned, user_id=42)
    original_artifact = copy.deepcopy(dec.result_json)
    session = _session_returning(scalar_one=dec)
    _override(app, session, user_id=42)

    labels = {
        "inhouse": "Make in-house",
        "outside": "Make outside",
        "acquire": "Acquire capability",
        "redesign": "Redesign",
    }
    for disposition, label in labels.items():
        r = cl.put(
            "/api/v1/cost-decisions/01DISPOSITION0000000000000A/disposition",
            json={"disposition": disposition, "note": "Use this route"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["user_disposition"] == disposition
        assert body["user_disposition_label"] == label
        assert body["disposition_note"] == "Use this route"
        assert body["disposition_updated_by_user_id"] == 42
        assert body["disposition_updated_at"] is not None
        assert dec.result_json == original_artifact

    withdrawn = cl.put(
        "/api/v1/cost-decisions/01DISPOSITION0000000000000A/disposition",
        json={"disposition": None, "note": "ignored while withdrawn"},
    )
    assert withdrawn.status_code == 200, withdrawn.text
    assert withdrawn.json()["user_disposition"] is None
    assert withdrawn.json()["user_disposition_label"] is None
    assert withdrawn.json()["disposition_note"] is None
    assert dec.result_json == original_artifact


def test_keep_buying_from_our_supplier_records_the_quantity_and_todays_price(client, real_result_json, monkeypatch):
    """op-08: the outcome the pilot tester couldn't record. A buy outcome, no route of ScaleCAD's."""
    from types import SimpleNamespace

    from src.services import part_context_service as pcs

    cl, app = client
    dec = _make_decision("01DISPSUPPLIER00000000000A", copy.deepcopy(real_result_json), user_id=42)
    dec.org_id = "org_supplier"
    _override(app, _session_returning(scalar_one=dec), user_id=42)

    async def ctx(_session, _org, _key):
        return SimpleNamespace(buy_price={"usd_each": 8.66, "source": "parts_list"}, annual_volume=200)

    monkeypatch.setattr(pcs, "get_context", ctx)
    url = f"/api/v1/cost-decisions/{dec.ulid}/disposition"
    r = cl.put(url, json={"disposition": "supplier", "quantity": 200, "note": "Supplier holds the anodize line"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user_disposition"] == "supplier"
    assert body["user_disposition_label"] == "Keep buying from our supplier"
    assert body["disposition_basis"] == {"supplier": True, "quantity": 200, "usd_each": 8.66,
                                         "price_source": "parts_list"}
    # Without a quantity: the part's yearly quantity. A process of ScaleCAD's isn't one.
    dec.user_disposition = None
    dec.disposition_basis = None
    assert cl.put(url, json={"disposition": "supplier"}).json()["disposition_basis"]["quantity"] == 200
    assert cl.put(url, json={"disposition": "supplier", "process": "cnc_3axis"}).status_code == 400
    assert dec.result_json == real_result_json


def test_disposition_binds_exact_quantity_and_checks_its_owned_route(client, real_result_json):
    cl, app = client
    report = copy.deepcopy(real_result_json)
    first = next(e for e in report["estimates"] if e["quantity"] == 50 and e["dfm_ready"])
    second = next(e for e in report["estimates"] if e["quantity"] == 5000 and e["dfm_ready"] and e["process"] != first["process"])
    report["decision"].update(make_now_process=first["process"], make_now_material=first["material"], recommendation={"50": first, "5000": second})
    report["verification"] = {"verdict": "makeable_in_house", "per_route": {
        first["process"]: {"verdict": "makeable_in_house"},
        second["process"]: {"verdict": "makeable_outsource_only"},
    }}
    dec = _make_decision("01DISPBASIS000000000000000A", report)
    session = _session_returning(scalar_one=dec)
    _override(app, session)
    url = f"/api/v1/cost-decisions/{dec.ulid}/disposition"
    original = copy.deepcopy(report)

    rejected = cl.put(url, json={"disposition": "inhouse", "quantity": 5000})
    assert rejected.status_code == 409, rejected.text
    assert dec.user_disposition is None
    for quantity in [0, True, 50.5, 100]:
        assert cl.put(url, json={"disposition": "outside", "quantity": quantity}).status_code in (409, 422)
    saved = cl.put(url, json={"disposition": "outside", "quantity": 5000, "note": "Supplier"})
    assert saved.status_code == 200, saved.text
    basis = {k: second[k] for k in ("process", "material", "quantity")}
    assert saved.json()["disposition_basis"] == basis
    assert dec.disposition_basis == basis
    detail = cl.get(f"/api/v1/cost-decisions/{dec.ulid}").json()
    assert detail["disposition_basis"] == basis
    edited = cl.put(url, json={"disposition": "outside", "note": "Updated supplier"})
    assert edited.json()["disposition_basis"] == basis
    dec.approval_status = "approved"
    switched = cl.put(url, json={"disposition": "outside", "quantity": 50, "note": "Updated supplier"})
    assert switched.json()["approval_status"] == "unreviewed"
    assert switched.json()["disposition_basis"] == {k: first[k] for k in basis}
    committed = session.commit.await_count
    repeated = cl.put(url, json={"disposition": "outside", "quantity": 50, "note": "Updated supplier"})
    assert repeated.status_code == 200 and session.commit.await_count == committed
    assert cl.put(url, json={"disposition": "inhouse", "quantity": 50}).status_code == 200
    report["verification"]["per_route"].pop(first["process"])
    assert cl.put(url, json={"disposition": "inhouse", "quantity": 50}).status_code == 409
    report["verification"] = original["verification"]
    withdrawn = cl.put(url, json={"disposition": None})
    assert withdrawn.json()["disposition_basis"] is None
    assert dec.result_json == original


def test_blocked_route_cannot_be_recorded_as_unqualified_make_inhouse(
    client, real_result_json
):
    cl, app = client
    blocked = copy.deepcopy(real_result_json)
    process = blocked["decision"]["make_now_process"]
    selected = next(
        estimate for estimate in blocked["estimates"] if estimate["process"] == process
    )
    selected["dfm_ready"] = False
    selected["dfm_verdict"] = "fail"
    selected["dfm_blockers"] = ["Part exceeds the selected route envelope"]
    dec = _make_decision("01BLOCKEDDISPOSITION0000000A", blocked, user_id=42)
    _override(app, _session_returning(scalar_one=dec), user_id=42)

    rejected = cl.put(
        f"/api/v1/cost-decisions/{dec.ulid}/disposition",
        json={"disposition": "inhouse", "note": "Ignore the engine"},
    )
    assert rejected.status_code == 409, rejected.text
    assert "verify revised CAD" in rejected.json()["message"]
    assert dec.user_disposition is None

    redesign = cl.put(
        f"/api/v1/cost-decisions/{dec.ulid}/disposition",
        json={"disposition": "redesign", "note": "Revise the envelope"},
    )
    assert redesign.status_code == 200, redesign.text
    assert redesign.json()["user_disposition"] == "redesign"


def test_disposition_change_reopens_prior_approval(client, real_result_json):
    cl, app = client
    dec = _make_decision("01DISPREOPEN00000000000000A", real_result_json, user_id=42)
    dec.approval_status = "approved"
    dec.approved_by_user_id = 42
    dec.approved_at = datetime(2026, 7, 13, 12, 0, tzinfo=timezone.utc)
    dec.approval_note = "Approved old path"
    _override(app, _session_returning(scalar_one=dec), user_id=42)

    r = cl.put(
        "/api/v1/cost-decisions/01DISPREOPEN00000000000000A/disposition",
        json={"disposition": "outside"},
    )

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user_disposition"] == "outside"
    assert body["approval_status"] == "unreviewed"
    assert body["approved_by_user_id"] is None
    assert body["approved_at"] is None
    assert body["approval_note"] is None


@pytest.mark.parametrize("disposition", ["outside", "inhouse"])
def test_disposition_note_edit_reopens_signoff_and_empty_edit_clears_note(
    client, real_result_json, disposition
):
    cl, app = client
    dec = _make_decision("01DISPNOTEEDIT000000000000A", real_result_json, user_id=42)
    dec.user_disposition = disposition
    dec.disposition_note = "Original supplier rationale"
    dec.disposition_updated_at = datetime(2026, 7, 13, 11, 0, tzinfo=timezone.utc)
    dec.disposition_updated_by_user_id = 42
    dec.approval_status = "approved"
    dec.approved_by_user_id = 42
    dec.approved_at = datetime(2026, 7, 13, 12, 0, tzinfo=timezone.utc)
    dec.approval_note = "Signed supplier route"
    _override(app, _session_returning(scalar_one=dec), user_id=42)
    path = "/api/v1/cost-decisions/01DISPNOTEEDIT000000000000A/disposition"
    special = 'Supplier α/β — “quoted” <tag> & gears ⚙️\nLine 2: $3.80/unit'

    edited = cl.put(
        path,
        json={"disposition": disposition, "note": special},
    )

    assert edited.status_code == 200, edited.text
    body = edited.json()
    assert body["user_disposition"] == disposition
    assert body["disposition_basis"] is None  # A legacy note edit must not invent a route.
    assert body["disposition_note"] == special
    assert body["approval_status"] == "unreviewed"
    assert body["approved_by_user_id"] is None
    assert body["approved_at"] is None
    assert body["approval_note"] is None

    cleared = cl.put(
        path,
        json={"disposition": disposition, "note": "  \n  "},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["user_disposition"] == disposition
    assert cleared.json()["disposition_basis"] is None
    assert cleared.json()["disposition_note"] is None


def test_disposition_identical_put_is_idempotent(client, real_result_json):
    cl, app = client
    dec = _make_decision("01DISPIDEMPOTENT00000000000A", real_result_json, user_id=42)
    session = _session_returning(scalar_one=dec)
    _override(app, session, user_id=42)
    path = "/api/v1/cost-decisions/01DISPIDEMPOTENT00000000000A/disposition"

    first = cl.put(path, json={"disposition": "redesign", "note": "Rev B"})
    first_timestamp = first.json()["disposition_updated_at"]
    second = cl.put(path, json={"disposition": "redesign", "note": "Rev B"})

    assert first.status_code == second.status_code == 200
    assert second.json()["disposition_updated_at"] == first_timestamp
    assert session.commit.await_count == 1


def test_disposition_validation_and_note_limit_are_enforced(client, real_result_json):
    cl, app = client
    dec = _make_decision("01DISPVALIDATION0000000000A", real_result_json, user_id=42)
    _override(app, _session_returning(scalar_one=dec), user_id=42)
    path = "/api/v1/cost-decisions/01DISPVALIDATION0000000000A/disposition"

    invalid = cl.put(path, json={"disposition": "maybe"})
    overflow = cl.put(
        path,
        json={"disposition": "inhouse", "note": "X" * 1001},
    )
    exact = cl.put(
        path,
        json={"disposition": "outside", "note": "X" * 1000},
    )

    assert invalid.status_code == 422
    assert overflow.status_code == 422
    assert exact.status_code == 200
    assert exact.json()["disposition_note"] == "X" * 1000


def test_disposition_contract_is_documented_in_openapi(client):
    cl, _ = client
    schema = cl.get("/openapi.json").json()["components"]["schemas"]["DispositionBody"]
    disposition_schema = next(
        item
        for item in schema["properties"]["disposition"]["anyOf"]
        if "enum" in item
    )
    assert disposition_schema["enum"] == [
        "inhouse",
        "outside",
        "acquire",
        "redesign",
        "supplier",
    ]
    note_schema = next(
        item for item in schema["properties"]["note"]["anyOf"] if item.get("type") == "string"
    )
    assert note_schema["maxLength"] == 1000


def _route_choice_decision(real_result_json, ulid):
    report = copy.deepcopy(real_result_json)
    rec = report["decision"]["recommendation"]["50"]
    chosen = next(
        e for e in report["estimates"]
        if e["quantity"] == 50 and e["dfm_ready"] and e["dfm_verdict"] != "fail"
        and not e["dfm_blockers"] and e["process"] != rec["process"]
    )
    blocked = next(e for e in report["estimates"] if e["quantity"] == 50 and e["dfm_verdict"] == "fail")
    report["verification"] = {"verdict": "makeable_in_house", "per_route": {
        chosen["process"]: {"verdict": "makeable_in_house"},
        rec["process"]: {"verdict": "makeable_outsource_only"},
    }}
    return report, rec, chosen, blocked, _make_decision(ulid, report)


def test_disposition_records_the_route_the_user_chose(client, real_result_json):
    cl, app = client
    report, rec, chosen, _blocked, dec = _route_choice_decision(real_result_json, "01DISPROUTECHOSEN000000000A")
    session = _session_returning(scalar_one=dec)
    _override(app, session)
    url = f"/api/v1/cost-decisions/{dec.ulid}/disposition"
    original = copy.deepcopy(report)
    basis = {"process": chosen["process"], "material": chosen["material"], "quantity": 50}

    saved = cl.put(url, json={"disposition": "outside", "quantity": 50, "process": chosen["process"],
                              "material": chosen["material"], "note": "Second source"})
    assert saved.status_code == 200, saved.text
    assert saved.json()["disposition_basis"] == basis
    assert dec.disposition_basis == basis
    # The material may be omitted when the process is costed in one material only.
    by_process = cl.put(url, json={"disposition": "outside", "quantity": 50, "process": chosen["process"],
                                   "note": "Second source"})
    assert by_process.status_code == 200 and by_process.json()["disposition_basis"] == basis
    # A note-only edit keeps the chosen route instead of snapping back to the cheapest.
    edited = cl.put(url, json={"disposition": "outside", "note": "Updated"})
    assert edited.status_code == 200 and edited.json()["disposition_basis"] == basis
    # Changing the outcome keeps the route and checks it: this route fits a machine you own.
    inhouse = cl.put(url, json={"disposition": "inhouse", "note": "Updated"})
    assert inhouse.status_code == 200, inhouse.text
    assert inhouse.json()["disposition_basis"] == basis
    # The cheapest route has no owned machine, so it can't be recorded in-house.
    refused = cl.put(url, json={"disposition": "inhouse", "quantity": 50, "process": rec["process"]})
    assert refused.status_code == 409, refused.text
    assert dec.disposition_basis == basis
    # The original body (quantity only) still records the engine's recommendation.
    legacy = cl.put(url, json={"disposition": "outside", "quantity": 50})
    assert legacy.status_code == 200
    assert legacy.json()["disposition_basis"] == {"process": rec["process"], "material": rec["material"], "quantity": 50}
    assert dec.result_json == original


def test_chosen_route_must_be_an_estimate_of_this_decision(client, real_result_json):
    cl, app = client
    report, _rec, chosen, _blocked, dec = _route_choice_decision(real_result_json, "01DISPROUTEUNKNOWN00000000A")
    _override(app, _session_returning(scalar_one=dec))
    url = f"/api/v1/cost-decisions/{dec.ulid}/disposition"

    for body in (
        {"disposition": "outside", "quantity": 50, "process": "laser_magic"},
        {"disposition": "outside", "quantity": 100, "process": chosen["process"]},
        {"disposition": "outside", "quantity": 50, "process": chosen["process"], "material": "Unobtainium"},
    ):
        r = cl.put(url, json=body)
        assert r.status_code == 409, (body, r.text)
    assert cl.put(url, json={"disposition": "outside", "quantity": 50, "material": chosen["material"]}).status_code == 400
    assert cl.put(url, json={"disposition": "outside", "quantity": 50, "process": ""}).status_code == 422
    assert cl.put(url, json={"disposition": "outside", "quantity": 50, "process": "x" * 65}).status_code == 422
    assert dec.user_disposition is None

    # The same process costed in two materials needs the material named.
    twin = copy.deepcopy(chosen)
    twin["material"] = chosen["material"] + " (alt)"
    report["estimates"].append(twin)
    ambiguous = cl.put(url, json={"disposition": "outside", "quantity": 50, "process": chosen["process"]})
    assert ambiguous.status_code == 409
    named = cl.put(url, json={"disposition": "outside", "quantity": 50, "process": chosen["process"],
                              "material": twin["material"]})
    assert named.status_code == 200, named.text
    assert named.json()["disposition_basis"]["material"] == twin["material"]


def test_chosen_route_respects_dfm_and_service_conditions(client, real_result_json):
    cl, app = client
    _report, _rec, chosen, blocked, dec = _route_choice_decision(real_result_json, "01DISPROUTERULES000000000A")
    _override(app, _session_returning(scalar_one=dec))
    url = f"/api/v1/cost-decisions/{dec.ulid}/disposition"
    route = {"quantity": 50, "process": blocked["process"], "material": blocked["material"]}

    outside = cl.put(url, json={"disposition": "outside", **route})
    assert outside.status_code == 409 and "as drawn" in outside.json()["message"]
    inhouse = cl.put(url, json={"disposition": "inhouse", **route})
    assert inhouse.status_code == 409
    redesign = cl.put(url, json={"disposition": "redesign", "note": "Add draft", **route})
    assert redesign.status_code == 200, redesign.text
    assert redesign.json()["disposition_basis"] == {"process": blocked["process"], "material": blocked["material"], "quantity": 50}

    chosen["environment_excluded"] = True  # the record's own estimate, ruled out by the conditions
    for disposition in ("outside", "acquire", "redesign"):
        r = cl.put(url, json={"disposition": disposition, "quantity": 50, "process": chosen["process"]})
        assert r.status_code == 409, (disposition, r.text)
        assert "service conditions" in r.json()["message"]
    assert dec.user_disposition == "redesign"


@pytest.mark.asyncio
async def test_mark_org_decisions_stale_dispatches_update():
    from src.services import cost_decision_service as svc

    session = AsyncMock()
    result = MagicMock()
    result.rowcount = 7
    session.execute.return_value = result
    when = datetime(2026, 7, 7, 12, 0, 0, tzinfo=timezone.utc)

    count = await svc.mark_org_decisions_stale(
        session,
        "org_123",
        reason="rate_library_published:v2",
        stale_at=when,
    )

    assert count == 7
    session.execute.assert_awaited_once()


def test_detail_wrong_user_is_404(client):
    cl, app = client
    # user_id filter yields no row for another user -> 404 (never 403)
    _override(app, _session_returning(scalar_one=None), user_id=99)
    r = cl.get("/api/v1/cost-decisions/01SOMEONEELSE00000000000")
    assert r.status_code == 404


def test_detail_nonexistent_is_404(client):
    cl, app = client
    _override(app, _session_returning(scalar_one=None))
    r = cl.get("/api/v1/cost-decisions/01NOPE00000000000000000AA")
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# Export JSON / CSV
# ---------------------------------------------------------------------------


def test_export_json(client, real_result_json):
    cl, app = client
    dec = _make_decision("01JSON000000000000000000A", real_result_json)
    _override(app, _session_returning(scalar_one=dec))
    r = cl.get("/api/v1/cost-decisions/01JSON000000000000000000A/export.json")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/json")
    assert "attachment" in r.headers["content-disposition"]
    body = r.json()
    assert body["status"] == "OK"
    assert body["governance"] == {
        "approval_status": "unreviewed",
        "approved_by_user_id": None,
        "approved_at": None,
        "approval_note": None,
        "is_stale": False,
        "stale_at": None,
        "stale_reason": None,
        "user_disposition": None,
        "user_disposition_label": None,
        "disposition_note": None,
        "disposition_basis": None,
        "disposition_updated_at": None,
        "disposition_updated_by_user_id": None,
    }


def test_export_csv_has_honest_columns(client, real_result_json):
    cl, app = client
    dec = _make_decision("01CSV0000000000000000000A", real_result_json)
    _override(app, _session_returning(scalar_one=dec))
    r = cl.get("/api/v1/cost-decisions/01CSV0000000000000000000A/export.csv")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    text = r.text
    # Header + honesty columns present
    assert "unit_cost_usd" in text
    assert "confidence_validated" in text
    assert "confidence_label" in text
    # Assumption-based band value carried through, never "validated"
    assert "assumption-based, not yet validated" in text
    assert "False" in text  # confidence_validated column value


def test_exports_preserve_exact_approval_governance(client, real_result_json):
    cl, app = client
    dec = _make_decision("01GOVEXPORT00000000000000A", real_result_json)
    note = 'QA edit α/β — “quoted” <tag> & gears ⚙️\nLine 2: $3.80/unit'
    approved_at = datetime(2026, 7, 13, 4, 10, 5, tzinfo=timezone.utc)
    dec.approval_status = "approved"
    dec.approved_by_user_id = 42
    dec.approved_at = approved_at
    dec.approval_note = note
    dec.user_disposition = "outside"
    dec.disposition_note = "Supplier route selected"
    dec.disposition_basis = {"process": "mjf", "material": "PA12", "quantity": 5000}
    dec.disposition_updated_at = approved_at
    dec.disposition_updated_by_user_id = 42
    _override(app, _session_returning(scalar_one=dec))

    json_response = cl.get(
        "/api/v1/cost-decisions/01GOVEXPORT00000000000000A/export.json"
    )
    assert json_response.status_code == 200
    governance = json_response.json()["governance"]
    assert governance["approval_status"] == "approved"
    assert governance["approved_by_user_id"] == 42
    assert governance["approved_at"] == approved_at.isoformat()
    assert governance["approval_note"] == note
    assert governance["user_disposition"] == "outside"
    assert governance["user_disposition_label"] == "Make outside"
    assert governance["disposition_note"] == "Supplier route selected"
    assert governance["disposition_basis"] == dec.disposition_basis

    csv_response = cl.get(
        "/api/v1/cost-decisions/01GOVEXPORT00000000000000A/export.csv"
    )
    assert csv_response.status_code == 200
    rows = list(csv.DictReader(io.StringIO(csv_response.text)))
    assert rows
    assert all(row["approval_status"] == "approved" for row in rows)
    assert all(row["approved_by_user_id"] == "42" for row in rows)
    assert all(row["approved_at"] == approved_at.isoformat() for row in rows)
    assert all(row["approval_note"] == note for row in rows)
    assert all(row["user_disposition"] == "outside" for row in rows)
    assert all(row["user_disposition_label"] == "Make outside" for row in rows)
    assert all(row["disposition_note"] == "Supplier route selected" for row in rows)
    import json
    assert all(json.loads(row["disposition_basis"]) == dec.disposition_basis for row in rows)

    from src.services.cost_pdf_service import render_cost_html

    html = render_cost_html(dec)
    assert "Decision Governance" in html
    assert "Outcome basis:" in html and "quantity 5000" in html and "PA12" in html
    assert "Status:</strong> approved" in html
    assert "Signed by:</strong> User 42" in html
    assert approved_at.isoformat() in html
    # JSON/CSV above preserve the exact emoji presentation selector. The PDF
    # intentionally uses the inline text glyph so WeasyPrint cannot float the
    # selector outside the governance note.
    assert "QA edit α/β — “quoted” &lt;tag&gt; &amp; gears ⚙" in html
    assert "gears ⚙️" not in html
    assert "\nLine 2: $3.80/unit" in html
    assert "Recorded outcome:</strong> Make outside" in html
    assert "Outcome note:</strong>\nSupplier route selected" in html


def test_csv_export_neutralizes_formula_injection_without_mutating_json(
    client, real_result_json
):
    """Human-authored governance notes remain text when opened in a spreadsheet."""
    cl, app = client
    dec = _make_decision("01CSVFORMULA0000000000000A", real_result_json)
    approval_note = " \t=HYPERLINK(\"https://attacker.invalid\",\"open\")"
    disposition_note = "+SUM(1,1)"
    dec.approval_note = approval_note
    dec.disposition_note = disposition_note
    _override(app, _session_returning(scalar_one=dec))

    json_response = cl.get(
        "/api/v1/cost-decisions/01CSVFORMULA0000000000000A/export.json"
    )
    assert json_response.status_code == 200
    assert json_response.json()["governance"]["approval_note"] == approval_note
    assert json_response.json()["governance"]["disposition_note"] == disposition_note

    csv_response = cl.get(
        "/api/v1/cost-decisions/01CSVFORMULA0000000000000A/export.csv"
    )
    assert csv_response.status_code == 200
    rows = list(csv.DictReader(io.StringIO(csv_response.text)))
    assert rows
    assert all(row["approval_note"] == "'" + approval_note for row in rows)
    assert all(row["disposition_note"] == "'" + disposition_note for row in rows)


# ---------------------------------------------------------------------------
# PDF: endpoint contract + HONEST template content
# ---------------------------------------------------------------------------


def test_pdf_endpoint_contract(client, real_result_json, monkeypatch):
    cl, app = client
    dec = _make_decision("01PDF0000000000000000000A", real_result_json)
    _override(app, _session_returning(scalar_one=dec))

    async def _fake_pdf(ulid, user_id, session):
        return b"%PDF-1.7 fake", "cube.stl"

    from src.services import cost_pdf_service

    monkeypatch.setattr(cost_pdf_service, "get_or_generate_cost_pdf", _fake_pdf)

    r = cl.get("/api/v1/cost-decisions/01PDF0000000000000000000A/pdf")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    # ce-14: unique per record (the last 6 of its id), never one name for every record of a part
    assert "cube-00000A-cost-report.pdf" in r.headers["content-disposition"]
    assert r.content.startswith(b"%PDF")


def test_cost_pdf_template_is_honest(real_result_json):
    """The rendered cost report contains cost + crossover + assumptions and the
    HONEST confidence label — and never certifies the number as validated."""
    from src.services.cost_pdf_service import render_cost_html

    dec = _make_decision("01TPL0000000000000000000A", real_result_json)
    html = render_cost_html(dec)

    assert html and len(html) > 500
    # Required sections
    assert "Geometry" in html
    assert "Per-Process Estimates" in html
    assert "Line items" in html
    assert "Make-vs-Buy Crossover" in html
    assert "Crossover quantity" in html
    assert "Assumptions Log" in html
    # The actual crossover value renders
    assert str(real_result_json["decision"]["crossover_qty"]) in html
    # Provenance tags survive
    assert "DEFAULT" in html
    assert "MEASURED" in html
    # HONESTY: assumption band shown as such, never as a certified/validated number
    assert "assumption-based, not yet validated" in html
    assert "not a validated quote" in html
    # Guard: no "VALIDATED" certification stamp leaks in
    assert "VALIDATED" not in html


def test_cost_pdf_bbox_renders_multiply_sign(real_result_json):
    """W8-F1: the bounding box must render a literal × (U+00D7), never the raw
    HTML entity '&times;' (Jinja autoescape double-escapes entities in {{ }})."""
    from src.services.cost_pdf_service import render_cost_html

    html = render_cost_html(_make_decision("01BBOX000000000000000000A", real_result_json))
    assert "×" in html  # literal multiplication sign
    assert "&times;" not in html  # the double-escape bug is gone


@pytest.mark.asyncio
async def test_cost_pdf_content_addressed_cache(real_result_json, tmp_path, monkeypatch):
    """W9-F1: cached_cost_pdf renders ONCE then streams the stored bytes, and a
    change to the decision's honest content re-renders (content-addressed key),
    so a package download never re-renders and never serves a stale PDF."""
    import copy

    import src.services.cost_pdf_service as cps

    monkeypatch.setattr(cps, "PDF_CACHE_DIR", str(tmp_path))

    calls = {"n": 0}

    async def _fake_generate(decision, html_str=None):
        calls["n"] += 1
        return f"%PDF-render-{calls['n']}".encode()

    monkeypatch.setattr(cps, "generate_cost_pdf", _fake_generate)

    dec = _make_decision("01CACHE00000000000000000A", real_result_json)
    b1 = await cps.cached_cost_pdf(dec)
    b2 = await cps.cached_cost_pdf(dec)  # cache HIT — must not re-render
    assert calls["n"] == 1, "second call re-rendered instead of streaming cache"
    assert b1 == b2  # streamed the exact stored bytes

    # Mutate the decision's honest content → new fingerprint → fresh render
    rj2 = copy.deepcopy(real_result_json)
    rj2["estimates"][0]["unit_cost_usd"] = rj2["estimates"][0]["unit_cost_usd"] + 1.0
    dec2 = _make_decision("01CACHE00000000000000000A", rj2)
    b3 = await cps.cached_cost_pdf(dec2)
    assert calls["n"] == 2, "changed content must invalidate the cache"
    assert b3 != b1


# ---------------------------------------------------------------------------
# Share round-trip + sanitization
# ---------------------------------------------------------------------------


def test_share_create_and_revoke(client, real_result_json, monkeypatch):
    cl, app = client
    dec = _make_decision("01SHARE00000000000000000A", real_result_json)
    # This fixture returns a CostDecision for every row. Audit reads the membership separately.
    monkeypatch.setattr("src.auth.org_context.resolve_org", AsyncMock(return_value="org-share"))
    session = _session_returning(scalar_one=dec)
    session.scalar.return_value = None
    _override(app, session)

    r = cl.post("/api/v1/cost-decisions/01SHARE00000000000000000A/share")
    assert r.status_code == 200
    body = r.json()
    assert body["share_url"].startswith("/s/cost/")
    assert body["share_short_id"]
    assert dec.is_public is True

    # 30 days unless the sharer picks longer (2026-10-21 product decision).
    assert body["share_status"] == "active" and body["share_expires_at"]
    assert dec.share_created_by == 42

    r2 = cl.delete("/api/v1/cost-decisions/01SHARE00000000000000000A/share")
    assert r2.status_code == 200
    assert dec.is_public is False
    # Switched off, not forgotten: the short id stays so the public page says so.
    assert dec.share_revoked_at is not None
    assert dec.share_short_id == body["share_short_id"]
    gone = cl.get(body["share_url"])
    assert gone.status_code == 410
    # The app's error handler serves a coded detail as the body itself.
    assert gone.json()["code"] == "share_switched_off"
    assert set(gone.json()) == {"code", "message", "ended_at"}


def test_public_share_sanitized_no_owner_leak(client, real_result_json):
    cl, app = client
    dec = _make_decision(
        "01PUB0000000000000000000A",
        real_result_json,
        share_short_id="shortpub1234",
        is_public=True,
    )
    _override(app, _session_returning(scalar_one=dec))

    # By default a link carries none of our cost (buyer-12).
    r = cl.get("/s/cost/shortpub1234")
    assert r.status_code == 200
    assert r.headers.get("x-robots-tag") == "noindex"
    assert "cost" not in r.json() and r.json()["includes_cost_estimate"] is False
    # With "Include our cost estimate" on: the decision, preserved and honest.
    dec.share_options = {"include_cost": True}
    r = cl.get("/s/cost/shortpub1234")
    outer = r.json()
    body = outer["cost"]
    for leaked in ("user_id", "api_key_id", "mesh_hash", "params_hash", "share_short_id", "id", "ulid", "email"):
        assert leaked not in outer, f"public share leaked {leaked}"
    assert body["decision"]["make_now_process"]
    assert body["estimates"]
    assert body["estimates"][0]["confidence"]["validated"] is False
    # ZERO owner/user PII leaks
    for leaked in ("user_id", "api_key_id", "mesh_hash", "params_hash", "share_short_id", "id", "ulid", "email"):
        assert leaked not in body, f"public share leaked {leaked}"


def test_public_share_hides_shop_inputs(client, real_result_json):
    cl, app = client
    rj = copy.deepcopy(real_result_json)
    owned = rj["estimates"][0]
    outside = next(e for e in rj["estimates"] if e["process"] != owned["process"])
    # A route priced on the sharer's own machine.
    owned["drivers"] += [
        {"name": "machine_cost", "unit": "$", "value": 1.43, "provenance": "USER",
         "source": "0.0258 hr × $85/hr (fitted machine 'Haas VF-2', its OWN declared rate)"},
        {"name": "owned_in_house", "unit": "×", "value": 0.65, "provenance": "USER",
         "source": "machine 'Haas VF-2' OWNED in-house: MARGINAL rate $55.25/hr"},
    ]
    owned["owned_in_house"] = True
    # An outside route with a rate the sharer typed and a tolerance they declared.
    outside["drivers"] += [
        {"name": "machine_cost", "unit": "$", "value": 2.71, "provenance": "USER",
         "source": "0.0319 hr × $85/hr × region-labor ×1"},
        {"name": "tolerance_class", "unit": "×", "value": 1.2, "provenance": "USER",
         "source": "declared tolerance 'precision'"},
    ]
    outside["lead_time"]["capacity"] = {
        "n_machines": 3, "machine_hours_per_day": 20.0, "provenance": "USER",
        "basis": "capacity-bound: 3 machines × 20 hr/day"}
    rj["assumptions"] += [
        {"name": "margin", "unit": "frac", "value": 0.3, "provenance": "SHOP",
         "source": "markup on cost [shop: Acme Machining]"},
        {"name": "labor_rate_note", "unit": "$/hr", "value": 35.0, "provenance": "DEFAULT",
         "source": "loaded shop-floor labor [shop: Acme Machining]"},
    ]
    dec = _make_decision("01PUB0000000000000000000B", rj, share_short_id="shortpub5678", is_public=True)
    dec.share_options = {"include_cost": True}
    _override(app, _session_returning(scalar_one=dec))

    outer = cl.get("/s/cost/shortpub5678").json()
    body = outer["cost"]
    text = json.dumps(outer)
    for private in ("Haas VF-2", "$85/hr", "$55.25/hr", "Acme Machining", "20 hr/day"):
        assert private not in text, f"public share leaked {private}"
    # The route priced on the sharer's machine isn't in the copy, at any quantity.
    assert all(e["process"] != owned["process"] for e in body["estimates"])
    row = next(e for e in body["estimates"]
               if e["process"] == outside["process"] and e["quantity"] == outside["quantity"])
    drivers = {d["name"]: d for d in row["drivers"] if d.get("provenance") == "USER"}
    assert drivers["machine_cost"]["value"] == 2.71  # the cost line itself stays
    assert drivers["machine_cost"]["source"] == "Set by the sender's shop. Not shown outside it."
    assert drivers["tolerance_class"]["source"] == "declared tolerance 'precision'"
    assert row["lead_time"]["capacity"]["n_machines"] is None
    margin = next(a for a in body["assumptions"] if a["name"] == "margin" and a["provenance"] == "SHOP")
    assert margin["value"] is None and margin["provenance"] == "SHOP"
    assert all("owned_in_house" not in e for e in body["estimates"])
    # The owner's stored record is untouched.
    assert "Haas VF-2" in json.dumps(dec.result_json)


def test_public_share_not_found_is_404(client):
    cl, app = client
    _override(app, _session_returning(scalar_one=None))
    r = cl.get("/s/cost/doesnotexist")
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# Compare
# ---------------------------------------------------------------------------


def _variant(base: dict, *, make_now: str, crossover, q50_cost: float, q5000_cost: float) -> dict:
    j = copy.deepcopy(base)
    j["decision"]["make_now_process"] = make_now
    j["decision"]["crossover_qty"] = crossover
    j["decision"]["recommendation"]["50"]["unit_cost_usd"] = q50_cost
    j["decision"]["recommendation"]["50"]["process"] = make_now
    j["decision"]["recommendation"]["5000"]["unit_cost_usd"] = q5000_cost
    j["decision"]["recommendation"]["5000"]["process"] = make_now
    return j


def test_compare_service_diff(real_result_json):
    from src.services.cost_decision_service import build_comparison

    ja = _variant(real_result_json, make_now="mjf", crossover=4658.0, q50_cost=4.51, q5000_cost=4.23)
    jb = _variant(real_result_json, make_now="cnc_3axis", crossover=None, q50_cost=21.11, q5000_cost=18.0)
    a = _make_decision("01CMPA000000000000000000A", ja)
    b = _make_decision("01CMPB000000000000000000A", jb)

    cmp = build_comparison(a, b)
    assert cmp["a"]["make_now_process"] == "mjf"
    assert cmp["b"]["make_now_process"] == "cnc_3axis"
    assert cmp["diff"]["make_now_process"] == ["mjf", "cnc_3axis"]
    assert cmp["diff"]["crossover_qty"] == [4658.0, None]
    # Per-qty unit cost deltas
    by_qty = {row["quantity"]: row for row in cmp["unit_cost_by_qty"]}
    assert by_qty[50]["delta_usd"] == round(21.11 - 4.51, 2)
    assert by_qty[5000]["delta_usd"] == round(18.0 - 4.23, 2)


def test_compare_endpoint(client, real_result_json):
    cl, app = client
    ja = _variant(real_result_json, make_now="mjf", crossover=4658.0, q50_cost=4.51, q5000_cost=4.23)
    jb = _variant(real_result_json, make_now="cnc_3axis", crossover=None, q50_cost=21.11, q5000_cost=18.0)
    a = _make_decision("01CEA0000000000000000000A", ja)
    b = _make_decision("01CEB0000000000000000000A", jb)

    # get_owned is called twice; return a then b.
    session = AsyncMock()
    results = []
    for row in (a, b):
        er = MagicMock()
        er.scalar_one_or_none.return_value = row
        results.append(er)
    session.execute.side_effect = results
    session.commit = AsyncMock()

    async def _fake_session():
        yield session

    def _fake_user():
        return AuthedUser(user_id=42, api_key_id=1, key_prefix="t", role="analyst")

    app.dependency_overrides[get_db_session] = _fake_session
    app.dependency_overrides[require_api_key] = _fake_user

    r = cl.get("/api/v1/cost-decisions/compare?ids=01CEA0000000000000000000A,01CEB0000000000000000000A")
    assert r.status_code == 200
    body = r.json()
    assert body["diff"]["make_now_process"] == ["mjf", "cnc_3axis"]
    assert "unit_cost_by_qty" in body


def test_compare_requires_two_ids(client, real_result_json):
    cl, app = client
    _override(app, _session_returning(scalar_one=None))
    r = cl.get("/api/v1/cost-decisions/compare?ids=onlyone")
    assert r.status_code == 400
