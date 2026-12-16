"""Stage validated source files and publish isolated, reversible snapshots."""

from alembic import op

revision = "0069_import_staging"
down_revision = "0068_supplier_evidence"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
    CREATE TABLE import_batches (
        id TEXT NOT NULL,
        source VARCHAR NOT NULL,
        schema_version INTEGER NOT NULL,
        mapping_version VARCHAR NOT NULL,
        actor_id BIGINT NOT NULL,
        file_hash VARCHAR NOT NULL,
        digest VARCHAR NOT NULL,
        as_of TIMESTAMP WITH TIME ZONE NOT NULL,
        cursor VARCHAR NOT NULL,
        complete BOOLEAN NOT NULL,
        row_count INTEGER NOT NULL,
        settings JSONB NOT NULL,
        report JSONB NOT NULL,
        status VARCHAR NOT NULL,
        parent_id VARCHAR,
        snapshot_hash VARCHAR,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
        published_at TIMESTAMP WITH TIME ZONE,
        org_id TEXT NOT NULL,
        PRIMARY KEY (org_id, id),
        UNIQUE (org_id, digest),
        CHECK (status IN ('ready','blocked','published','restored')),
        CHECK (row_count >= 0 AND row_count <= 10000),
        FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
    )
    """)
    op.execute("CREATE INDEX ix_import_recent ON import_batches (org_id, source, created_at)")
    op.execute("""
    CREATE TABLE import_rows (
        batch_id TEXT NOT NULL,
        row_no INTEGER NOT NULL,
        source_key VARCHAR NOT NULL,
        revision VARCHAR NOT NULL,
        event_time TIMESTAMP WITH TIME ZONE,
        received_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
        original_unit VARCHAR,
        normalized JSONB NOT NULL,
        digest VARCHAR NOT NULL,
        tombstone BOOLEAN NOT NULL,
        status VARCHAR NOT NULL,
        reason VARCHAR,
        org_id TEXT NOT NULL,
        PRIMARY KEY (org_id, batch_id, row_no),
        FOREIGN KEY(org_id, batch_id) REFERENCES import_batches (org_id, id) ON DELETE CASCADE,
        CHECK (row_no > 0),
        FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
    )
    """)
    op.execute("""
    CREATE TABLE source_events (
        source TEXT NOT NULL,
        source_key TEXT NOT NULL,
        revision TEXT NOT NULL,
        batch_id VARCHAR NOT NULL,
        row_no INTEGER NOT NULL,
        digest VARCHAR NOT NULL,
        event_time TIMESTAMP WITH TIME ZONE NOT NULL,
        org_id TEXT NOT NULL,
        PRIMARY KEY (org_id, source, source_key, revision),
        FOREIGN KEY(org_id, batch_id, row_no) REFERENCES import_rows (org_id, batch_id, row_no) ON DELETE CASCADE,
        FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
    )
    """)
    op.execute("""
    CREATE TABLE import_publications (
        batch_id TEXT NOT NULL,
        source_key TEXT NOT NULL,
        source VARCHAR NOT NULL,
        revision VARCHAR NOT NULL,
        org_id TEXT NOT NULL,
        PRIMARY KEY (org_id, batch_id, source_key),
        FOREIGN KEY(org_id, batch_id) REFERENCES import_batches (org_id, id) ON DELETE CASCADE,
        FOREIGN KEY(org_id, source, source_key, revision) REFERENCES source_events (org_id, source, source_key, revision) ON DELETE CASCADE,
        FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
    )
    """)
    op.execute("""
    CREATE TABLE source_heads (
        source TEXT NOT NULL,
        batch_id VARCHAR NOT NULL,
        cursor VARCHAR NOT NULL,
        snapshot_hash VARCHAR NOT NULL,
        as_of TIMESTAMP WITH TIME ZONE NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
        org_id TEXT NOT NULL,
        PRIMARY KEY (org_id, source),
        FOREIGN KEY(org_id, batch_id) REFERENCES import_batches (org_id, id) ON DELETE CASCADE,
        FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
    )
    """)
    op.execute("""
    CREATE TABLE sandbox_changes (
        id TEXT NOT NULL,
        batch_id VARCHAR NOT NULL,
        command_id VARCHAR NOT NULL,
        actor BIGINT NOT NULL,
        reviewer BIGINT,
        statement JSONB NOT NULL,
        signature VARCHAR NOT NULL,
        status VARCHAR NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
        org_id TEXT NOT NULL,
        PRIMARY KEY (org_id, id),
        FOREIGN KEY(org_id, batch_id) REFERENCES import_batches (org_id, id) ON DELETE CASCADE,
        UNIQUE (org_id, command_id),
        CHECK (reviewer IS NULL OR reviewer <> actor),
        CHECK (status IN ('proposed','reviewed','rejected','uncertain','applied')),
        FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
    )
    """)
    op.execute("""
    CREATE TABLE sandbox_values (
        source TEXT NOT NULL,
        source_key TEXT NOT NULL,
        change_id VARCHAR NOT NULL,
        value VARCHAR NOT NULL,
        org_id TEXT NOT NULL,
        PRIMARY KEY (org_id, source, source_key),
        FOREIGN KEY(org_id, change_id) REFERENCES sandbox_changes (org_id, id) ON DELETE CASCADE,
        FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
    )
    """)


def downgrade():
    tables = (
        "sandbox_values",
        "sandbox_changes",
        "source_heads",
        "import_publications",
        "source_events",
        "import_rows",
        "import_batches",
    )
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute(f"LOCK TABLE {', '.join(tables)} IN ACCESS EXCLUSIVE MODE")
    populated = " OR ".join(f"EXISTS (SELECT 1 FROM {table})" for table in tables)
    if op.get_bind().exec_driver_sql(f"SELECT {populated}").scalar_one():
        raise RuntimeError("Import records exist. Freeze writes, retain the schema and roll forward.")
    for table in tables:
        op.drop_table(table)
