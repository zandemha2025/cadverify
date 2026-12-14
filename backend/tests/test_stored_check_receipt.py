"""A completed job can only link to the price saved by that job."""
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from src.services.stored_check_service import public_status

KEY = "a" * 64
CHECK = "01JCHECK"


def status(result, *, source="upload", action="check", state="done"):
    now = datetime.now(timezone.utc)
    job = SimpleNamespace(
        ulid=CHECK, status=state, params_json={"source": source, "action": action},
        result_json={"mesh_hash": KEY, **result},
        created_at=now, started_at=now, completed_at=now,
    )
    return public_status(job)


@pytest.mark.parametrize("source", ["upload", "link"])
def test_each_price_opens_only_its_own_record(source):
    for record in ("FIRST", "SECOND"):
        data = status({"cost_decision_id": record}, source=source)
        assert data["part_url"] == f"/app/part/{KEY}?record={record}"


@pytest.mark.parametrize("answer", [
    {}, {"cost_decision_id": None}, {"cost_decision_id": " "},
    {"cost_decision_id": "x&record=other"}, {"cost_decision_id": "OTHER", "cost_error": "pricing failed"},
    {"geometry_invalid": "not closed", "cost_decision_id": "OTHER"},
])
def test_unpriced_checks_return_to_the_job_instead_of_an_unrelated_price(answer):
    data = status({"analysis_id": "M", **answer})
    assert data["part_url"] == f"/app/check?job={CHECK}"
    assert data["cost_decision_id"] is None
    assert data["analysis_id"] == "M"


def test_kept_recheck_uses_the_saved_pointer_in_its_own_report():
    answer = status({"result": {"saved": {"id": "ORIGINAL"}}}, source="kept", action="recheck")
    assert answer["part_url"] == f"/app/part/{KEY}?record=ORIGINAL"
    assert answer["cost_decision_id"] == "ORIGINAL"
    assert "result" not in answer
    assert status({"result": {}}, source="kept", action="recheck")["part_url"] is None


def test_repair_and_incomplete_jobs_preserve_their_own_destinations():
    repaired = "b" * 64
    answer = status({"open_hash": repaired}, source="kept", action="repair")
    assert answer["part_url"] == f"/app/part/{repaired}"
    for state in ("failed", "queued"):
        partial = status({"cost_decision_id": "OLD"}, state=state)
        assert partial["part_url"] is None
        assert partial["cost_decision_id"] is None
