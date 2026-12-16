"""Seed a synthetic historical decision and exercise the packaged Fusion client on loopback."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn
from fastapi import FastAPI
from sqlalchemy import select, text


PRACTICE_RESULT = {
    "status": "OK", "material_class": "aluminum",
    "estimates": [{
        "process": "cnc_3axis", "material": "Aluminum 6061", "quantity": quantity, "unit_cost_usd": price,
        "drivers": [{"name": "cycle_time", "value": 0.25, "unit": "hr", "error_band_pct": 20}],
        "confidence": {"low_usd": 0.007, "high_usd": 0.021, "point_usd": price, "validated": False},
    } for quantity, price in ((50, 0.014), (100, 0.012))],
}


async def workspace(db, owner):
    return (await db.execute(text(
        "SELECT users.id,current_org_id FROM users JOIN organizations ON current_org_id=organizations.id "
        "WHERE email_lower=:email AND organizations.name='Workshop · owner'"), {"email": owner})).one()


async def prepare():
    owner = sys.stdin.read().strip()
    web = os.environ["APP_URL"]
    if (not re.fullmatch(r"owner-[0-9a-f]{12}@example\.test", owner)
            or not re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", web)
            or urlsplit(os.environ["DATABASE_URL"]).hostname != "127.0.0.1"
            or not os.getenv("E2E_ARTIFACT_DIR")):
        raise SystemExit("Use the dedicated disposable loopback stack and synthetic owner.")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ.update(
            OBJECT_STORE_LOCAL_ROOT=tmp + "/objects", SOURCE_ARTIFACT_BLOB_DIR=tmp + "/cad",
            API_KEY_PEPPER=base64.b64encode(os.urandom(32)).decode(),
            DASHBOARD_SESSION_SECRET=base64.b64encode(os.urandom(32)).decode(),
            COST_PERSIST_ENABLED="1",
        )
        from src.api.fusion import router
        from src.auth.hashing import hmac_index, mint_token
        from src.db.engine import dispose_engine, get_session_factory
        from src.db.models import ApiKey, Batch, BatchItem, CostDecision, OrgCalibration
        from src.services.calibration_service import overlay
        from src.services.usage_access import now
        from tests.test_rfq_supplier_copy_pg import RESULT

        if sys.argv[1:] == ["--invoice"]:
            try:
                async with get_session_factory()() as db, db.begin():
                    uid, org = await workspace(db, owner)
                    micro_hash = hashlib.sha256(os.urandom(16)).hexdigest()
                    micro = CostDecision(
                        user_id=uid, org_id=org, mesh_hash=micro_hash, params_hash="practice-fractional",
                        engine_version="fixture", filename="Micro.step", file_type="step",
                        quantities=[row["quantity"] for row in PRACTICE_RESULT["estimates"]],
                        make_now_process="cnc_3axis", result_json=PRACTICE_RESULT,
                    )
                    db.add(micro)
                    await db.flush()
                    return {"micro": micro_hash, "micro_id": micro.ulid}
            finally:
                await dispose_engine()
        if sys.argv[1:]:
            raise SystemExit("Unknown commercial fixture.")

        token, prefix, secret = mint_token()
        async with get_session_factory()() as db, db.begin():
            uid, org = await workspace(db, owner)
            db.add(ApiKey(user_id=uid, org_id=org, name="Local Fusion check", prefix=prefix, secret_hash=secret,
                          hmac_index=hmac_index(token), scope="read_write", expires_at=now() + timedelta(minutes=10)))
            # Before source fingerprints, an applied adjustment could outlive its jobs.
            adjustment = OrgCalibration(org_id=org, applied_by=uid, status="applied",
                                        factors={"cnc_3axis": {"cost": 1.35, "cost_parts": 8}}, basis={"parts": 8})
            db.add(adjustment)
            await db.flush()
            demo = CostDecision(
                user_id=uid, org_id=org, mesh_hash=hashlib.sha256(os.urandom(16)).hexdigest(),
                params_hash="fixture-only", engine_version="fixture", filename="Historical.step", file_type="step",
                result_json=overlay(RESULT, adjustment.factors, calibration_id=adjustment.ulid,
                                    applied_at=adjustment.applied_at.isoformat()),
                approval_status="approved", approved_at=now(), quantities=[250], make_now_process="cnc_3axis",
            )
            batch = Batch(user_id=uid, org_id=org, status="completed", job_type="catalog", input_mode="zip",
                          manifest_json={"catalog": {"quantity": 250, "items": {}}})
            db.add_all([demo, batch])
            await db.flush()
            db.add(BatchItem(batch_id=batch.id, org_id=org, filename=demo.filename,
                             status="completed", cost_decision_id=demo.id))
            old, run_id = demo.ulid, batch.ulid
        try:
            app = FastAPI()
            app.include_router(router, prefix="/api/v1")
            receipt = await packaged(app, Path(tmp), org, token, web)
            return {"historical": old, "held_run": run_id, "report_org": org, **receipt}
        finally:
            async with get_session_factory()() as db, db.begin():
                key = (await db.scalars(select(ApiKey).filter_by(org_id=org, prefix=prefix))).one()
                key.revoked_at = now()
            await dispose_engine()


async def packaged(app, folder, org, token, web):
    from src.services.usage_access import now
    from tests.test_fusion_exports_pg import SAMPLE, manifest

    package = Path(__file__).resolve().parents[2] / "integrations/fusion360/package.sh"
    archive = folder / "client.zip"
    subprocess.run([str(package), str(archive)], stdout=subprocess.DEVNULL, check=True)
    sys.path.insert(0, str(archive / "ScaleCADCheck"))
    import scalecad_client as client

    assert str(archive) in client.__file__
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        api = f"http://127.0.0.1:{sock.getsockname()[1]}"
        site = dict(site_id="synthetic", api_origin=api, web_origin=web, host_versions=["test.1"],
                    expires_at=(now() + timedelta(minutes=5)).isoformat())
        os.environ["FUSION_TEST_SITES"] = json.dumps({org: site})
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", log_level="error",
                                              access_log=False, proxy_headers=False))
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    if task.done():
                        await task
                    await asyncio.sleep(0.05)
            policy = await asyncio.to_thread(client.site_policy, api, web, token, "test.1")
            payload = manifest(policy)

            async def send():
                return await asyncio.to_thread(client.send_export, policy, token, payload, SAMPLE)

            first, replay = await send(), await send()
            receipt = first["receipt"]
            assert receipt == replay["receipt"] and not receipt["demand_created"]
            url = await asyncio.to_thread(client.confirm_link, policy, token, receipt)
            assert url == web + "/app/parts/records/" + first["cost"]["saved"]["id"]
            return {"url": url, "cad": receipt["artifact_sha256"], "id": first["cost"]["saved"]["id"],
                    "filename": receipt["label"] + ".step", "quantities": receipt["quantities"],
                    "archive": hashlib.sha256(archive.read_bytes()).hexdigest()}
        finally:
            server.should_exit = True
            await task


if __name__ == "__main__":
    with os.fdopen(os.dup(sys.stdout.fileno()), "w") as result, open(os.devnull, "w") as sink:
        os.dup2(sink.fileno(), sys.stdout.fileno())
        print(json.dumps(asyncio.run(prepare())), file=result)
