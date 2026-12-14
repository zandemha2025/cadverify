"""Add tenant-scoped planning scenarios, snapshots and review history."""

from alembic import op

revision = "0067_planning"
down_revision = "0066_part_usages"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
    CREATE TABLE planning_scenarios (
        org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        sector VARCHAR NOT NULL,
        usage_id VARCHAR,
        owner_id BIGINT NOT NULL,
        version INTEGER NOT NULL,
        creation_key VARCHAR NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
        PRIMARY KEY (org_id, id),
        FOREIGN KEY (org_id, usage_id) REFERENCES part_usages(org_id, id) ON DELETE CASCADE,
        UNIQUE (org_id, creation_key),
        CHECK (sector IN ('spares', 'tooling') AND version > 0)
    )
    """)
    op.create_index("ix_planning_latest", "planning_scenarios", ["org_id", "updated_at", "id"])
    op.execute("""
    CREATE TABLE planning_revisions (
        org_id TEXT NOT NULL,
        scenario_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        actor_id BIGINT NOT NULL,
        title VARCHAR NOT NULL,
        inputs JSONB NOT NULL,
        basis JSONB NOT NULL,
        report JSONB NOT NULL,
        input_sha256 VARCHAR NOT NULL,
        result_sha256 VARCHAR NOT NULL,
        recorded_at TIMESTAMPTZ DEFAULT now() NOT NULL,
        PRIMARY KEY (org_id, scenario_id, version),
        FOREIGN KEY (org_id, scenario_id) REFERENCES planning_scenarios(org_id, id) ON DELETE CASCADE
    )
    """)
    op.execute("""
    CREATE TABLE planning_reviews (
        org_id TEXT NOT NULL,
        scenario_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        role VARCHAR NOT NULL,
        actor_id BIGINT NOT NULL,
        decision VARCHAR NOT NULL,
        reason VARCHAR NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        recorded_at TIMESTAMPTZ DEFAULT now() NOT NULL,
        PRIMARY KEY (org_id, scenario_id, version, role),
        FOREIGN KEY (org_id, scenario_id, version) REFERENCES planning_revisions(org_id, scenario_id, version)
            ON DELETE CASCADE,
        UNIQUE (org_id, scenario_id, version, actor_id),
        CHECK (role IN ('engineering', 'quality', 'sourcing') AND decision IN ('reviewed', 'rejected'))
    )
    """)


def downgrade():
    tables = (
        "planning_reviews",
        "planning_revisions",
        "planning_scenarios",
    )
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute(f"LOCK TABLE {', '.join(tables)} IN ACCESS EXCLUSIVE MODE")
    populated = " OR ".join(f"EXISTS (SELECT 1 FROM {table})" for table in tables)
    if op.get_bind().exec_driver_sql(f"SELECT {populated}").scalar_one():
        raise RuntimeError("Planning records exist. Freeze writes, retain the schema and roll forward.")
    for table in tables:
        op.drop_table(table)
