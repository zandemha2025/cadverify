"""Run the production public routers against fresh local fixtures and record the resulting rows."""
import asyncio
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import text

from src.db.engine import get_session_factory
from tests.test_rfq_supplier_copy_pg import _seed
from tests.test_supplier_links_pg import _client

HERE = Path(__file__).resolve().parent
FRONT = HERE.parents[1] / "frontend"


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@contextmanager
def server(command, cwd, log):
    with log.open("w") as output:
        process = subprocess.Popen(command, cwd=cwd, start_new_session=True,
                                   stdout=output, stderr=subprocess.STDOUT)
        try:
            yield process
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()


def doctor(proc, url, marker):
    for _ in range(100):
        if proc.poll() is not None:
            break
        try:
            with urllib.request.urlopen(url, timeout=15) as response:
                if marker in response.read().decode():
                    return
        except OSError:
            pass
        time.sleep(0.25)
    raise RuntimeError(f"Local server failed readiness check for {marker!r}. Check the server logs.")


async def seed():
    links = []
    for qty, note in [(420, None), (1000000, "مراجعة • 試作 • review " + "FixtureRev2026_" * 7), (1, None)]:
        w = await _seed()
        async with await _client(w) as client:
            made = await client.post(f"/api/v1/cost-decisions/{w['single']}/share",
                                     json={"quantity": qty, "note": note})
            made.raise_for_status()
            links.append(made.json()["share_url"])
        if qty == 1:
            async with get_session_factory()() as s:
                await s.execute(text("UPDATE cost_decisions SET share_options=NULL WHERE ulid=:u"),
                                {"u": w["single"]})
                await s.commit()
    return links


async def confirm(out):
    async with get_session_factory()() as s:
        rows = (await s.execute(text(
            "SELECT process, quantity, actual_unit_cost_usd, stand_in FROM ground_truth_records "
            "WHERE shop LIKE 'StudyShop%' ORDER BY quantity"
        ))).all()
    values = [[p, q, float(c), unknown] for p, q, c, unknown in rows]
    (out / "stored.json").write_text(json.dumps(values))
    if values != [["cnc_5axis", q, 12.75, True] for q in (420, 1000000)]:
        raise RuntimeError(f"Unexpected supplier receipts {values}")


def main(scratch, out):
    if not os.environ.get("DATABASE_URL", "").endswith(f"@/postgres?host={scratch}"):
        raise RuntimeError("Start only with verify.sh and its disposable database.")
    links = asyncio.run(seed())
    web = scratch / "web"
    web.mkdir()
    for name in ("src", "public"):
        shutil.copytree(FRONT / name, web / name)
    for name in ("package.json", "tsconfig.json", "next.config.ts", "postcss.config.mjs", "package-lock.json"):
        shutil.copy(FRONT / name, web / name)
    (web / "node_modules").symlink_to(FRONT / "node_modules", target_is_directory=True)
    fixture = web / "src/app/proof-fixture"
    fixture.mkdir()
    shutil.copy(HERE / "fixture.tsx", fixture / "page.tsx")
    api_port = str(port())
    api = os.environ["API_BASE"] = f"http://127.0.0.1:{api_port}"
    with server([sys.executable, "-m", "uvicorn", "tests.test_supplier_links_pg:_app",
                 "--factory", "--port", api_port, "--host", "127.0.0.1", "--no-access-log"],
                Path.cwd(), out / "api-server.log") as backend:
        doctor(backend, api + links[0], '"quote_enabled":true')
        ui_port = str(port())
        origin = f"http://127.0.0.1:{ui_port}"
        with server(["node", "node_modules/next/dist/bin/next", "dev", "--webpack",
                     "-H", "127.0.0.1", "-p", ui_port], web, out / "next.log") as frontend:
            doctor(frontend, origin + links[0], "single.stl")
            print("Doctor passed. Local part renders with quoting enabled.", flush=True)
            subprocess.run(["node", str(HERE / "browser.mjs"), origin, str(out), *links], check=True)
            asyncio.run(confirm(out))
            print("Browser submissions match the two quarantined receipts.")


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
