"""Exercise the release entry point with a fake provider and no running services."""
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import Mock

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "deploy_prod.sh"


@pytest.fixture
def cli(monkeypatch):
    monkeypatch.syspath_prepend(str(SCRIPT.parent / "enterprise"))
    import release_render as release
    from test_release_render import Host, NEW, STALE

    # Even an unexpected path must not reach a provider or run Git.
    def unexpected(*args, **kwargs):
        pytest.fail("Unexpected provider call")

    monkeypatch.setattr(release, "run", unexpected)
    monkeypatch.setattr(release, "HTTPSConnection", unexpected)
    host = Host()
    monkeypatch.setattr(release, "Render", lambda: host)
    monkeypatch.setattr(release, "target_revision", lambda sha: release.commit(sha))

    def invoke(*flags):
        monkeypatch.setattr(sys, "argv", [str(SCRIPT), *flags, NEW])
        return release.main()

    return host, invoke, STALE


def test_entrypoint_passes_arguments_and_works_outside_the_checkout(tmp_path):
    (tmp_path / "python3").symlink_to(sys.executable)
    result = subprocess.run(
        ["/bin/bash", str(SCRIPT), "--help"], cwd=tmp_path,
        env={"PATH": str(tmp_path) + ":/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1"},
        capture_output=True, text=True, timeout=8,
    )
    assert result.returncode == 0
    assert "--web-only" in result.stdout and "--verify-only" in result.stdout


def test_migration_first_then_fresh_worker_then_web(cli):
    host, invoke, _ = cli
    assert invoke() == 0
    assert invoke() == 0
    assert host.started == ["api", "worker", "web"]
    host.locked = False
    assert invoke("--verify-only") == 0
    assert host.started == ["api", "worker", "web"]


def test_web_only_does_not_touch_backend(cli):
    host, invoke, _ = cli
    host.locked = False
    assert invoke("--web-only", "--verify-only") == 1
    assert not host.started
    assert invoke("--web-only") == 0
    assert invoke("--web-only", "--verify-only") == 0
    assert host.started == ["web"]


@pytest.mark.parametrize("field,value", [
    ("version", "stale"), ("status", "degraded"), ("postgres", False), ("redis", False),
    ("object_store", False), ("schema_revision", None), ("schema_revision", "0071_workload"),
    ("depth", 1), ("heartbeat_age_seconds", 91), ("heartbeat_age_seconds", -1),
])
def test_an_unverified_migration_never_reaches_the_new_worker(cli, field, value):
    host, invoke, _ = cli
    original = host.api

    def read():
        body = original()
        checks = body["checks"]
        if host.started:
            if field in body:
                body[field] = value
            elif field in checks:
                checks[field]["ok"] = value
            else:
                section = {"schema_revision": "postgres", "depth": "queue", "heartbeat_age_seconds": "worker"}[field]
                checks[section][field] = value
        return body

    host.api = read
    assert invoke() == 1
    assert host.started == ["api"]


@pytest.mark.parametrize("case", ["stale-worker", "no-worker", "wrong-web", "intake-open", "backlog"])
def test_a_change_during_deployment_stops_the_next_action(cli, case):
    host, invoke, stale = cli

    def after(key):
        if key == "worker":
            if case == "stale-worker":
                host.worker = stale
            if case == "no-worker":
                host.worker = None
            if case == "intake-open":
                host.blocked = False
            if case == "backlog":
                host.backlog = 1
        if key == "web" and case == "wrong-web":
            host.web = stale

    host.after = after
    assert invoke() == 1
    assert host.started == (["api", "worker", "web"] if case == "wrong-web" else ["api", "worker"])


@pytest.mark.parametrize("status,header,broken", [
    (302, "live", False), (502, "live", False), (200, None, False), (200, "stale", False),
    (200, "live, live", False), (200, "live", True), (200, "live", False),
])
def test_public_headers_and_transport(monkeypatch, status, header, broken):
    monkeypatch.syspath_prepend(str(SCRIPT.parent / "enterprise"))
    import release_render as release

    sha = "a" * 40
    web, api = Mock(), Mock()
    response = web.getresponse.return_value
    response.status = status
    response.getheader.return_value = header.replace("live", sha) if header else None
    if broken:
        response.read.side_effect = OSError()
    api.getresponse.return_value.status = 200
    api.getresponse.return_value.read.return_value = json.dumps({
        "version": sha, "build_id": sha, "status": "ok", "postgres": True, "redis": True,
        "async": {"worker": "ok"},
    })
    connections = {release.WEB: web, release.API: api}
    monkeypatch.setattr(release, "HTTPSConnection", lambda host, **kw: connections[host])
    if status == 200 and header == "live" and not broken:
        release.Render().public(sha, sha)
        api.close.assert_called_once()
    else:
        with pytest.raises((release.Hold, OSError)):
            release.Render().public(sha, sha)
        api.request.assert_not_called()
    web.close.assert_called_once()
