"""Saved predictions and supplier-free file returns via signed HTTP."""

from copy import deepcopy

from tests.test_planning_api_pg import (
    BASE,
    SCENARIOS,
    planning,
    plant,
    post,
    pytestmark,
)
from tests.test_planning_pilot import document, forecast, invoice

__all__ = ["planning", "plant", "pytestmark"]


async def test_frozen_file_rejects_scope_changes_different_users_and_counterfeit_totals(planning):
    owner = planning["owner"]
    inputs = forecast()
    saved = await post(owner, SCENARIOS, {"sector": "tooling", "title": "Pilot ledger", "inputs": inputs})
    path = SCENARIOS + "/" + saved["id"]
    identifier = saved["id"]
    file = {
        **document(invoice(use_id=identifier)),
        "scenario_id": identifier,
        "version": 1,
        "result_sha256": saved["result_sha256"],
        "input_sha256": saved["input_sha256"],
    }
    request = {"sector": "tooling", "inputs": {**inputs, "returns": file}}
    assert (await planning["viewer"].post(BASE + "/preview", json=request)).status_code == 404
    assert (await owner.post(SCENARIOS, json={**request, "title": "Wrong scenario"})).status_code == 409
    for key in ("input_sha256", "result_sha256", "file_sha256"):
        altered = deepcopy(request)
        altered["inputs"]["returns"][key] = "a" * 64
        assert (await owner.post(BASE + "/preview", json=altered)).status_code == (
            422 if key == "file_sha256" else 409
        )
    changed = deepcopy(request)
    changed["inputs"]["tooling"]["cost_cents_per_start"] += 1
    assert (await owner.post(BASE + "/preview", json=changed)).status_code == 409
    reviewed = await post(owner, BASE + "/preview", request, 200)
    assert reviewed["report"]["sector"]["returned"]["invoice_cents"] == 27180
    correction = {
        "inputs": request["inputs"],
        "expected_version": 1,
        "preview_sha256": reviewed["input_sha256"],
    }
    new = await post(owner, path + "/revisions", correction)
    assert new["version"] == 2 and new["report"] == reviewed["report"]
    assert (await owner.get(path + "/packet?version=1")).status_code == 409
    assert (await owner.post(path + "/replay?version=2")).json()["matches"]
    file.update(document(invoice(use_id=identifier, final_cost="270.00")))
    assert (
        await owner.post(path + "/revisions", json={**correction, "expected_version": 2})
    ).status_code == 409
    fresh = await post(owner, path + "/revisions", {"expected_version": 2, "inputs": request["inputs"]})
    assert fresh["report"]["sector"]["returned"]["error_cents"] == 0
    assert (await owner.post(path + "/replay?version=2")).json()["matches"]
    assert (await owner.get(path + "/packet?version=2")).status_code == 409
    packet = (await owner.get(path + "/packet?version=3")).json()
    assert packet["synthetic"] and not packet["release_authorized"]
    assert packet["report"]["sector"]["returned"]["forecast_sha256"] == saved["result_sha256"]
