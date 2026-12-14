"""Retries may recover an existing check but cannot silently change its inputs."""
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from src.services import direct_upload_service as uploads
from src.services import stored_check_service as stored


@pytest.fixture
def retry(monkeypatch):
    upload = SimpleNamespace(ulid="upload", org_id="shop", status="consumed")
    job = SimpleNamespace(user_id=8, params_json={
        "direct_upload_id": upload.ulid, "material_class": "aluminum",
        "qty": "10,100", "units": "mm", "orientation": None,
    })
    lock = AsyncMock(return_value=upload)
    monkeypatch.setattr(uploads, "lock_completed_part_for_check", lock)
    rows = MagicMock()
    rows.scalars.return_value.first.return_value = job
    session = AsyncMock()
    session.execute.return_value = rows

    async def start(user_id=8, org_id="shop", **options):
        return await stored.start_check(session, user_id=user_id, org_id=org_id,
                                        upload_ulid=upload.ulid, options=options)

    yield start, job
    session.commit.assert_not_called()
    session.add.assert_not_called()


@pytest.mark.asyncio
async def test_same_person_recovers_the_original_without_creating_a_job(retry):
    start, existing = retry
    assert await start() == (existing, False)
    assert await start(material_class="aluminum", qty="10, 100", units="mm") == (existing, False)


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [
    {"material_class": "steel"}, {"qty": "1000"}, {"units": "inch"}, {"orientation": "down:0,1,0"},
])
async def test_different_options_do_not_relabel_a_previous_result(retry, change):
    start, _ = retry
    options = {"material_class": "aluminum", "qty": "10,100", "units": "mm"}
    with pytest.raises(stored.StoredCheckError) as info:
        await start(**{**options, **change})
    assert (info.value.status_code, info.value.code) == (409, "stored_check_options_changed")


@pytest.mark.asyncio
async def test_another_members_job_is_not_a_retry_of_my_command(retry):
    start, _ = retry
    with pytest.raises(stored.StoredCheckError) as info:
        await start(user_id=23)
    assert (info.value.status_code, info.value.code) == (409, "stored_check_options_changed")


@pytest.mark.asyncio
async def test_a_different_organization_cannot_take_or_recover_an_upload(retry):
    start, _ = retry
    with pytest.raises(stored.StoredCheckError) as info:
        await start(org_id="changed")
    assert info.value.status_code == 404


@pytest.mark.asyncio
async def test_a_link_retry_cannot_recover_another_members_job(monkeypatch):
    upload = SimpleNamespace(ulid="upload", org_id="shop")
    monkeypatch.setattr(uploads, "reserve_link_upload", AsyncMock(return_value=(upload, True)))
    rows = MagicMock()
    rows.scalars.return_value.first.return_value = SimpleNamespace(user_id=8)
    session = AsyncMock()
    session.execute.return_value = rows
    with pytest.raises(stored.StoredCheckError) as info:
        await stored.start_link_check(
            session, user_id=23, org_id="shop",
            link=SimpleNamespace(host="storage.test", path="/part.stl", filename_hint="part.stl"),
            sealed_url="synthetic", filename=None, options={}, idempotency_key="a", plan=None,
        )
    assert (info.value.status_code, info.value.code) == (409, "stored_check_options_changed")
    session.commit.assert_not_called()
    session.add.assert_not_called()
