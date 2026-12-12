"""A pressure trial is an isolated sidecar on the uploaded check."""
import base64
import os

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from src.api.routes import router
from src.auth.dashboard_session import COOKIE_NAME, sign
from src.db.engine import get_session_factory
from src.db.models import Analysis, CostDecision
from src.services.outbound import check_record
from tests.test_pressure_referral import _assert_referral
from tests.test_pressure_screen import _tube_mesh
from tests.test_rfq_supplier_copy_pg import _cleanup, _seed


@pytest.mark.asyncio
@pytest.mark.skipif(not os.environ.get("DATABASE_URL", "").startswith("postgresql"), reason="Requires migrated PostgreSQL")
async def test_unreviewed_upload_preserves_measurements_without_decisions_or_cache_contamination(tmp_path, monkeypatch):
    for key in ("DASHBOARD_SESSION_SECRET", "API_KEY_PEPPER"):
        monkeypatch.setenv(key, base64.b64encode(os.urandom(32)).decode())
    monkeypatch.setenv("SOURCE_ARTIFACT_BLOB_DIR", str(tmp_path / "source"))
    monkeypatch.setenv("ADMISSION_DISABLED", "1")
    monkeypatch.delenv("OBJECT_STORE_LOCAL_ROOT", raising=False)
    monkeypatch.delenv("OBJECT_STORE_BACKEND", raising=False)
    app = FastAPI()
    app.include_router(router, prefix="/api/v1")
    data = _tube_mesh(100, 80, 40).export(file_type="stl")
    w = await _seed()
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t",
                               cookies={COOKIE_NAME: sign(w["user"])}) as client:
            async def upload(params):
                return await client.post("/api/v1/validate", params={"processes": "cnc_3axis", "units": "mm", **params},
                                         files={"file": ("sample.stl", data, "application/octet-stream")})

            partial = await upload({"material_grade": "316L"})
            assert partial.status_code == 400, partial.text
            params = {"rated_pressure_bar": 100, "material_grade": "316L"}
            for controls in (params, params, {}, {"rated_pressure_bar": 300, "material_grade": "316L or 4140"}):
                response = await upload(controls)
                assert response.status_code == 200, response.text
                body = response.json()
                if controls:
                    _assert_referral(body["pressure_trial"])
                    assert body["pressure_trial"]["issue"]["measured_value"] == pytest.approx(10, abs=0.1)
                else:
                    assert "pressure_trial" not in body
                assert "pressure_trial" not in check_record(body)
                for key in ("priority_fixes", "universal_issues", "process_scores"):
                    assert "PRESSURE_SCREEN_" not in str(body[key])
        async with get_session_factory()() as session:
            analyses = list(await session.scalars(select(Analysis).where(Analysis.user_id == w["user"])))
            assert len(analyses) == 3
            assert sum("pressure_trial" in row.result_json for row in analyses) == 2
            assert not await session.scalar(select(CostDecision).filter_by(org_id=w["org"], mesh_hash=analyses[0].mesh_hash))
    finally:
        await _cleanup(w)
