"""HTTP boundary replay using only HTTPX MockTransport and synthetic credentials."""

import httpx
import pytest
from src.services import connector_transport as transport

from tests.test_connector_probe_transport import mock_http
from tests.test_sap_bom_preview import SELECTION, explosion
from tests.test_windchill_bom_transport import structure

pytestmark = pytest.mark.asyncio


async def sap():
    return await transport.read_sap_bom_preview(
        "https://sap.example", "bearer", {"token": "training-only"}, part_id="EX_H", selection=SELECTION
    )


@pytest.mark.parametrize("status", [502, 503, 504, "timeout"])
async def test_one_bounded_retry_reads_only_the_selected_sap_bom(monkeypatch, status):
    requests = []

    def vendor(request):
        requests.append((request.method, request.url))
        if len(requests) == 1:
            if status == "timeout":
                raise httpx.ReadTimeout("temporary", request=request)
            return httpx.Response(status, json={})
        return httpx.Response(200, json=explosion())

    mock_http(monkeypatch, vendor)
    rows, count = await sap()
    assert count == 1 and rows[0]["exploded_quantity"] == "2.500"
    assert len(requests) == 2 and requests[0] == requests[1] and requests[0][0] == "GET"


@pytest.mark.parametrize(
    "status,attempts,headers",
    [(503, 2, {}), (403, 1, {}), (401, 1, {}), (429, 1, {}), (200, 1, {}), (503, 1, {"Retry-After": "60"})],
)
async def test_stop_after_one_replay_and_do_not_retry_auth_or_mapping_errors(
    monkeypatch, status, attempts, headers
):
    sent = []

    def vendor(request):
        sent.append(request.method)
        return httpx.Response(status, headers=headers, json={"message": "do not disclose"})

    mock_http(monkeypatch, vendor)
    with pytest.raises(transport.ConnectorConnectionError) as result:
        await sap()
    assert sent == ["GET"] * attempts
    assert "training-only" not in str(result.value) and "do not disclose" not in str(result.value)


@pytest.mark.parametrize("fail_structure", [True, False])
async def test_windchill_nonce_get_can_retry_but_structure_action_cannot(monkeypatch, fail_structure):
    methods = []

    def vendor(request):
        methods.append(request.method)
        if len(methods) == 1:
            return httpx.Response(503, json={})
        if request.method == "GET":
            return httpx.Response(200, json={"NonceKey": "CSRF_NONCE", "NonceValue": "local-only"})
        return httpx.Response(503, json={}) if fail_structure else httpx.Response(200, json=structure())

    mock_http(monkeypatch, vendor)
    read = transport.read_windchill_bom(
        "https://windchill.example", "bearer", {"token": "training-only"}, part_id="OR:wt.part.WTPart:1"
    )
    if fail_structure:
        with pytest.raises(transport.ConnectorConnectionError):
            await read
    else:
        _, count = await read
        assert count == 4
    assert methods == ["GET", "GET", "POST"]
