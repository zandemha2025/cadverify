"""Hold and retry boundaries with real local stores and disposable PostgreSQL."""

import asyncio
import os
from datetime import timedelta

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import select, update
from src.db.engine import get_session_factory
from src.db.models import DataDeletion
from src.db.tenant_controls import ControlledObject, DataHold, TenantPolicy
from src.services import account_deletion_service as accounts
from src.services import data_deletion_service as deletion

from tests import test_account_deletion_pg as account_setup
from tests import test_data_deletion_pg as setup

stores = setup.stores
pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        not os.environ.get("DATABASE_URL", "").startswith("postgresql"),
        reason="requires PostgreSQL",
    ),
]


@pytest.fixture(autouse=True)
def _local_direct_uploads(monkeypatch, stores):
    # An explicit deployment override otherwise takes precedence over the fixture's store.
    monkeypatch.setenv("DIRECT_UPLOAD_LOCAL_ROOT", str(stores / "objects" / "direct-uploads"))


@pytest_asyncio.fixture
async def world(stores):
    data = await setup._world(stores)
    try:
        yield data
    finally:
        await setup._cleanup(data)


async def _hold(org, owner, resource=None):
    async with get_session_factory()() as db:
        hold = DataHold(
            org_id=org,
            resource=resource,
            owner_id=owner,
            reason="private-custody-marker",
        )
        db.add(hold)
        await db.commit()
        return hold.id


async def _release(org, hold_id):
    async with get_session_factory()() as db:
        await db.execute(
            update(DataHold)
            .where(DataHold.org_id == org, DataHold.id == hold_id)
            .values(
                released_at=deletion.now_utc(),
                released_by=DataHold.owner_id,
                release_reason="Fixture complete",
            )
        )
        await db.commit()


def _request(world, label):
    return {
        "org_id": world.orgs["A"],
        "mesh_hash": world.parts[label]["hash"],
        "user_id": world.users["admin"],
        "org_role": "admin",
        "include_copies": False,
    }


def _files(root, part):
    return (
        setup._obj(
            root, "source-artifacts", f"{part['org']}/{part['hash']}/costable-v2-mm.stl"
        ),
        setup._obj(root, "cost-pdf", f"cost-{part['decision']}-abcdef12.pdf"),
        root / "pdf" / f"{part['analysis']}.v3.pdf",
        setup._obj(root, "meshes", f"{part['hash']}.bin"),
    )


async def _queue(world, label="Q"):
    async with get_session_factory()() as db:
        return (await deletion.delete_part(db, **_request(world, label))).ulid


async def _close_b(world):
    async with get_session_factory()() as db:
        receipt = await deletion.delete_organization(
            db,
            org_id=world.orgs["B"],
            user_id=world.users["outsider"],
            confirm_name=f"Acme B {world.tag}",
            keep_plan=True,
        )
    return await deletion.process(receipt.ulid, force=True)


async def test_other_organization_sweep_preserves_pending_held_blobs_and_pdfs(
    stores, world
):
    org = world.orgs["A"]
    part = world.parts["Q"]
    files = _files(stores, part)
    before = [path.read_bytes() for path in files]
    receipt = await _queue(world)
    hold_id = await _hold(org, world.users["admin"], part["hash"])
    paused = await deletion.process(receipt, force=True)
    assert paused.steps_done == paused.attempts == 0

    other = await _close_b(world)
    assert other.status == "done"
    assert not _files(stores, world.parts["BP"])[1].exists()
    assert all(path.exists() for path in files), [
        path.name for path in files if not path.exists()
    ]
    assert [path.read_bytes() for path in files] == before
    view = deletion.serialize_receipt(paused)
    assert view["files"]["state"] == "paused_hold" and not view["files"]["retrying"]
    assert "private-custody-marker" not in str(view)

    await _release(org, hold_id)
    resumed = await deletion.process(receipt, force=True)
    assert resumed.status == "done" and resumed.ulid == receipt
    assert not any(path.exists() for path in files)
    assert deletion.serialize_receipt(resumed)["files"]["state"] == "complete"
    assert await deletion.process(receipt, force=True) is None
    assert (
        await setup._count("SELECT count(*) FROM data_deletions WHERE org_id=:o", o=org)
        == 1
    )


@pytest.mark.parametrize(
    "target,retained,record",
    [("P", "C", "derived-from.json"), ("C", "P", "fixes/fillet.json")],
)
@pytest.mark.parametrize("late", [False, True])
async def test_kept_lineage_is_part_of_the_hold_check(
    stores, world, target, retained, record, late
):
    org = world.orgs["A"]
    kept_hash = world.parts[retained]["hash"]
    lineage = setup._obj(stores, "source-artifacts", f"{org}/{kept_hash}/{record}")
    source = _files(stores, world.parts[target])[0]
    before = (source.read_bytes(), lineage.read_bytes())
    request = _request(world, target)
    if late:
        receipt = await _queue(world, target)
    hold_id = await _hold(org, world.users["admin"], kept_hash)
    if late:
        paused = await deletion.process(receipt, force=True)
        assert (source.exists(), lineage.read_bytes()) == (True, before[1])
        assert paused.steps_done == paused.attempts == 0
    else:
        async with get_session_factory()() as db:
            for operation in (deletion.part_deletion_preview, deletion.delete_part):
                with pytest.raises(HTTPException, match="409"):
                    await operation(db, **request)
        assert (await setup._rows_for(org, request["mesh_hash"]))["analyses"] == 1
        assert (
            await setup._count(
                "SELECT count(*) FROM data_deletions WHERE org_id=:o", o=org
            )
            == 0
        )
    assert (source.read_bytes(), lineage.read_bytes()) == before
    await _release(org, hold_id)
    if not late:
        receipt = await _queue(world, target)
    assert (await deletion.process(receipt, force=True)).status == "done"
    assert not source.exists() and lineage.read_bytes() != before[1]
    assert _files(stores, world.parts[retained])[0].exists()


@pytest.mark.parametrize("mode,incident", [("standard", True), ("restricted", False)])
async def test_policy_change_stops_queued_file_work(stores, world, mode, incident):
    receipt = await _queue(world)
    org = world.orgs["A"]
    files = _files(stores, world.parts["Q"])
    before = [p.read_bytes() for p in files]
    async with get_session_factory()() as db:
        db.add(
            TenantPolicy(
                org_id=org,
                version=1,
                profile={"mode": mode, "incident_hold": incident},
                retention={},
                audit_salt=os.urandom(32),
            )
        )
        await db.commit()
    for _ in range(2):
        paused = await deletion.process(receipt, force=True)
        assert (
            paused.status == "removing_files"
            and paused.steps_done == paused.attempts == 0
        )
        assert deletion.serialize_receipt(paused)["files"]["state"] == "paused_policy"
        assert [p.read_bytes() for p in files] == before
    async with get_session_factory()() as db:
        await db.execute(
            update(TenantPolicy)
            .where(TenantPolicy.org_id == org)
            .values(profile={"mode": "standard", "incident_hold": False}, version=2)
        )
        await db.commit()
    assert (await deletion.process(receipt, force=True)).status == "done"
    assert not any(p.exists() for p in files)


@pytest.mark.parametrize("scope", ["organization", "account"])
@pytest.mark.parametrize("barrier", ["hold", "controlled"])
async def test_known_denial_precedes_billing_and_is_visible_at_preview(
    stores, scope, barrier
):
    fixture = await account_setup._world(stores)
    org, person = fixture.orgs["Mine"], fixture.users["me"]
    calls = []

    async def cancel(subscription_id, request_id):
        calls.append((subscription_id, request_id))

    try:
        if barrier == "hold":
            await _hold(org, person, fixture.mine["hash"])
        else:
            async with get_session_factory()() as db:
                db.add(
                    ControlledObject(
                        org_id=org,
                        owner_id=person,
                        data_class="upload",
                        policy_version=1,
                        region="local",
                        key_version="test",
                        digest="0" * 64,
                        nonce=os.urandom(12),
                        ciphertext=b"fixture",
                    )
                )
                await db.commit()
        async with get_session_factory()() as db:
            with pytest.raises(HTTPException, match="409"):
                if scope == "organization":
                    await deletion.delete_organization(
                        db,
                        org_id=org,
                        user_id=person,
                        confirm_name=f"Acme Mine {fixture.tag}",
                        cancel_subscription=cancel,
                    )
                else:
                    await accounts.delete_account(
                        db,
                        user_id=person,
                        confirm_email=fixture.email,
                        cancel_subscription=cancel,
                    )
        assert calls == []
        assert _files(stores, fixture.mine)[0].exists()
        assert (
            await setup._count(
                "SELECT count(*) FROM data_deletions WHERE org_id=:o", o=org
            )
            == 0
        )
        async with get_session_factory()() as db:
            if scope == "organization":
                with pytest.raises(HTTPException, match="409"):
                    await deletion.org_deletion_preview(db, org, person)
            else:
                preview = await accounts.account_deletion_preview(db, person)
                assert (
                    not preview["can_delete"]
                    and preview["blockers"][0]["org_id"] == org
                )
                assert "private-custody-marker" not in str(preview)
    finally:
        await account_setup._cleanup(fixture)


@pytest.mark.parametrize("final", [False, True])
async def test_restored_second_organization_pauses_the_entire_account_receipt(
    stores, world, final
):
    # A restored tenant can have an active hold while an old receipt still refers to its prefixes.
    a, b = world.orgs["A"], world.orgs["B"]
    steps = [
        {"kind": "prefix", "store": "source-artifacts", "value": org} for org in (a, b)
    ]
    async with get_session_factory()() as db:
        row = DataDeletion(
            scope="account",
            org_id=a,
            target="fixture",
            steps_json=steps,
            steps_total=2,
            steps_done=2 if final else 0,
            status="done" if final else "removing_files",
            final_sweep_due_at=deletion.now_utc() - timedelta(minutes=1),
        )
        db.add(row)
        await db.commit()
        receipt = row.ulid

    held = await _hold(b, world.users["outsider"])
    files = [_files(stores, world.parts[label])[0] for label in ("Q", "BP")]
    before = [p.read_bytes() for p in files]

    async def run():
        if final:
            return await deletion.final_sweep(receipt)
        return await deletion.process(receipt, force=True)

    await run()
    assert all(p.exists() for p in files)
    assert [p.read_bytes() for p in files] == before
    async with get_session_factory()() as db:
        saved = await db.scalar(
            select(DataDeletion).where(DataDeletion.ulid == receipt)
        )
        assert deletion.serialize_receipt(saved)["files"]["state"] == "paused_hold"
        assert saved.final_sweep_due_at is not None
    await _release(b, held)
    resumed = await run()
    assert resumed.ulid == receipt and resumed.files_removed > 0
    assert not any(p.exists() for p in files)
    assert deletion.serialize_receipt(resumed)["files"]["state"] == (
        "complete" if final else "pending_sweep"
    )


async def test_configured_upload_store_failure_cannot_issue_a_completed_receipt(
    stores, world, monkeypatch, caplog
):
    chunk = setup._obj(stores, "direct-uploads", f"incoming/{world.orgs['B']}/fixture")
    chunk.parent.mkdir(parents=True)
    chunk.write_bytes(b"unfinished chunk")
    real_store = deletion._store

    def outage(name):
        if name == "direct-uploads":
            raise OSError("private-fixture-path")
        return real_store(name)

    with monkeypatch.context() as patch:
        patch.setattr(deletion, "_store", outage)
        failed = await _close_b(world)
        assert failed.status == "removing_files"
        assert deletion.serialize_receipt(failed)["files"]["state"] == "retrying"
        assert "private-fixture-path" not in str(failed.last_error) + caplog.text
        assert chunk.read_bytes() == b"unfinished chunk"
    retried = await deletion.process(failed.ulid, force=True)
    assert retried.status == "done" and not chunk.exists()
    assert deletion.serialize_receipt(retried)["files"]["state"] == "pending_sweep"
    assert await deletion.final_sweep(retried.ulid) is None
    async with get_session_factory()() as db:
        await db.execute(
            update(DataDeletion)
            .where(DataDeletion.ulid == failed.ulid)
            .values(final_sweep_due_at=deletion.now_utc() - timedelta(seconds=1))
        )
        await db.commit()
    swept = await deletion.final_sweep(failed.ulid)
    assert (
        swept.ulid == failed.ulid
        and deletion.serialize_receipt(swept)["files"]["state"] == "complete"
    )
    assert await deletion.final_sweep(failed.ulid) is None


@pytest.mark.parametrize("retire", ["part", "organization"])
async def test_shared_mesh_waits_for_the_last_claimant_even_after_both_rows_are_gone(
    stores, world, retire
):
    first = await _queue(world, "P")
    held = await _hold(world.orgs["A"], world.users["admin"], world.parts["P"]["hash"])
    mesh = _files(stores, world.parts["P"])[3]
    content = mesh.read_bytes()
    if retire == "part":
        async with get_session_factory()() as db:
            receipt = await deletion.delete_part(
                db,
                org_id=world.orgs["B"],
                mesh_hash=world.parts["BP"]["hash"],
                user_id=world.users["outsider"],
                org_role="admin",
            )
        other = await deletion.process(receipt.ulid, force=True)
    else:
        other = await _close_b(world)
    assert other.status == "done"
    assert mesh.exists() and mesh.read_bytes() == content
    await _release(world.orgs["A"], held)
    assert (await deletion.process(first, force=True)).status == "done"
    assert not mesh.exists()


async def test_a_duplicate_request_releases_its_lock_before_the_inline_worker(world):
    first = await _queue(world)
    async with get_session_factory()() as db:
        duplicate = await deletion.delete_part(db, **_request(world, "Q"))
        assert duplicate.ulid == first
        done = await asyncio.wait_for(deletion.process(first, force=True), timeout=3)
    assert done.status == "done" and done.attempts == 1


async def test_two_immediate_workers_count_each_file_once(stores, world):
    receipt = await _queue(world)
    files = _files(stores, world.parts["Q"])
    results = await asyncio.gather(
        *(deletion.process(receipt, force=True) for _ in range(2))
    )
    assert sum(r is not None for r in results) == 1
    done = next(r for r in results if r)
    assert (
        done.attempts == 1
        and done.status == "done"
        and done.steps_total == done.steps_done
    )
    assert done.files_removed >= len(files) and not any(p.exists() for p in files)


async def test_stop_after_retry_budget_preserves_unreached_storage(
    stores, world, monkeypatch
):
    receipt = await _queue(world)
    files = _files(stores, world.parts["Q"])
    before = [p.read_bytes() for p in files]

    def provider_offline(store):
        raise OSError("private-object-key")

    monkeypatch.setattr(deletion, "MAX_ATTEMPTS", 2)
    monkeypatch.setattr(deletion, "_store", provider_offline)
    retry = await deletion.process(receipt, force=True)
    assert deletion.serialize_receipt(retry)["files"]["state"] == "retrying"
    failed = await deletion.process(receipt, force=True)
    view = deletion.serialize_receipt(failed)
    assert view["files"]["state"] == "failed" and not view["files"]["retrying"]
    assert failed.attempts == 2 and failed.steps_done == 0
    assert "private-object-key" not in str(view) + failed.last_error
    assert await deletion.process(receipt, force=True) is None
    assert [p.read_bytes() for p in files] == before


async def test_late_writes_and_partial_final_sweep_failure_do_not_claim_completion(
    stores, world, monkeypatch
):
    row = await _close_b(world)
    assert deletion.serialize_receipt(row)["completed_at"] is None
    files = [
        setup._obj(stores, name, f"{world.orgs['B']}/late.bin")
        for name in ("source-artifacts", "designs")
    ]
    for p in files:
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"late")
    monkeypatch.setattr(
        deletion, "now_utc", lambda: row.final_sweep_due_at + timedelta(seconds=1)
    )
    real = deletion._store

    def outage(name):
        if name == "designs":
            raise OSError("private-retry-path")
        return real(name)

    with monkeypatch.context() as patch:
        patch.setattr(deletion, "_store", outage)
        assert await deletion.final_sweep(row.ulid) is None
    assert not files[0].exists() and files[1].read_bytes() == b"late"
    async with get_session_factory()() as db:
        saved = await db.scalar(
            select(DataDeletion).where(DataDeletion.ulid == row.ulid)
        )
        assert saved.files_removed == row.files_removed + 1
        assert "private-retry-path" not in saved.last_error
        retry = deletion.serialize_receipt(saved)
        assert retry["files"]["state"] == "retrying" and retry["completed_at"] is None
    done = await deletion.final_sweep(row.ulid)
    assert done.files_removed == row.files_removed + 2 and not files[1].exists()
    complete = deletion.serialize_receipt(done)
    assert (
        complete["completed_at"] == deletion.now_utc().isoformat()
        and complete["files"]["state"] == "complete"
    )


@pytest.mark.parametrize("scope", ["organization", "account"])
async def test_hold_during_billing_stops_deletion_and_reports_prior_cancellation(
    stores, scope
):
    fixture = await account_setup._world(stores)
    org, person = fixture.orgs["Mine"], fixture.users["me"]
    calls = []

    async def cancel(subscription_id, request_id):
        calls.append(subscription_id)
        await _hold(org, person)

    try:
        async with get_session_factory()() as db:
            with pytest.raises(HTTPException, match="409") as error:
                if scope == "organization":
                    await deletion.delete_organization(
                        db,
                        org_id=org,
                        user_id=person,
                        confirm_name=f"Acme Mine {fixture.tag}",
                        cancel_subscription=cancel,
                    )
                else:
                    await accounts.delete_account(
                        db,
                        user_id=person,
                        confirm_email=fixture.email,
                        cancel_subscription=cancel,
                    )
        assert calls == [f"sub_{fixture.tag}"]
        assert "already cancelled" in str(error.value.detail)
        assert _files(stores, fixture.mine)[0].exists()
        assert (
            await setup._count(
                "SELECT count(*) FROM data_deletions WHERE org_id=:o", o=org
            )
            == 0
        )
    finally:
        await account_setup._cleanup(fixture)
