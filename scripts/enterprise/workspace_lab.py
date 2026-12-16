"""Run the enterprise browser journeys against an isolated production build of the current commit."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
from contextlib import ExitStack
from datetime import UTC, datetime
from pathlib import Path

import httpx
import redis
from PIL import Image
from ulid import ULID

ROOT = Path(__file__).resolve().parents[2]
CONTRACTS = json.loads(Path(__file__).with_name("browser_contracts.json").read_text(encoding="utf-8"))
JOURNEYS = tuple(CONTRACTS)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def snapshot(root, sha):
    """Build from tracked sources only. Ignore the operator's environment files and dev server cache."""
    archive = root.parent / "input.tar"
    git("archive", "-o", str(archive), sha, "backend", "frontend", "scripts", "integrations/fusion360")
    with tarfile.open(archive) as tree:
        tree.extractall(root, filter="data")
    archive.unlink()
    for folder in (root / "backend", root / "frontend"):
        if any(p.name != ".env.example" for p in folder.glob(".env*")):
            raise RuntimeError("The archived tree contains environment configuration.")
    for file in ("package.json", "package-lock.json"):
        if (root / "frontend" / file).read_bytes() != (ROOT / "frontend" / file).read_bytes():
            raise RuntimeError("The checkout's dependency files differ from the selected commit.")
    modules = ROOT / "frontend/node_modules"
    if not (modules / "next/dist/bin/next").is_file():
        raise RuntimeError("Install the locked frontend dependencies first.")
    dest = root / "frontend/node_modules"
    # Copy rather than symlink. Next must not follow links outside its project root.
    if sys.platform == "darwin":
        subprocess.run(["cp", "-cR", str(modules), str(dest)], check=True)
    else:
        shutil.copytree(modules, dest, symlinks=True)


def ports(count):
    with ExitStack() as resources:
        offered = []
        for _ in range(count):
            sock = resources.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            offered.append(sock.getsockname()[1])
        return offered


def token():
    return base64.b64encode(secrets.token_bytes(32)).decode()


def browser_cache():
    if os.getenv("PLAYWRIGHT_BROWSERS_PATH"):
        return os.environ["PLAYWRIGHT_BROWSERS_PATH"]
    cache = "Library/Caches" if sys.platform == "darwin" else ".cache"
    return str(Path.home() / cache / "ms-playwright")


def stop(proc):
    if proc.poll() is None:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(15)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def check_artifact(path: Path):
    if path.suffix == ".png":
        with Image.open(path, formats=["PNG"]) as screenshot:
            if screenshot.width < 200 or screenshot.height < 100:
                raise ValueError(f"Expected a browser frame at {path.name}.")
            screenshot.verify()
        with Image.open(path, formats=["PNG"]) as screenshot:
            if all(lo == hi for lo, hi in screenshot.convert("RGB").getextrema()):
                raise ValueError(f"The browser frame at {path.name} is blank.")
        return
    if path.name == "timings.json":
        data = json.loads(path.read_text())
        times = data.get("ms") if isinstance(data, dict) else None
        if (
            not isinstance(times, list)
            or len(times) != 5
            or any(type(t) is not int or t < 1 for t in times)
            or sorted(times)[2] != data.get("median")
            or data.get("limit") != 2000
            or data["median"] > 2000
        ):
            raise ValueError("The five timed trials do not support the reported median.")
        return
    raise ValueError(f"Unknown browser evidence format at {path.name}.")


def passed(path, journey=None):
    data = json.loads(path.read_text())
    assertions = data.get("checks") if isinstance(data, dict) else None
    if not isinstance(assertions, list) or not assertions or data.get("errors") != []:
        raise ValueError(f"Missing checks or uncaught browser error in {path.name}")
    labels = set()
    for item in assertions:
        if isinstance(item, dict):
            label, ok = item.get("name"), item.get("pass")
        elif isinstance(item, list) and len(item) == 2:
            label, ok = item
        else:
            raise ValueError("Malformed browser assertion")
        if not isinstance(label, str) or not label.strip() or ok is not True:
            raise ValueError(f"Failed or unlabeled assertion in {path.name}")
        labels.add(label)
    if journey:
        contract = CONTRACTS[journey]
        if len(assertions) < contract["minimum"]:
            raise ValueError(f"{journey} stopped before its minimum number of checks.")
        missing = set(contract["required"]) - labels
        if missing:
            raise ValueError(f"{journey} did not demonstrate: {sorted(missing)}")
        if filename := contract.get("artifact"):
            asset = path.parent / filename
            if not asset.is_file() or asset.is_symlink():
                raise ValueError(f"{journey} is missing {filename}.")
            check_artifact(asset)
    return len(assertions)


def signatures(folder):
    return {
        str(p.relative_to(folder)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(folder.rglob("*"))
        if p.is_file() and p != folder / "status.json" and "diagnostics" not in p.relative_to(folder).parts
    }


def result_path(folder, name):
    return folder / name / ("progress.json" if name == "progress" else "results.json")


def failure_context(base: Path, folder: Path, name: str) -> dict:
    """Expose only known source locations and a count. Logs can contain private test links."""
    details = {}
    try:
        trace = (base / (name + ".log")).read_text(errors="replace")[-12000:]
        locations = []
        for script, position in re.findall(r"/scripts/enterprise/([a-z0-9_-]+\.mjs):(\d{1,5}:\d{1,4})\b", trace):
            if Path(__file__).with_name(script).is_file():
                locations.append(script + ":" + position)
        if locations:
            details["locations"] = list(dict.fromkeys(locations))[:5]
    except OSError:
        pass
    try:
        evidence = json.loads(result_path(folder, name).read_bytes())
        if isinstance(evidence, dict) and isinstance(evidence.get("checks"), list):
            details["attempted"] = len(evidence["checks"])
    except (OSError, ValueError):
        pass
    return details


def check_revision(manifest, commit, tree):
    if manifest.get("source") != commit or manifest.get("tree") != tree:
        raise ValueError("The evidence does not match the requested Git revision.")


def validate_bundle(folder, manifest, expected):
    """Recount delivered checks and compare every file. A subset cannot prove the full run."""
    if manifest.get("passed") is not True or not expected or manifest.get("requested") != list(expected):
        raise ValueError("The browser run did not finish the requested suite.")
    for field in ("source", "tree"):
        if not re.fullmatch("[a-f0-9]{40}", str(manifest.get(field))):
            raise ValueError("The evidence must identify a commit and tree.")
    if not manifest.get("artifacts") or signatures(folder) != manifest["artifacts"]:
        raise ValueError("Browser evidence changed or is missing.")
    journeys = manifest.get("journeys", {})
    if set(journeys) != set(expected) or not set(journeys) <= set(JOURNEYS):
        raise ValueError("The delivered journeys differ from the requested suite.")
    total = 0
    for name in expected:
        doc = result_path(folder, name)
        if not doc.is_file():
            raise ValueError(f"Missing result file for {name}")
        count = passed(doc, name)
        if journeys[name].get("passed") is not True or count != journeys[name].get("checks"):
            raise ValueError(f"The totals for {name} do not match the recorded assertions.")
        for frame in doc.parent.rglob("*.png"):
            if frame != doc.parent / CONTRACTS[name].get("artifact", ""):
                check_artifact(frame)
        total += count
    if total != manifest.get("checks"):
        raise ValueError("Browser check total does not match.")


def emit(path, data):
    path.write_text(json.dumps(data, indent=2) + "\n")


class Lab:
    def __init__(self, base, out, sha):
        self.root = base / "tree"
        self.base, self.out, self.sha = base, out, sha
        self.web, self.api, self.pg, self.cache = ports(4)
        self.org = str(ULID())
        self.location_org = str(ULID())
        self.procs = {}
        self.db_pw, self.cache_pw = secrets.token_hex(24), secrets.token_hex(24)
        self.app = f"http://127.0.0.1:{self.web}"
        self.backend = f"http://127.0.0.1:{self.api}"
        self.home = base / "home"
        self.home.mkdir()
        paths = ["."]
        if sys.platform == "darwin":
            import psutil

            paths.append(str(Path(psutil.__file__).parent.parent))
        self.common = {
            "PATH": os.environ["PATH"],
            "HOME": str(self.home),
            # Minimal Linux test images may only ship C.UTF-8. Redis exits
            # before binding when LANG names an unavailable locale.
            "LANG": "en_US.UTF-8" if sys.platform == "darwin" else "C.UTF-8",
            "PYTHONPATH": os.pathsep.join(paths),
            "PYTHON": sys.executable,
            "PYTHONNOUSERSITE": "1",
            "OPENBLAS_NUM_THREADS": "1",
            "OMP_NUM_THREADS": "1",
            "MKL_NUM_THREADS": "1",
            "TMPDIR": str(base),
            "DYLD_FALLBACK_LIBRARY_PATH": "/opt/homebrew/lib:/usr/local/lib:/usr/lib",
            "PLAYWRIGHT_BROWSERS_PATH": browser_cache(),
            "APP_URL": self.app,
            "API_URL": self.backend,
            "API_BASE": self.backend,
            "DASHBOARD_ORIGIN": self.app,
            "NEXT_PUBLIC_UI_V4": "1",
            "NEXT_PUBLIC_VERIFY_UI": "1",
            "NEXT_TELEMETRY_DISABLED": "1",
            "PROOFSHAPE_BUILD_ID": sha,
            "NEXT_PUBLIC_BUILD_SHA": sha,
        }
        # Separate synthetic organizations keep historical files out of the normal controls journey.
        ring = {
            self.org: {"region": "fixture-east", "current": "v1", "keys": {"v1": token()}},
            self.location_org: {
                "region": "fixture-east",
                "current": "v2",
                "keys": {"v1": token(), "v2": token()},
            },
        }
        self.private = {
            "DATABASE_URL": f"postgresql://proof:{self.db_pw}@127.0.0.1:{self.pg}/postgres",
            "REDIS_URL": f"redis://:{self.cache_pw}@127.0.0.1:{self.cache}",
            "DEPLOYMENT_DATA_REGION": "fixture-east",
            "TENANT_KEYRING_JSON": json.dumps(ring),
            "ENABLE_LOCAL_IMPORT_SANDBOX": "1",
            "ENABLE_LOCAL_PLANNING_EXERCISES": "1",
            "LOCAL_IMPORT_SIGNING_KEY": secrets.token_hex(32),
            "APP_ENV": "local",
            "ACCEPTING_NEW_ANALYSES": "true",
            "SIGNUP_RATE_LIMIT_DISABLED": "1",
            "RATE_LIMIT_DISABLED": "1",
            "RATE_LIBRARY_ENABLED": "1",
            "MATERIAL_LIBRARY_ENABLED": "1",
            "SHOP_LIBRARY_ENABLED": "1",
            "DASHBOARD_SESSION_SECRET": token(),
            "API_KEY_PEPPER": token(),
            "OBJECT_STORE_LOCAL_ROOT": str(base / "objects"),
            "SOURCE_ARTIFACT_BLOB_DIR": str(base / "source"),
            "PDF_CACHE_DIR": str(base / "pdf"),
            "LABELING_ENABLED": "1",
            "PARSE_POOL_WORKERS": "2",
            "COMPUTE_MEMORY_BUDGET_MB": "4096",
        }
        self.resources = ExitStack()

    def process(self, name, cmd, cwd=None, *, extra=None, service=False, timeout=360):
        log = self.base / (name + ".log")
        with log.open("w") as stream:
            proc = subprocess.Popen(
                cmd,
                cwd=cwd or self.base,
                env={**self.common, **(extra or {})},
                start_new_session=True,
                stdout=stream,
                stderr=subprocess.STDOUT,
            )
        if service:
            self.procs[name] = proc
            self.resources.callback(stop, proc)
            return
        try:
            if proc.wait(timeout):
                raise RuntimeError(name + " failed")
        finally:
            stop(proc)

    def doctor(self, ready, label, timeout=65):
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            for name, proc in self.procs.items():
                if proc.poll() is not None:
                    raise RuntimeError(name + " exited early")
            try:
                if ready():
                    return
            except (httpx.HTTPError, redis.RedisError, OSError, ValueError):
                pass
            time.sleep(0.25)
        raise TimeoutError("Readiness failed for " + label)

    def start(self):
        snapshot(self.root, self.sha)
        frontend, backend = self.root / "frontend", self.root / "backend"
        node = ["node", "node_modules/next/dist/bin/next"]
        # Only the backend receives credentials. No local application config is inherited.
        password = self.base / "pg.pass"
        password.write_text(self.db_pw + "\n")
        self.process(
            "init",
            [
                "initdb",
                "-U",
                "proof",
                "-D",
                "data",
                "-E",
                "UTF8",
                "--locale=C",
                "-A",
                "scram-sha-256",
                "--pwfile",
                str(password),
            ],
        )
        password.unlink()
        self.process(
            "postgres",
            ["postgres", "-D", "data", "-k", str(self.base), "-h", "127.0.0.1", "-p", str(self.pg)],
            service=True,
        )
        config = self.base / "cache.conf"
        config.write_text(
            f'bind 127.0.0.1\nport {self.cache}\nsave ""\nappendonly no\nrequirepass {self.cache_pw}\n'
        )
        self.process("redis", ["redis-server", str(config)], service=True)
        cache = redis.Redis.from_url(self.private["REDIS_URL"], socket_timeout=1)
        self.resources.callback(cache.close)
        self.doctor(cache.ping, "Redis")
        self.doctor(
            lambda: (self.base / "data/postmaster.pid").read_text().rstrip().endswith("ready"), "PostgreSQL"
        )
        self.process(
            "migrations", [sys.executable, "-m", "alembic", "upgrade", "head"], backend, extra=self.private
        )
        self.process(
            "api",
            [
                sys.executable,
                "-m",
                "uvicorn",
                "main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(self.api),
                "--no-access-log",
            ],
            backend,
            extra=self.private,
            service=True,
        )
        self.process(
            "worker",
            [sys.executable, "-m", "arq", "src.jobs.worker.WorkerSettings"],
            backend,
            extra=self.private,
            service=True,
        )
        self.process("build", [*node, "build"], frontend, timeout=720)
        self.process("next", [*node, "start", "-H", "127.0.0.1", "-p", str(self.web)], frontend, service=True)
        with httpx.Client(timeout=4, trust_env=False) as client:

            def health():
                doc = client.get(self.backend + "/health").json()
                return (
                    doc.get("build_id") == self.sha
                    and doc["postgres"]
                    and doc["redis"]
                    and cache.exists("arq:queue:health-check")
                )

            self.doctor(health, "API, worker, Redis and PostgreSQL", 95)
            self.doctor(lambda: client.get(self.app + "/login").status_code == 200, "Next")
        print(f"Doctor passed for {self.sha}", flush=True)

    def exercise(self, name):
        script = "planning-timing.mjs" if name == "planning-timing" else name + "-browser.mjs"
        destination = self.out / name
        env = {
            k: self.private[k]
            for k in ("DATABASE_URL", "REDIS_URL", "OBJECT_STORE_LOCAL_ROOT", "SOURCE_ARTIFACT_BLOB_DIR")
        }
        env["E2E_ARTIFACT_DIR"] = str(destination)
        if name == "queue":
            for key in ("GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"):
                if os.getenv(key):
                    env[key] = os.environ[key]
        if name == "controls":
            env.update(CONTROLS_VAULT_FIXTURE="1", CONTROLS_FIXTURE_ORG=self.org)
        with ExitStack() as cleanup:
            if name == "location":
                old = json.loads(self.private["TENANT_KEYRING_JSON"])[self.location_org]
                fixture = cleanup.enter_context(tempfile.NamedTemporaryFile(dir=self.base, mode="w"))
                json.dump(
                    {
                        "org": self.location_org,
                        "region": old["region"],
                        "version": "v1",
                        "key": old["keys"]["v1"],
                    },
                    fixture,
                )
                fixture.flush()
                env.update(
                    CONTROLS_VAULT_FIXTURE="1",
                    CONTROLS_FIXTURE_ORG=self.location_org,
                    LOCATION_FIXTURE_FILE=fixture.name,
                )
            self.process(name, ["node", "scripts/enterprise/" + script], self.root, extra=env)
        self.doctor(lambda: True, "service processes")
        return passed(result_path(self.out, name), name)

    def diagnostics(self):
        folder = self.out / "diagnostics"
        folder.mkdir(exist_ok=True)
        ring = json.loads(self.private["TENANT_KEYRING_JSON"])
        for log in self.base.glob("*.log"):
            content = log.read_text(errors="replace")[-12000:]
            for secret in (
                self.db_pw,
                self.cache_pw,
                self.private["API_KEY_PEPPER"],
                self.private["DASHBOARD_SESSION_SECRET"],
                self.private["LOCAL_IMPORT_SIGNING_KEY"],
                *(key for org in ring.values() for key in org["keys"].values()),
            ):
                content = content.replace(secret, "[removed]")
            content = re.sub(r"[\w.\-+]+@[\w.\-]+", "[test user]", content)
            content = re.sub(r"[A-Za-z_0-9\-]{32,}", "[identifier]", content)
            (folder / log.name).write_text(content.replace(str(self.base), "<lab>"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--only", nargs="+", choices=JOURNEYS, help="Choose a subset. Default runs all journeys."
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Verify a saved run instead of starting new services. Repeat --only for a subset.",
    )
    parser.add_argument("--expect", help="Require the saved commit and tree to match this local Git revision.")
    args = parser.parse_args()
    selected = list(dict.fromkeys(args.only or JOURNEYS))
    os.umask(0o077)
    out = args.output.resolve()
    if args.verify:
        manifest = json.loads((out / "status.json").read_text())
        if args.expect:
            revision = git("rev-parse", "--verify", "--end-of-options", args.expect + "^{commit}")
            check_revision(manifest, revision, git("rev-parse", revision + "^{tree}"))
        validate_bundle(out, manifest, selected)
        print(f"Verified {manifest['checks']} saved assertions at {manifest['source']}")
        return
    if args.expect is not None:
        parser.error("Use --expect only with --verify.")
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        parser.error("Use an empty output folder.")
    if os.getuid() == 0:
        parser.error("PostgreSQL requires a non-root user.")
    sha = git("rev-parse", "HEAD")
    results = {
        "source": sha,
        "tree": git("rev-parse", sha + "^{tree}"),
        "environment": "disposable loopback",
        "started": datetime.now(UTC).isoformat(),
        "requested": selected,
        "journeys": {},
        "passed": False,
    }
    emit(out / "status.json", results)

    def interrupt(*_):
        raise KeyboardInterrupt()

    signal.signal(signal.SIGTERM, interrupt)
    with tempfile.TemporaryDirectory(prefix="sc-browser-", dir="/tmp") as folder:
        lab = Lab(Path(folder), out, sha)
        try:
            with lab.resources:
                lab.start()
                for name in selected:
                    start = time.perf_counter()
                    entry = results["journeys"][name] = {"passed": False}
                    try:
                        entry.update(checks=lab.exercise(name), passed=True)
                    except (RuntimeError, subprocess.TimeoutExpired, ValueError, OSError, KeyError) as error:
                        entry["failure"] = type(error).__name__
                        entry.update(failure_context(lab.base, out, name))
                    entry["seconds"] = round(time.perf_counter() - start, 3)
                    emit(out / "status.json", results)
                    print(name, entry, flush=True)
                results["passed"] = all(r["passed"] for r in results["journeys"].values())
        finally:
            if not results["passed"]:
                lab.diagnostics()
            results["finished"] = datetime.now(UTC).isoformat()
            results["checks"] = sum(r.get("checks", 0) for r in results["journeys"].values())
            results["artifacts"] = signatures(out)
            if results["passed"]:
                try:
                    validate_bundle(out, results, selected)
                except (ValueError, OSError):
                    results["passed"] = False
                    emit(out / "status.json", results)
                    raise
            emit(out / "status.json", results)
    if not results["passed"]:
        raise SystemExit(f"See {out}/status.json and private diagnostics")
    print(f"Verified {results['checks']} browser assertions at {sha}", flush=True)


if __name__ == "__main__":
    main()
