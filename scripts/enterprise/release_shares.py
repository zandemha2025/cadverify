"""Anonymous reads of two synthetic legacy links across the isolated release drill."""

import json
import re
import secrets

from release_policy import digest

ISSUERS = ("01J00000000000000000000003", "01J00000000000000000000004")


def seed_shares(sql):
    paths = []
    for user, org in enumerate(ISSUERS, 2):
        token = secrets.token_hex(8)
        paths.append("/s/cost/" + token)
        sql(f"""
            INSERT INTO organizations(id,name,slug) VALUES ('{org}','Issuer {user}','issuer-{user}');
            INSERT INTO users(email,email_lower,role,auth_provider,current_org_id,plan,full_name)
                VALUES ('issuer{user}@example.test','issuer{user}@example.test','analyst','password',
                        '{org}','pilot','Owner {user}');
            INSERT INTO memberships(id,org_id,user_id,org_role) VALUES ('{org}','{org}',{user},'admin');
            INSERT INTO cost_decisions(ulid,user_id,org_id,mesh_hash,params_hash,engine_version,
                filename,file_type,result_json,is_public,share_short_id,share_created_at,
                share_created_by,share_expires_at,share_options)
            VALUES ('{org}',{user},'{org}',repeat('{user}',64),repeat('c',64),'0.3.0',
                'part-{user}.step','step','{{"material_class":"polymer"}}',true,'{token}',now(),
                {user},now()+interval '1 day',
                '{{"include_cost":false,"include_cad":false,"quantity":{user},
                   "request_v1":{{"material":"ABS","process":null,"quantity":{user},
                                  "yearly_volume":null,"specs":[],"must_hold":[]}}}}');
        """)
    return paths


def hold_issuer(sql):
    sql(f"""
        INSERT INTO tenant_policies(org_id,version,profile,retention,audit_salt)
        VALUES ('{ISSUERS[0]}',1,'{{"mode":"standard","incident_hold":true,"legal_owner_id":2}}',
                '{{}}',decode('{secrets.token_hex(32)}','hex'));
    """)


def probe(client, paths, sql, *, prior=False):
    rows = sql(f"""
        SELECT jsonb_agg(to_jsonb(d) ORDER BY d.org_id) FROM cost_decisions d
        WHERE d.org_id IN ('{ISSUERS[0]}','{ISSUERS[1]}')
        HAVING count(DISTINCT org_id)=2 AND count(*)=2 AND bool_and(is_public
          AND share_revoked_at IS NULL AND share_short_id IS NOT NULL AND share_expires_at > now())
    """)
    if not rows:
        raise RuntimeError("The two live share records are missing or inactive")
    held = "" if prior else sql(f"""
        SELECT org_id FROM tenant_policies WHERE org_id IN ('{ISSUERS[0]}','{ISSUERS[1]}')
        AND profile->'incident_hold'='true'::jsonb
    """)
    if held not in ("", ISSUERS[0]):
        raise RuntimeError("Unexpected incident hold scope")
    codes, bodies = [], []
    for user, path in enumerate(paths, 2):
        client.cookies.clear()
        result = client.get(path)
        if "cookie" in result.request.headers or "authorization" in result.request.headers:
            raise RuntimeError("The public probe must be anonymous")
        body = result.json()
        if result.status_code == 404:
            if body != {"code": "NOT_FOUND", "message": "Shared record not found",
                        "doc_url": "http://localhost:3000/docs#NOT_FOUND"}:
                raise RuntimeError("Unexpected public denial or leaked details")
            bodies.append(None)
        elif (result.status_code == 200 and body.get("kind") == "part"
              and body.get("filename") == f"part-{user}.step" and body.get("quantity") == user
              and body.get("cad") is None and "cost" not in body):
            bodies.append(digest(json.dumps(body, sort_keys=True).encode()))
        else:
            raise RuntimeError("Unexpected public part response")
        codes.append(result.status_code)
    return {"rows_sha256": digest(rows.encode()), "hold": bool(held), "http": codes, "body_sha256": bodies}


def verified(records):
    if not isinstance(records, dict) or not isinstance(records.get("prior"), dict):
        return False
    rows = records["prior"].get("rows_sha256")
    bodies = records["prior"].get("body_sha256")
    if (not isinstance(bodies, list) or len(bodies) != 2 or bodies[0] == bodies[1]
            or not all(isinstance(h, str) and re.fullmatch("[a-f0-9]{64}", h) for h in [rows, *bodies])):
        return False
    expected = {}
    for phase in ("prior", "aligned", "held", "rollback", "recovered", "fallback", "restored"):
        denied = phase in ("held", "recovered", "fallback", "restored")
        expected[phase] = {"rows_sha256": rows, "hold": denied or phase == "rollback",
                           "http": [404 if denied else 200, 200],
                           "body_sha256": [None if denied else bodies[0], bodies[1]]}
    return json.dumps(records, sort_keys=True) == json.dumps(expected, sort_keys=True)
