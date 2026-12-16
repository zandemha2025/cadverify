"""A local linked extract can support a review. It can never authorize a supplier order."""

import json

from src.planning.examples import preview_body

from tests import test_import_staging_pg as files
from tests.test_usages_pg import API, body, grant, post

plant = files.plant
exchange = files.exchange
pytestmark = files.pytestmark
SCENARIOS = "/api/v1/planning/scenarios"


async def test_synchronized_local_packet_and_superseded_drawing(exchange, plant):
    org, users, clients, mesh, _ = plant
    owner = exchange["owner"]
    admin = clients["owner"]
    request = body(mesh, "SITE-A")
    request["duty"] = "label holder"
    request["requirements"].update(quantity=10)
    usage = await post(admin, API, request)
    target = API + "/" + usage["id"]
    authority = {
        "usage_id": usage["id"],
        "usage_version": "1",
        "drawing": "B",
        "part_id": usage["design"]["part_number"],
    }
    audit = {}
    for source in ("sap", "teamcenter", "quality", "sourcing"):
        data, rows = files.editable(source)
        if source == "teamcenter":
            rows[1]["part_id"] = authority["part_id"]
            rows[3].update(**authority)
            rows[3]["sha256"] = mesh
        elif source == "quality":
            rows = rows[:1]
            rows[0].update(**authority, lot="H1", inspection_plan="I1")
        else:
            for row in rows:
                row.update(**authority)
        data.update(content=json.dumps(rows), expected_rows=len(rows))
        preview = await files.stage(owner, data)
        assert preview["publishable"]
        report = await files.publish(owner, preview)
        assert report["external_writes"] == 0 and report["applied"] == len(rows)
        again = await files.stage(owner, data)
        assert again["id"] == preview["id"] and (await files.publish(owner, again))["applied"] == 0
        audit[source] = report["summary"]
    assert audit["sap"]["orders"][0]["received"] == "4"
    assert audit["teamcenter"]["parent_first"] == ["parent", "insert"]
    assert not audit["quality"]["held_lots"]
    assert audit["sourcing"]["comparable_terms"]
    baseline = await files.inspect(org["org"])
    example = preview_body("spares-replay")
    case = example["inputs"]["spares"]
    case["usages"][0].update(site=usage["site"], geometry=mesh, part=authority["part_id"])
    payload = {**example, "usage_id": usage["id"], "usage_version": 1, "title": "Source alignment"}
    mismatch = await post(
        owner, "/api/v1/planning/preview", {k: v for k, v in payload.items() if k != "title"}, 200
    )
    assert not mismatch["report"]["sector"]["reference_matches"]
    assert mismatch["report"]["sector"]["break_even_each_cents"] is None
    case["usages"][0].update({k: usage[k] for k in ("program", "variant", "occurrence")})
    saved = await post(owner, SCENARIOS, payload)
    assert saved["report"]["sector"]["reference_matches"]
    assert {row["source"] for row in saved["evidence"]["sources"]} == set(audit)
    path = SCENARIOS + "/" + saved["id"]
    assert (await exchange["other"].get(path + "/packet")).status_code == 404
    for name, role in (("engineering", "engineering"), ("quality", "quality"), ("purchasing", "sourcing")):
        await grant(admin, target, users[name], "read")
        await grant(admin, target, users[name], name)
        current = await post(
            exchange[name],
            path + "/reviews",
            {
                "role": role,
                "decision": "reviewed",
                "expected_version": 1,
                "input_sha256": saved["input_sha256"],
                "reason": "Compared the training records",
                "valid_days": 3,
            },
            200,
        )
        assert current["reviews"][-1]["current"]
    packet = await owner.get(path + "/packet?version=1")
    assert packet.status_code == 200
    record = packet.json()
    assert record["pending_reviews"] == [] and record["synthetic"] and record["status"] == "hold"
    assert "order" in record["report"]["denied_actions"]
    case["baseline"]["tolerance_um"] = 40
    changed = await post(owner, path + "/revisions", {"expected_version": 1, "inputs": example["inputs"]})
    assert not changed["reviews"] and changed["version"] == 2
    assert (await owner.get(path + "/packet?version=1")).status_code == 409
    old = (await owner.get(path + "?version=1")).json()
    assert old["stale"] and not any(item["current"] for item in old["reviews"])
    assert (await owner.post(path + "/replay?version=1")).json()["matches"]
    assert await files.inspect(org["org"]) == baseline
