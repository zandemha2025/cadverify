"""Check real cost uploads against a disposable API, signed session and empty database."""

import argparse
import json
import subprocess
from pathlib import Path

import redis

import reference_corpus as corpus
from release_drill import ORG, Release, check, git, port, process, wait
from tenant_recovery import database_lab


def exercise(client, sql):
    cases = {item["id"]: item for item in corpus.read_manifest()["cases"]}
    rows = []
    for name, extension in (("bad-stl", "stl"), ("unsupported", "xyz"), ("warm-box", "step"), ("inch", "stl")):
        case = cases[name]
        data = corpus.materialize(case, None)
        check(corpus.sha(data) == case["sha256"], "Changed reference bytes")
        form = {"qty": "10", "material_class": "polymer", "region": "US"}
        if extension == "stl":
            form["units"] = case["units"]
        response = client.post("/api/v1/validate/cost", data=form, files={
            "file": ("reference." + extension, data, "application/octet-stream"),
        })
        answer = response.json()
        checks, analyses, prices = map(int, sql(
            "SELECT (SELECT count(*) FROM trial_checks), (SELECT count(*) FROM analyses), "
            "(SELECT count(*) FROM cost_decisions)"
        ).split("|"))
        if case["expected"] != "geometry":
            check(response.status_code == 400 and answer.get("message"), "Missing rejection or reason")
            check(not answer.get("decision") and not answer.get("estimates"), "Rejected input returned a price")
            check(checks == analyses == prices == 0, "Rejected input consumed a check or generated a result")
        else:
            check(response.status_code == 200 and answer.get("decision") and answer.get("estimates"),
                  "A valid control could not be costed after a rejected input")
            geometry = answer["geometry"]
            check(geometry["watertight"] and corpus.matches(geometry["bbox_mm"], case["xyz_mm"], 0.001),
                  "Incorrect units or geometry in cost response")
            check(prices == (1 if name == "warm-box" else 2), "Unexpected persisted decision count")
        rows.append({"case": name, "sha256": case["sha256"], "status": response.status_code,
                     "reason": answer.get("message"), "geometry": answer.get("geometry"),
                     "estimates": len(answer.get("estimates") or []), "checks": checks,
                     "analyses": analyses, "decisions": prices, "response_sha256": corpus.sha(response.content)})
    return rows


def run(output, revision):
    with database_lab(output) as (root, env, _):
        number = port()
        env.update(AUTH_MODE="password", SESSION_SECRET=env["DASHBOARD_SESSION_SECRET"],
                   REDIS_URL=f"redis://127.0.0.1:{number}", PARSE_POOL_WORKERS="1")
        env.pop("DB_POOL", None)
        release = Release(root, env, git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}"))
        schema = release.upgrade()

        def sql(statement):
            return subprocess.check_output(["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", str(root),
                                            "-U", "drill", "pilot", "-c", statement], text=True, env=env).strip()

        sql(f"""
            INSERT INTO organizations(id,name,slug) VALUES ('{ORG}','Pilot','pilot');
            INSERT INTO users(email,email_lower,role,auth_provider,current_org_id,plan,full_name)
                VALUES('pilot@example.test','pilot@example.test','analyst','password','{ORG}','pilot','Pilot');
            INSERT INTO memberships(id,org_id,user_id,org_role)
                VALUES('01J00000000000000000000002','{ORG}',1,'admin');
        """)
        command = ["redis-server", "--bind", "127.0.0.1", "--port", str(number), "--save", "",
                   "--appendonly", "no", "--dir", str(root)]
        with process(command, root, env) as server, redis.from_url(env["REDIS_URL"]) as queue:
            def ready():
                info = queue.info("server")
                return isinstance(info, dict) and info.get("process_id") == server.pid

            wait(ready, "Private Redis unavailable", 5)
            with release.api() as client:
                rows = exercise(client, sql)
        result = {"authority": False, "revision": release.sha, "schema": schema, "manifest_sha256": corpus.PINNED,
                  "cases": rows, "qualified_estimates": 0}
        path = output / f"upload-{env['E2E_RUN_ID']}.json"
        path.write_text(json.dumps(result, indent=2) + "\n")
        print(path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--revision", default="HEAD", help="Trusted local backend revision")
    args = parser.parse_args()
    run(args.output, args.revision)
