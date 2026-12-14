"""Preserve populated enterprise tables. Only hosted runners exercise PostgreSQL."""

import ast
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock

BACKEND = Path(__file__).resolve().parents[2] / "backend"
VERSIONS = BACKEND / "alembic" / "versions"
BASE = "0065_draft_editor"
HEAD = "0076_release_monitor"
MIGRATIONS = sorted(path for path in VERSIONS.glob("*.py") if BASE < path.stem <= HEAD)


def created(path):
    return set(re.findall(r'(?:CREATE TABLE |\b_row\(")(\w+)', path.read_text()))


class Guards(unittest.TestCase):
    def test_assert_empty_under_exclusive_lock_before_first_drop(self):
        self.assertEqual([int(p.name[:4]) for p in MIGRATIONS], list(range(66, 77)))
        for path in MIGRATIONS:
            with self.subTest(revision=path.stem):
                # Record only downgrade operations. No driver, database or application imports.
                tree = ast.parse(path.read_text())
                tree.body = [f for f in tree.body if isinstance(f, ast.FunctionDef) and f.name == "downgrade"]
                op = Mock()
                op.get_bind.return_value = op
                populated = op.exec_driver_sql.return_value.scalar_one
                populated.return_value = False
                scope = {"op": op}
                exec(compile(tree, str(path), "exec"), scope)
                scope["downgrade"]()
                tables = created(path)
                self.assertTrue(tables.intersection(table for table, _, _ in CASES), "Missing populated fixture")
                self.assertEqual({c.args[0] for c in op.drop_table.call_args_list}, tables)
                locked, checked = set(), set()
                for name, args, _ in op.mock_calls:
                    if name == "drop_table" or (name == "execute" and args[0].startswith("DROP ")):
                        break
                    if name not in {"execute", "exec_driver_sql"}:
                        continue
                    match = re.fullmatch(r"LOCK TABLE (.*) IN ACCESS EXCLUSIVE MODE", args[0])
                    if match:
                        locked.update(match[1].split(", "))
                    checks = re.findall(r"EXISTS \(SELECT(?: 1)? FROM (\w+)\)", args[0])
                    checked.update(locked.intersection(checks))
                self.assertEqual(checked, tables)
                if populated.called:
                    op.reset_mock()
                    populated.return_value = True
                    with self.assertRaises(RuntimeError):
                        scope["downgrade"]()
                    op.drop_table.assert_not_called()


DESIGN = """
    INSERT INTO usage_designs(org_id,id,source,part_number,revision,iteration,configuration,
                              lifecycle,evidence,owner,valid_from)
    VALUES ('org','design','worksheet','P1','A','1','standard','trial','synthetic',1,now());
"""
USAGE = DESIGN + """
    INSERT INTO revision_artifacts(org_id,id,design_id,mesh_hash,representation,units)
    VALUES ('org','artifact','design',repeat('a',64),'body','mm');
    INSERT INTO part_usages(org_id,id,mesh_hash,design_id,representation,program,site,occurrence,
                            duty,variant,owner,version,active)
    VALUES ('org','usage',repeat('a',64),'design','body','trial','lab','1','trial','A',1,1,true);
    INSERT INTO usage_requirements(org_id,usage_id,version,digest,document,author)
    VALUES ('org','usage',1,repeat('b',64),'{}',1);
"""

# Each case starts with its own copy of the same empty enterprise schema.
CASES = (
    ("usage_designs", "Usage records exist.", DESIGN),
    ("part_usages", "Usage records exist.", """
        INSERT INTO part_usages(org_id,id,mesh_hash,legacy,version,active)
        VALUES ('org','legacy',repeat('c',64),'{}',0,true);
    """),
    ("planning_revisions", "Planning records exist.", """
        INSERT INTO planning_scenarios(org_id,id,sector,usage_id,owner_id,version,creation_key)
        VALUES ('org','scenario','spares',NULL,1,1,'save');
        INSERT INTO planning_revisions(org_id,scenario_id,version,actor_id,title,inputs,basis,report,
                                       input_sha256,result_sha256)
        VALUES ('org','scenario',1,1,'Stock','{"stock":5}','{}','{"shortage":2}',repeat('c',64),repeat('d',64));
    """),
    ("supplier_contacts", "Supplier records exist.", """
        INSERT INTO supplier_contacts(id,org_id,actor_id,recipient_id,identity_hash,facility_id,
                                      supplier_group,contact_label,verified_name,verification_ref,expires_at)
        VALUES ('contact','org',1,2,repeat('a',64),'lab','test','Fixture','Receiver','proof',now()+interval '1 day');
    """),
    ("supplier_evidence_imports", "Supplier records exist.", """
        INSERT INTO supplier_evidence_imports(id,org_id,actor_id,file_sha256,mapping_sha256,rows,receipt)
        VALUES ('evidence','org',1,repeat('e',64),repeat('f',64),'[{"quantity":5}]','{"accepted":1}');
    """),
    ("supplier_evidence_fits", "Supplier records exist.", """
        INSERT INTO supplier_evidence_fits(id,org_id,actor_id,body,fingerprint,status)
        VALUES ('fit','org',1,'{"count":4}',repeat('e',64),'proposed');
    """),
    ("import_rows", "Import records exist.", """
        INSERT INTO import_batches(org_id,id,source,schema_version,mapping_version,actor_id,file_hash,
                                   digest,as_of,cursor,complete,row_count,settings,report,status)
        VALUES ('org','batch','stock',1,'1',1,repeat('a',64),repeat('b',64),now(),'1',false,1,'{}','{}','ready');
        INSERT INTO import_rows(org_id,batch_id,row_no,source_key,revision,normalized,digest,tombstone,status)
        VALUES ('org','batch',1,'lot','A','{"stock":8}',repeat('c',64),false,'ready');
    """),
    ("tenant_data_holds", "Tenant controls exist.", """
        INSERT INTO tenant_data_holds(org_id,id,owner_id,reason)
        VALUES ('org','hold',1,'Pending inspection');
    """),
    ("tenant_audit_deliveries", "Tenant controls exist.", """
        INSERT INTO tenant_audit_deliveries(org_id,id,event_ids,digest,requested_by)
        VALUES ('org','delivery','["event"]',repeat('a',64),1);
    """),
    ("workload_leases", "Retain the workload register.", """
        INSERT INTO workload_leases(id,tenant,bytes,expires_at)
        VALUES ('expired','org',128,now()-interval '1 minute');
    """),
    ("fusion_exports", "Keep the Fusion revision history.", """
        INSERT INTO fusion_exports(id,org_id,actor_id,site_id,document_id,revision,version_id,manifest)
        VALUES ('export','org',1,'lab','model',1,'rev-a','{"units":"mm"}');
    """),
    ("quality_events", "Preserve the quality history.", USAGE + """
        INSERT INTO quality_events(org_id,case_id,version,usage_id,usage_version,lot,actor_id,
                                   command_key,fingerprint,snapshot)
        VALUES ('org','case',1,'usage',1,'lot',1,'check',repeat('d',64),'{"result":"hold"}');
    """),
    ("engineering_checks", "Preserve all historical calculations before downgrade.", USAGE + """
        INSERT INTO engineering_checks(org_id,id,usage_id,sequence,usage_version,actor,snapshot,sha256)
        VALUES ('org','measurement','usage',1,1,1,'{"length":17}',repeat('d',64));
    """),
    ("usage_transition_events", "Retain the transition journal.", """
        INSERT INTO usage_transition_events(org_id,sequence,actor,command_id,request_hash,action,mode,
                                            reason,proof,chain_hash)
        VALUES ('org',1,1,'snapshot',repeat('a',64),'capture','shadow','Trial','{}',repeat('b',64));
    """),
    ("usage_release_watch", "Release watches exist.", USAGE + """
        INSERT INTO usage_release_watch(org_id,usage_id,due_at,finding)
        VALUES ('org','usage',now()+interval '2 hours','late inspection');
    """),
)


@unittest.skipUnless(
    os.getenv("GITHUB_ACTIONS") == "true" and os.getenv("RELEASE_MIGRATIONS_INTEGRATION") == "1",
    "Requires the hosted rollback runner and opt-in disposable PostgreSQL",
)
class Hosted(unittest.TestCase):
    def test_empty_roundtrip_and_populated_refusals(self):
        from tenant_recovery import database_lab

        with tempfile.TemporaryDirectory() as output, database_lab(Path(output)) as (root, env, command):
            def sql(database, statement):
                return subprocess.check_output(
                    ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", str(root),
                     "-U", "drill", "-d", database, "-c", statement],
                    env=env, text=True, timeout=30,
                ).strip()

            def snapshot(database, tables, revision):
                self.assertEqual(sql(database, "SELECT version_num FROM alembic_version"), revision)
                fields = ", ".join(
                    f"'{table}', (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)) FROM {table} t)"
                    for table in sorted(tables)
                )
                records = json.loads(sql(database, f"SELECT jsonb_build_object({fields})"))
                return {
                    table: (len(rows or []), hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest())
                    for table, rows in records.items()
                }

            def catalog():
                return set(sql("pilot", "SELECT tablename FROM pg_tables WHERE schemaname='public'").splitlines())

            legacy = {"users", "organizations"}
            enterprise = set().union(*(created(path) for path in MIGRATIONS))
            command(sys.executable, "-m", "alembic", "upgrade", BASE)
            sql("pilot", """
                INSERT INTO organizations(id,name,slug) VALUES ('org','Synthetic','synthetic');
                INSERT INTO users(id,email,email_lower,role,auth_provider,current_org_id,plan,full_name)
                VALUES (1,'a@example.test','a@example.test','analyst','password','org','pilot','Owner'),
                       (2,'b@example.test','b@example.test','analyst','password','org','pilot','Receiver');
            """)
            original = snapshot("pilot", legacy, BASE)
            baseline = catalog()
            command(sys.executable, "-m", "alembic", "upgrade", "head")
            self.assertEqual(catalog(), baseline | enterprise)
            self.assertEqual(snapshot("pilot", legacy, HEAD), original)
            command(sys.executable, "-m", "alembic", "downgrade", BASE)
            self.assertEqual(catalog(), baseline)
            self.assertEqual(snapshot("pilot", legacy, BASE), original)
            command(sys.executable, "-m", "alembic", "upgrade", "head")
            self.assertEqual(catalog(), baseline | enterprise)
            self.assertEqual(snapshot("pilot", legacy, HEAD), original)
            self.assertTrue(all(count == 0 for count, _ in snapshot("pilot", enterprise, HEAD).values()))

            for index, (table, reason, seed) in enumerate(CASES):
                with self.subTest(table=table):
                    name = f"case_{index}"
                    command("createdb", "-h", str(root), "-U", "drill", "-T", "pilot", name)
                    sql(name, seed)
                    before = snapshot(name, legacy | enterprise, HEAD)
                    self.assertEqual(before[table][0], 1)
                    result = subprocess.run(
                        [sys.executable, "-m", "alembic", "downgrade", BASE],
                        cwd=BACKEND, env=dict(env, DATABASE_URL=f"postgresql://drill@localhost/{name}?host={root}"),
                        text=True, capture_output=True, timeout=60,
                    )
                    self.assertNotEqual(result.returncode, 0, "Populated downgrade succeeded")
                    self.assertRegex(result.stderr, r"(?:RuntimeError|RaiseError(?:'>)?): " + re.escape(reason))
                    self.assertEqual(snapshot(name, legacy | enterprise, HEAD), before)
