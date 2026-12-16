"""Pipe browser events to the installed add-in, leaving keys and CAD in Python."""

import asyncio
import hashlib
import json
import os
from pathlib import Path
from urllib.request import OpenerDirector

import pytest
from installed_host import Installed


async def drive_palette(lab, tmp, destination, drop_ack):
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("FUSION_TEST_API", lab["api"])
        patch.setenv("FUSION_TEST_WEB", lab["web"])
        patch.setenv("FUSION_TEST_KEY", lab["read_write"])
        host = Installed(tmp, patch)
        host.launch()
        try:
            await _run(host, destination, lab["read_write"], drop_ack)
            assert len(host.exports) == 4 and len(host.opened) == 2 and len(set(host.opened)) == 1
            return host.opened[0]
        finally:
            host.stop()


async def _run(host, destination, key, drop_ack):
    driver = Path(__file__).with_suffix(".mjs")
    allowed = ("PATH", "HOME", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH", "LANG", "SystemRoot")
    child = await asyncio.create_subprocess_exec(
        "node",
        str(driver),
        str(destination),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        env={k: os.environ[k] for k in allowed if k in os.environ},
    )
    original = vars(host.source).copy()
    try:
        async with asyncio.timeout(120):
            reply = {
                "url": host.palette.url,
                "archive_sha256": hashlib.sha256(host.archive.read_bytes()).hexdigest(),
            }
            while True:
                payload = json.dumps(reply)
                assert key not in payload
                child.stdin.write((payload + "\n").encode())
                await child.stdin.drain()
                line = await child.stdout.readline()
                if not line:
                    break
                command = json.loads(line)
                response = None
                if "action" in command:
                    with pytest.MonkeyPatch.context() as network:
                        if command["action"] == "confirm":
                            network.setattr(OpenerDirector, "open", drop_ack)
                        response = await asyncio.to_thread(host.message, command["action"], **command["fields"])
                else:
                    vars(host.source).update(original)
                    case = command["active"]
                    if case == "switched":
                        host.source.id = "urn:fixture:other"
                    elif case == "newer":
                        host.source.versionNumber += 1
                        host.source.versionId = "urn:fixture:1?v=3"
                    elif case == "long":
                        host.source.name = "عينة · 部品 · Série ".ljust(112, "X")
                    else:
                        assert case == "original"
                reply = {"message": response, "exported": len(host.exports), "opened": len(host.opened)}
            assert await child.wait() == 0
    finally:
        if child.returncode is None:
            child.kill()
            await child.wait()
