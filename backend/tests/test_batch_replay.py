"""Offline ZIP replay controls. No database, object storage or signing key."""
from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from src.services.batch_replay import MANIFEST_DIGEST, matches


def _batch(**changes):
    return SimpleNamespace(**{
        "id": 7, "org_id": "org-a",
        "user_id": 5, "job_type": "dfm", "input_mode": "direct_upload", "concurrency_limit": 10,
        "manifest_json": None, "webhook_url": None, "webhook_secret": None, **changes,
    })


def _upload(**changes):
    return SimpleNamespace(**{
        "batch_id": 7, "org_id": "org-a", "user_id": 6, "status": "attached",
        "prepared_at": None, "checksum_verified_at": None, "consumed_at": None, "terminal_at": None,
        **changes,
    })


def _retry(batch, **changes):
    return matches(batch, **{
        "upload": _upload(), "user_id": 5, "job_type": "dfm", "concurrency_limit": 10, "metadata": {},
        "catalog_key": "catalog_run", "webhook_url": None, "webhook_secret": None,
        "open_secret": lambda _: pytest.fail("unexpected secret read"), **changes,
    })


def test_lost_default_retry_is_the_same_job_only_for_the_original_submitter():
    batch = _batch()
    assert _retry(batch)
    assert not _retry(batch, user_id=6)
    assert not _retry(batch, job_type="cost")
    assert not _retry(batch, concurrency_limit=3)
    assert not _retry(batch, metadata={"release_test_fault": "batch_queue"})
    assert not _retry(_batch(input_mode="zip"))
    assert not _retry(_batch(manifest_json=[]))
    assert not _retry(_batch(manifest_json={"catalog_run": {}}))


def test_unpacked_zip_requires_the_original_upload_and_verified_preparation():
    batch = _batch(input_mode="zip")
    at = datetime.now(timezone.utc)
    prepared = {"status": "prepared", "prepared_at": at, "checksum_verified_at": at}
    assert _retry(batch, upload=_upload(**prepared))
    # The submitter can have used a teammate's ZIP. Upload ownership alone can't reopen the batch.
    assert not _retry(batch, upload=_upload(**prepared), user_id=6)
    for stale in (
        {"batch_id": None}, {"batch_id": 8}, {"org_id": "org-b"},
        {"status": "attached"}, {"status": "preparing"}, {"status": "expired"},
        {"prepared_at": None}, {"checksum_verified_at": None},
        {"status": "consumed"}, {"status": "failed"},
    ):
        assert not _retry(batch, upload=_upload(**{**prepared, **stale})), stale
    consumed = _upload(**{**prepared, "status": "consumed", "consumed_at": at, "terminal_at": at})
    assert _retry(batch, upload=consumed)
    assert not _retry(_batch(), upload=consumed)
    assert _retry(batch, upload=_upload(**{**prepared, "status": "failed", "terminal_at": at}))


def test_cost_retry_keeps_parsed_settings_and_binds_new_manifest_bytes():
    parsed = {"direct_upload_manifest": [{"filename": "a.stl", "quantities": "1;10"}]}
    batch = _batch(job_type="cost", manifest_json={**parsed, "heartbeat_at": "later"})
    expected = {**parsed, MANIFEST_DIGEST: "a" * 64}
    # Legacy batches stored the worker inputs but no digest.
    assert _retry(batch, job_type="cost", metadata=expected)
    assert not _retry(batch, job_type="cost")
    changed = deepcopy(expected)
    changed["direct_upload_manifest"][0]["quantities"] = "1;20"
    assert not _retry(batch, job_type="cost", metadata=changed)
    batch.manifest_json.update(expected)
    assert _retry(batch, job_type="cost", metadata=expected)
    assert not _retry(batch, job_type="cost", metadata={**parsed, MANIFEST_DIGEST: "b" * 64})
    assert not _retry(batch, job_type="cost", metadata=parsed)


def test_catalog_retry_checks_original_inputs_even_after_board_and_allowance_change():
    options = {
        "quantity": 1, "material_class": "steel", "parts_list": [{"file": "a.stl", "quantity": 9}],
        "zip_name": "parts.zip", "list_name": "parts.csv", "free": True,
    }
    saved = {"catalog_run": deepcopy(options), "catalog": {"free": False, "items": {}}}
    batch = _batch(job_type="catalog", manifest_json=deepcopy(saved))

    def retry(**changes):
        return _retry(batch, job_type="catalog", metadata={"catalog_run": {**options, **changes}})

    assert retry(free=False)
    assert batch.manifest_json == saved
    assert not retry(quantity=2)
    assert not retry(material_class=None)
    assert not retry(parts_list=[{"file": "a.stl", "quantity": 8}])
    assert not retry(list_name="other.csv")
    assert not _retry(batch)
    batch.manifest_json["catalog_run"]["quantity"] = True
    assert not retry()
    batch.manifest_json = {"catalog": saved["catalog"]}
    assert not retry()


def test_webhook_must_match_without_resealing_or_accepting_unreadable_values():
    url = "https://example.invalid/test"
    batch = _batch(webhook_url=url, webhook_secret="sealed")

    def read(value):
        assert value == "sealed"
        return "synthetic-λ", False

    def unreadable(_):
        raise ValueError

    assert _retry(batch, webhook_url=url, webhook_secret="synthetic-λ", open_secret=read)
    assert not _retry(batch, webhook_url=url, webhook_secret="synthetic-X", open_secret=read)
    assert not _retry(batch, webhook_url=url, webhook_secret="synthetic-λ", open_secret=unreadable)
    assert not _retry(batch, webhook_url=url + "/other", webhook_secret="synthetic-λ")
    assert not _retry(batch)
    assert _retry(_batch(), webhook_secret="   ")
