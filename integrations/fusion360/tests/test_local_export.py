"""Archive, source and handoff contracts without a Fusion host."""
import hashlib
import json
import subprocess
import sys
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import step_export
import view_model


def test_local_archive_is_complete_reproducible_and_excludes_settings(tmp_path):
    paths = [tmp_path / "once.zip", tmp_path / "twice.zip"]
    for path in paths:
        subprocess.run([str(ROOT / "package.sh"), str(path)], check=True)
    assert paths[0].read_bytes() == paths[1].read_bytes()
    with zipfile.ZipFile(paths[0]) as bundle:
        assert bundle.testzip() is None
        files = {Path(name).name for name in bundle.namelist()}
        assert files == {"ScaleCADCheck.manifest", "ScaleCADCheck.py", "palette.html", "scalecad_client.py",
                         "view_model.py", "step_export.py", "README.md"}
        assert all(name.startswith("ScaleCADCheck/") and ".." not in name for name in bundle.namelist())
        manifest = json.loads(bundle.read("ScaleCADCheck/ScaleCADCheck.manifest"))
        assert manifest["autodeskProduct"] == "Fusion" and manifest["type"] == "addin"
        assert manifest["runOnStartup"] is False
        assert all(bundle.read(name) == (ROOT / Path(name).name).read_bytes() for name in bundle.namelist())


def test_export_source_is_stable_and_refuses_modified_or_out_of_date_designs(tmp_path, monkeypatch):
    data = (ROOT.parents[1] / "backend/tests/assets/cube.step").read_bytes()
    monkeypatch.setattr(step_export.tempfile, "tempdir", str(tmp_path))
    file = SimpleNamespace(id="item1", versionId="version:3", versionNumber=3, isComplete=True, name="Bracket 試作")
    file.latestVersion = file
    document = SimpleNamespace(dataFile=file, isModified=False)
    writes = []
    def emit(path):
        writes.append(path)
        return Path(path).write_bytes(data)
    manager = SimpleNamespace(createSTEPExportOptions=lambda path, part: path, execute=emit)
    design = SimpleNamespace(parentDocument=document, rootComponent=object(), exportManager=manager)
    result = step_export.capture(design, "test.1")
    assert result["manifest"]["artifact_sha256"] == hashlib.sha256(data).hexdigest()
    assert result["manifest"]["label"] == file.name and result["manifest"]["document_id"] == file.id
    assert result["manifest"]["revision"] == 3 and result["manifest"]["exported_units"] == "mm"
    assert not list(tmp_path.iterdir())
    for target, field, invalid in ((document, "isModified", True), (document, "dataFile", None),
                                    (file, "isComplete", False), (file, "id", ""),
                                    (file, "latestVersion", SimpleNamespace(versionNumber=4))):
        original = getattr(target, field)
        setattr(target, field, invalid)
        with pytest.raises(ValueError):
            step_export.capture(design, "test.1")
        setattr(target, field, original)
    assert len(writes) == 1


def test_no_unapproved_navigation_or_partial_totals():
    assert view_model.deep_link("http://127.0.0.1:3000", {}) is None
    assert view_model.deep_link("http://127.0.0.1:3000", {"saved": {"id": "../other"}}) is None
    assert view_model.cost_rows({"estimates": [{"route_complete": False, "unit_cost_usd": 2}]}) == []


def test_local_only_origins_and_manifest_binding():
    import scalecad_client as client

    for url in ("https://outside.example", "http://127.0.0.1:8000/page", "http://127.0.0.1:8000@outside.example",
                "http://localhost:8000", "file://127.0.0.1:8000", "http://127.0.0.1:8000?login=1"):
        with pytest.raises(client.ScaleCadError):
            client.local_origin(url)
    assert client.local_origin("http://127.0.0.1:8080") == "http://127.0.0.1:8080"


@pytest.fixture
def host(monkeypatch):
    import importlib
    import types

    adsk = types.ModuleType("adsk")
    adsk.core = SimpleNamespace(HTMLEventHandler=object, UserInterfaceGeneralEventHandler=object,
                                CommandEventHandler=object, CommandCreatedEventHandler=object)
    adsk.fusion = SimpleNamespace()
    for name, value in (("adsk", adsk), ("adsk.core", adsk.core), ("adsk.fusion", adsk.fusion)):
        monkeypatch.setitem(sys.modules, name, value)
    monkeypatch.syspath_prepend(str(ROOT.parent))
    bridge = importlib.import_module("fusion360.ScaleCADCheck")
    monkeypatch.setenv("FUSION_TEST_KEY", "temporary-test-token")
    monkeypatch.setenv("FUSION_TEST_API", "http://127.0.0.1:8000")
    monkeypatch.setenv("FUSION_TEST_WEB", "http://127.0.0.1:3000")
    source = {"label": "Example", "document_id": "example", "revision": 8, "version_id": "v8"}
    site = {"api_origin": "http://127.0.0.1:8000", "site_id": "fixture", "policy_sha256": "a" * 64,
            "web_origin": "http://127.0.0.1:3000"}
    monkeypatch.setattr(bridge, "_design", lambda: ("document", "test.1"))
    monkeypatch.setattr(bridge.client, "site_policy", lambda *args: site)
    monkeypatch.setattr(bridge.step_export, "identity", lambda *args: source.copy())
    monkeypatch.setattr(bridge.step_export, "capture", lambda *args: {"manifest": source.copy(), "bytes": b"example"})
    sent = []
    def upload(site, key, manifest, data):
        sent.append((manifest, data))
        return {"receipt": {"id": "local"}, "cost": {}, "validation": {}}
    monkeypatch.setattr(bridge.client, "send_export", upload)
    values = {"material": "steel", "quantities": [100]}
    bridge._handle("cancel", {})
    yield bridge, source, sent, values
    bridge._handle("cancel", {})


def test_host_bridge_requires_preview_then_confirmation_and_rechecks_the_document(host):
    bridge, source, sent, values = host
    preview = bridge._handle("preview", {})
    assert preview["source"]["label"] == source["label"]
    assert "temporary-test-token" not in json.dumps(preview) and not sent
    bridge._handle("cancel", {})
    with pytest.raises(ValueError):
        bridge._handle("confirm", values)
    bridge._handle("preview", {})
    source["version_id"] = "v9"
    with pytest.raises(ValueError):
        bridge._handle("confirm", values)
    assert not sent
    bridge._handle("preview", {})
    result = bridge._handle("confirm", values)
    assert len(sent) == 1 and sent[0][1] == b"example"
    assert "temporary-test-token" not in json.dumps(result)
    with pytest.raises(ValueError):
        bridge._handle("confirm", values)
    bridge._handle("cancel", {})


@pytest.mark.parametrize("change", ["none", "key", "api", "web", "revision", "cancel"])
def test_lost_acknowledgement_reuses_only_the_exact_confirmed_local_export(host, monkeypatch, change):
    bridge, source, sent, values = host
    save = bridge.client.send_export

    def lose_receipt(*args):
        answer = save(*args)
        if len(sent) == 1:
            raise bridge.client.ScaleCadError("Timed out", status=504)
        return answer

    monkeypatch.setattr(bridge.client, "send_export", lose_receipt)
    preview = bridge._handle("preview", {})
    result = bridge._handle("confirm", values)
    assert result["view"] == "unconfirmed" and len(sent) == 1
    assert result["source"] == preview["source"]
    assert result["material"] == "steel" and result["quantities"] == [100]
    assert "temporary-test-token" not in json.dumps(result)
    monkeypatch.setattr(bridge.step_export, "capture", lambda *args: pytest.fail("Re-exported STEP"))
    values["quantities"].append(200)
    if change == "none":
        recovered = bridge._handle("retry", {})
        assert recovered["view"] == "result"
        assert len(sent) == 2 and sent[0] == sent[1]
        assert sent[1][0]["quantities"] == [100]
        with pytest.raises(ValueError):
            bridge._handle("retry", {})
        return
    if change == "cancel":
        bridge._handle("cancel", {})
    elif change == "revision":
        source["version_id"] = "v9"
    else:
        monkeypatch.setenv("FUSION_TEST_" + change.upper(), "http://127.0.0.1:9000")
    with pytest.raises(ValueError):
        bridge._handle("retry", {})
    assert len(sent) == 1 and bridge._pending is None


@pytest.mark.parametrize("status", [401, 403, 409])
def test_refused_export_clears_the_local_copy(host, monkeypatch, status):
    bridge, _, _, values = host

    def reject(*args):
        raise bridge.client.ScaleCadError("Denied", status=status)

    monkeypatch.setattr(bridge.client, "send_export", reject)
    bridge._handle("preview", {})
    with pytest.raises(bridge.client.ScaleCadError):
        bridge._handle("confirm", values)
    assert bridge._pending is None
    with pytest.raises(ValueError):
        bridge._handle("retry", {})


@pytest.mark.parametrize("error", ["timeout", "url", "truncated", "disconnect"])
def test_transport_failure_is_retryable_without_revealing_details(monkeypatch, error):
    import http.client
    import scalecad_client as client

    def lose(*args, **kwargs):
        raise {"timeout": TimeoutError("sensitive"), "url": client.urllib.error.URLError("sensitive"),
               "truncated": http.client.IncompleteRead(b"sensitive"),
               "disconnect": http.client.RemoteDisconnected("sensitive")}[error]

    monkeypatch.setattr(client.urllib.request, "build_opener", lambda *args: SimpleNamespace(open=lose))
    with pytest.raises(client.ScaleCadError) as exc:
        client._request("http://127.0.0.1:8080", "GET", "/api/v1/fusion/policy", "synthetic")
    assert exc.value.retryable and "sensitive" not in str(exc.value)
