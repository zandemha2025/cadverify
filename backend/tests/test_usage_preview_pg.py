"""Exercise actual tessellation and the permission boundary on either side of it."""
import os

import pytest
import trimesh

from tests.test_usages_pg import API, body, cmd, grant, plant, post  # noqa: F401

pytestmark = [pytest.mark.asyncio, pytest.mark.skipif(
    not os.getenv("DATABASE_URL", "").startswith("postgresql"), reason="requires migrated PostgreSQL")]


async def test_preview_is_revision_and_grant_scoped(plant):  # noqa: F811
    import io

    _, users, clients, mesh, _ = plant
    owner, reader = clients["owner"], clients["viewer"]
    row = await post(owner, API, body(mesh))
    path = API + "/" + row["id"]
    view = path + "/preview.glb?expected_version=1"
    permission = await grant(owner, path, users["viewer"], "read")
    response = await reader.get(view)
    assert response.status_code == 200
    assert response.headers["content-type"] == "model/gltf-binary" and response.content[:4] == b"glTF"
    assert "no-store" in response.headers["cache-control"]
    assert response.headers["x-mesh-face-space"] == "analysis"
    assert len(response.headers["x-mesh-face-hash"]) == 64
    scene = trimesh.load(io.BytesIO(response.content), file_type="glb")
    assert sorted(scene.extents) == pytest.approx([15, 60, 80])
    assert (await clients["other"].get(view)).status_code == 404
    assert (await reader.get(f"/api/v1/parts/{mesh}/preview.glb")).status_code == 404
    await post(owner, path + "/grants/" + permission["id"] + "/revoke", cmd(reason="Review ended"), 200)
    assert (await reader.get(view)).status_code == 404
    updated = await owner.patch(path, json=cmd(requirements={"annual_volume": 2}))
    assert updated.status_code == 200
    assert (await owner.get(view)).status_code == 409


async def test_revocation_during_preview_stops_delivery(plant, monkeypatch):  # noqa: F811
    import asyncio

    from src.api import part_preview

    _, users, clients, mesh, _ = plant
    owner, reader = clients["owner"], clients["viewer"]
    row = await post(owner, API, body(mesh))
    path = API + "/" + row["id"]
    permission = await grant(owner, path, users["viewer"], "read")
    original = part_preview.build_geometry

    async def revoke_during_export(*args):
        glb = await original(*args)
        await asyncio.wait_for(post(owner, path + "/grants/" + permission["id"] + "/revoke",
                                    cmd(reason="Review ended while rendering"), 200), 5)
        return glb

    monkeypatch.setattr(part_preview, "build_geometry", revoke_during_export)
    response = await reader.get(path + "/preview.glb?expected_version=1")
    assert response.status_code == 404 and not response.content.startswith(b"glTF")
