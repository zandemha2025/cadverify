"""Synthetic prices and public replies do not count toward weldment calibration."""
from __future__ import annotations

from unittest.mock import AsyncMock

from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from src.db.engine import get_db_session
from tests import part_type_cases as cases
from tests.test_part_bodies_api import ORG_A, ORG_B, _app, _memberships, _save, store  # noqa: F401


def test_weldment_counts_only_priced_private_quotes_for_the_active_org(store, monkeypatch):
    monkeypatch.setattr("src.api.part_recheck._kept_name", AsyncMock(return_value="frame.stl"))

    async def records():
        engine = create_async_engine("sqlite+aiosqlite://")
        try:
            async with AsyncSession(engine) as session:
                await session.execute(text("""
                    CREATE TABLE ground_truth_records
                    (org_id TEXT, process TEXT, source_type TEXT, source TEXT,
                     stand_in BOOLEAN, actual_unit_cost_usd FLOAT)
                """))
                await session.execute(text("""
                    INSERT INTO ground_truth_records VALUES
                    (:org, 'weldment_fab', 'quote', 'buyer', false, 20),
                    (:org, 'weldment_fab', 'quote', 'share-link quote-back', false, 20),
                    (:org, 'weldment_fab', 'quote', 'sample', true, 20),
                    (:org, 'weldment_fab', 'quote', 'hours only', false, NULL),
                    (:org, 'weldment_fab', 'invoice', 'buyer', false, 20),
                    (:other, 'weldment_fab', 'quote', 'buyer', false, 20)
                """), {"org": ORG_A, "other": ORG_B})
                yield session
        finally:
            await engine.dispose()

    app = _app(1)
    app.dependency_overrides[get_db_session] = records
    digest = _save(ORG_A, "frame.stl", cases.welded_frame())
    body = TestClient(app).post(f"/api/v1/parts/{digest}/bodies?qty=1&material_class=steel").json()
    calibration = body["weldment"]["calibration"]
    assert calibration["weldment_quotes_on_file"] == 1
    assert calibration["status"] == "uncalibrated"
