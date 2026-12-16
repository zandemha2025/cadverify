"""Admin-only, unpublished checks of a buyer's unverified exports."""

import asyncio
import hashlib

from sqlalchemy import text
from src.db.engine import get_session_factory

from tests import test_import_staging_pg as f

plant = f.plant
exchange = f.exchange
pytestmark = f.pytestmark
API = f.BASE + "/worksheets"

FILE = "\ufeffStore audit;February 2026\r\n SKU ;Warehouse;Qty on Hand;Reserved;Required;UOM;Comment\r\n 00007;A;1.250;260;1000;PCS;unused-value\r\n"


def request(content=FILE, **extra):
    return {
        "content": content,
        "kind": "stock",
        "delimiter": "semicolon",
        "header": 2,
        "as_of": "2026-02-28",
        "label": "Parts at month end",
        "numbers": "comma",
        "mapping": {
            "item": "SKU",
            "site": "Warehouse",
            "on_hand": "Qty on Hand",
            "reserved": "Reserved",
            "demand": "Required",
            "unit": "UOM",
        },
        **extra,
    }


async def test_analyze_ordinary_export_without_publishing_or_cross_tenant_access(exchange, plant):
    buyer = exchange["owner"]
    async with get_session_factory()() as db:
        await db.execute(text("UPDATE users SET plan='trial' WHERE id=:uid"), {"uid": plant[1]["owner"]})
        await db.commit()
    params = {k: v for k, v in request().items() if k in {"content", "kind", "delimiter", "header"}}
    check = await buyer.post(API + "/columns", json=params)
    assert check.status_code == 200, check.text
    assert check.json()["mapping"] == request()["mapping"]
    assert (await buyer.get(f.BASE)).json()["imports"] == []
    first = await f.post(buyer, API, request())
    replay = await f.post(buyer, API, request())
    assert first["id"] == replay["id"]
    listing = (await buyer.get(f.BASE)).json()["imports"]
    assert len(listing) == 1 and not listing[0]["publishable"] and listing[0]["source"] == "worksheet"
    path = API + "/" + first["id"]
    report = (await buyer.get(path)).json()
    assert report["evidence"]["summary"]["short_lines"] == 1
    assert report["evidence"]["rows"][0]["values"]["item"] == "00007"
    assert report["evidence"]["rows"][0]["result"]["gap"] == 10
    assert report["evidence"]["file_sha256"] == hashlib.sha256(FILE.encode()).hexdigest()
    assert "unused-value" not in str(report)
    assert (
        await buyer.post(f.path(first) + "/publish", json={"digest": listing[0]["digest"]})
    ).status_code == 409
    assert (
        await buyer.post(f.path(first) + "/restore", json={"digest": listing[0]["digest"], "reason": "probe"})
    ).status_code == 409
    counts, head = await f.inspect(plant[0]["org"])
    assert counts == [1, 1, 0, 0] and head is None
    for name, code in (("viewer", 403), ("other", 404), ("guest", 401)):
        assert (await exchange[name].get(path)).status_code == code
        assert (await exchange[name].post(API, json=request(previous=first["id"]))).status_code == code
    assert (await buyer.post(API, json=request(source="sap", approved=True))).status_code == 422


async def test_correction_has_one_successor_and_original_proof_remains_available(exchange):
    buyer = exchange["owner"]
    invalid = request(FILE.replace("260", ""))
    first = await f.post(buyer, API, invalid)
    path = API + "/" + first["id"]
    original = (await buyer.get(path)).json()
    assert original["evidence"]["summary"] is None
    assert "reserved" in original["evidence"]["rows"][0]["reason"].lower()
    corrected = request(previous=first["id"])
    second = await f.post(buyer, API, corrected)
    assert second["id"] == (await f.post(buyer, API, corrected))["id"]
    before = (await buyer.get(path)).json()
    assert before["evidence"] == original["evidence"] and before["next_id"] == second["id"]
    assert (await buyer.post(API, json={**corrected, "label": "conflict"})).status_code == 409
    # Two stale tabs must not create two different latest corrections.
    answers = await asyncio.gather(
        *(
            buyer.post(API, json=request(FILE.replace("260", amount), previous=second["id"]))
            for amount in ("249", "251")
        )
    )
    assert sorted(x.status_code for x in answers) == [201, 409]
    assert len((await buyer.get(f.BASE)).json()["imports"]) == 3


async def test_altered_persisted_rows_cannot_be_exported_or_reused(exchange, plant):
    buyer = exchange["owner"]
    first = await f.post(buyer, API, request())
    async with get_session_factory()() as db:
        await db.execute(
            text("UPDATE import_rows SET normalized='{}' WHERE org_id=:org AND batch_id=:bid"),
            {"org": plant[0]["org"], "bid": first["id"]},
        )
        await db.commit()
    assert (await buyer.get(API + "/" + first["id"])).status_code == 409
    assert (await buyer.post(API, json=request(previous=first["id"]))).status_code == 409


async def test_offline_report_checks_the_original_bytes_and_keeps_sample_history(exchange, tmp_path):
    import subprocess
    import sys
    from pathlib import Path

    from src.imports import worksheet

    buyer = exchange["owner"]
    first = await f.post(buyer, API, request(sample=True))
    second = await f.post(buyer, API, request(previous=first["id"], sample=False))
    path = API + "/" + second["id"]
    result = (await buyer.get(path)).json()
    proof = result["evidence_sha256"]
    assert result["evidence"]["policy"]["sample"]
    assert (
        result["evidence"]["policy"]["previous_sha256"]
        == (await buyer.get(API + "/" + first["id"])).json()["evidence_sha256"]
    )
    download = path + "/evidence?digest="
    assert (await buyer.get(download + "0" * 64)).status_code == 409
    assert (await exchange["other"].get(download + proof)).status_code == 404
    data = await buyer.get(download + proof)
    assert data.status_code == 200 and "no-store" in data.headers["cache-control"]
    assert hashlib.sha256(data.content).hexdigest() == proof
    assert data.json() == result["evidence"]
    out = tmp_path / "result.json"
    original = tmp_path / "stock.csv"
    original.write_bytes(FILE.encode())
    out.write_bytes(data.content)

    def replay():
        return subprocess.run(
            [
                sys.executable,
                "-I",
                "-S",
                str(Path(worksheet.__file__).resolve()),
                str(out),
                str(original),
                proof,
            ],
            check=False,
            capture_output=True,
        )

    assert replay().returncode == 0
    original.write_bytes(FILE.replace("unused-value", "changed").encode())
    assert replay().returncode != 0
    original.write_bytes(FILE.encode())
    out.write_bytes(data.content + b" ")
    assert replay().returncode != 0
