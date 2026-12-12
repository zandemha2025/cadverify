"""The installed archive drives these commands through actual add-in event handlers."""

import hashlib
import json

import pytest
from installed_host import CUBE, Installed


@pytest.fixture
def installed(tmp_path, monkeypatch):
    lab = Installed(tmp_path, monkeypatch)
    api = "http://127.0.0.1:18100"
    web = "http://127.0.0.1:18101"
    site = {"api_origin": api, "web_origin": web, "site_id": "fixture", "policy_sha256": "a" * 64}
    monkeypatch.setenv("FUSION_TEST_KEY", "private-test")
    monkeypatch.setenv("FUSION_TEST_API", api)
    monkeypatch.setenv("FUSION_TEST_WEB", web)
    monkeypatch.setattr(lab.bridge.client, "site_policy", lambda *args: site)
    lab.sent = []
    lab.url = web + "/app/parts/records/" + "A" * 26

    def accept(site, key, manifest, data):
        lab.sent.append((manifest, data))
        receipt = dict(manifest, id="B" * 26, browser_url=lab.url, demand_created=False, site_id="fixture")
        return {"receipt": receipt, "cost": {"saved": {"id": "A" * 26}}, "validation": {}}

    monkeypatch.setattr(lab.bridge.client, "send_export", accept)
    monkeypatch.setattr(lab.bridge.client, "confirm_link", lambda s, k, r: r["browser_url"])
    lab.launch()
    yield lab
    lab.stop()


def handoff(lab):
    preview = lab.message("preview")
    assert preview["view"] == "preview" and not lab.sent
    assert preview["source"]["document_id"] == lab.source.id
    assert preview["source"]["artifact_sha256"] == hashlib.sha256(CUBE).hexdigest()
    assert not lab.exports[-1].exists()
    result = lab.message("confirm", material="steel", quantities=[50, 500])
    assert result["view"] == "result"
    assert len(lab.sent) == 1 and lab.sent[0][1] == CUBE
    assert "private-test" not in json.dumps(lab.events)
    return result


@pytest.mark.parametrize(
    "target,field,value",
    [
        ("source", "id", "urn:fixture:2"),
        ("source", "versionId", "another"),
        ("source", "versionNumber", 3),
        ("source", "name", "Other"),
        ("doc", "isModified", True),
        ("source", "isComplete", False),
        ("app", "version", "test.2"),
        ("app", "activeProduct", None),
    ],
)
def test_wrong_design_is_held_then_matching_design_reopens_without_another_upload(
    installed, target, field, value
):
    lab = installed
    handoff(lab)
    obj = getattr(lab, target)
    original = getattr(obj, field)
    setattr(obj, field, value)
    blocked = lab.message("open")
    assert not lab.opened and blocked["view"] == "resume"
    assert blocked["source"]["document_id"] == "urn:fixture:1" and blocked["source"]["revision"] == 2
    setattr(obj, field, original)
    lab.message("open")
    assert lab.opened == [lab.url]
    assert len(lab.sent) == len(lab.exports) == 1


def test_changing_during_receipt_lookup_cannot_open_stale_record(installed, monkeypatch):
    lab = installed
    handoff(lab)

    def switch(*args):
        lab.doc.isModified = True
        return lab.url

    monkeypatch.setattr(lab.bridge.client, "confirm_link", switch)
    assert lab.message("open")["view"] == "resume" and not lab.opened


def test_close_drops_pending_state_and_stop_removes_all_owned_callbacks(installed):
    lab = installed
    handoff(lab)
    lab.palette.closed.emit()
    assert lab.message("open")["view"] == "error" and not lab.opened
    lab.message("preview")
    lab.palette.closed.emit()
    assert lab.message("confirm", material="steel", quantities=[1])["view"] == "error"
    assert len(lab.sent) == 1
    lab.invoke()
    retained = len(lab.bridge._handlers)
    for _ in range(8):
        lab.invoke()
    assert len(lab.bridge._handlers) == retained
    old = lab.palette
    lab.stop()
    assert not old.incomingFromHTML.handlers and not old.closed.handlers
    lab.launch()
    assert lab.message("preview")["view"] == "preview"


@pytest.mark.parametrize(
    "field,value", [("id", " "), ("name", "bad / label"), ("name", "X" * 113), ("versionNumber", True)]
)
def test_invalid_identity_prevents_preview_before_export(installed, field, value):
    lab = installed
    setattr(lab.source, field, value)
    assert lab.message("preview")["view"] == "error" and not lab.exports and not lab.sent


@pytest.mark.parametrize(
    "key,value",
    [
        ("material", "unknown"),
        ("quantities", []),
        ("quantities", [True]),
        ("quantities", [10, 5]),
        ("quantities", [10, 10]),
    ],
)
def test_invalid_choices_stop_before_transmitting_cad(installed, key, value):
    lab = installed
    lab.message("preview")
    choices = {"material": "steel", "quantities": [1, 2], key: value}
    assert lab.message("confirm", **choices)["view"] == "error" and not lab.sent


MM = b"SI_UNIT(.MILLI.,.METRE.)"


@pytest.mark.parametrize(
    "raw,expected",
    [
        (CUBE, "preview"),
        (CUBE.replace(b"'Author'", b"'LENGTH_UNIT() test; O''Brien'"), "preview"),
        (CUBE.replace(MM, b"SI_UNIT($,.METRE.) /* " + MM + b" */"), "error"),
        (CUBE.replace(MM, b"SI_UNIT(.CENTI.,.METRE.)"), "error"),
        (CUBE.replace(b"((#430,#431,#432))", b"((#431,#432))"), "error"),
        (CUBE.replace(b"((#430,#431,#432))", b"((#430,#430,#432))"), "error"),
        (CUBE.replace(b"END-ISO-10303-21;", b""), "error"),
    ],
    ids=[
        "millimetre",
        "commentary-in-name",
        "stale-comment",
        "centimetre",
        "orphan",
        "duplicate",
        "truncated",
    ],
)
def test_only_complete_exports_with_assigned_millimetres_preview(installed, raw, expected):
    installed.content = raw
    assert installed.message("preview")["view"] == expected
    assert not installed.sent


def test_route_summary_distinguishes_part_check_from_cost_restrictions(installed):
    valid = {
        "process": "cnc_3axis",
        "quantity": 50,
        "unit_cost_usd": 4.5,
        "dfm_ready": True,
        "dfm_verdict": "pass",
        "route_complete": True,
        "confidence": {"low_usd": 3, "high_usd": 6},
    }
    blocked = dict(valid, process="die_casting", unit_cost_usd=1.1)
    validation = {
        "overall_verdict": "pass",
        "best_process": "fdm",
        "process_scores": [
            {"process": "fdm", "verdict": "pass"},
            {"process": "cnc_3axis", "verdict": "pass"},
            {
                "process": "die_casting",
                "verdict": "fail",
                "issues": [{"severity": "error", "message": "Fix draft."}],
            },
        ],
    }
    cost = {"estimates": [valid, blocked], "decision": {"summary": "Buy die castings."}}
    model = installed.bridge.view_model.build("", validation, cost)
    assert [row["process"] for row in model["costs"]] == ["cnc 3axis"]
    assert "No blocking" not in model["verdict"] and "best route" not in model["verdict"]
    assert model["withheld"] == 1 and model["recommendation"] is None
    assert model["costs"][0]["band_low"] == 3
    validation["universal_issues"] = [{"severity": "ERROR", "message": "Open mesh"}]
    whole_part = installed.bridge.view_model.build("", validation, cost)
    assert not whole_part["costs"] and whole_part["withheld"] == 2


@pytest.mark.parametrize(
    "change",
    [
        {"dfm_ready": False},
        {"dfm_ready": None},
        {"dfm_verdict": "fail"},
        {"dfm_blockers": ["undersized"]},
        {"dfm_blocker_details": [{"severity": "ERROR"}]},
        {"unit_cost_usd": float("nan")},
        {"unit_cost_usd": -1},
        {"unit_cost_usd": None},
        {"process": "not_scored"},
        {"route_complete": False},
        {"missing_operations": ["trim"]},
    ],
)
def test_price_requires_corresponding_process_check_and_no_conflicting_flags(installed, change):
    estimate = {
        "process": "cnc_3axis",
        "quantity": 50,
        "unit_cost_usd": 4.5,
        "dfm_ready": True,
        "dfm_verdict": "pass",
        "route_complete": True,
    }
    validation = {"overall_verdict": "pass", "process_scores": [{"process": "cnc_3axis", "verdict": "pass"}]}
    model = installed.bridge.view_model.build("", validation, {"estimates": [{**estimate, **change}]})
    assert model["costs"] == [] and model["withheld"] == 1


@pytest.mark.parametrize("target", ["controls", "commands", "palettes"])
def test_reloading_cannot_remove_another_installation(tmp_path, monkeypatch, target):
    host = Installed(tmp_path, monkeypatch)
    messages = []
    host.ui.messageBox = messages.append
    registry = getattr(host, target)
    key = host.bridge.PALETTE_ID if target == "palettes" else host.bridge.CMD_ID
    foreign = registry.insert(key)
    host.bridge.run(None)
    host.bridge.stop(None)
    assert registry.itemById(key) is foreign and foreign.isValid
    assert len(messages) == 1 and "already" in messages[0]
    assert not host.bridge._handlers


@pytest.mark.parametrize(
    "change",
    [
        {"host_versions": "test.10"},
        {"host_versions": ["test.1", ""]},
        {"site_id": ""},
        {"expires_at": "2000-01-01T00:00:00Z"},
        {"expires_at": "2099-01-01T00:00:00"},
        {"expires_at": "invalid"},
    ],
)
def test_malformed_site_does_not_reach_step_export(tmp_path, monkeypatch, change):
    host = Installed(tmp_path, monkeypatch)
    api = "http://127.0.0.1:18000"
    web = "http://127.0.0.1:18001"
    monkeypatch.setenv("FUSION_TEST_KEY", "synthetic")
    monkeypatch.setenv("FUSION_TEST_API", api)
    monkeypatch.setenv("FUSION_TEST_WEB", web)
    policy = {
        "site_id": "test",
        "mode": "local_experiment",
        "api_origin": api,
        "web_origin": web,
        "host_versions": ["test.1"],
        "policy_sha256": "a" * 64,
        "expires_at": "2099-12-01T00:00:00Z",
    }
    payload = json.dumps({**policy, **change}).encode()
    monkeypatch.setattr(host.bridge.client, "_request", lambda *args: (200, {}, payload))
    host.launch()
    try:
        assert host.message("preview")["view"] == "error"
        assert not host.exports
    finally:
        host.stop()
