"""Tenant inventory, policy versions, holds and controlled data receipts."""
from alembic import op

revision = "0070_tenant_controls"
down_revision = "0069_import_staging"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
CREATE TABLE tenant_audit_deliveries (
    event_ids JSONB NOT NULL,
    digest VARCHAR NOT NULL,
    requested_by BIGINT NOT NULL,
    acknowledged_at TIMESTAMP WITH TIME ZONE,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE TABLE tenant_control_events (
    payload JSONB NOT NULL,
    digest VARCHAR NOT NULL,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE INDEX ix_tenant_events ON tenant_control_events (org_id, created_at, id)
""")
    op.execute("""
CREATE TABLE tenant_controlled_objects (
    owner_id BIGINT NOT NULL,
    data_class VARCHAR NOT NULL,
    policy_version INTEGER NOT NULL,
    region VARCHAR NOT NULL,
    key_version VARCHAR NOT NULL,
    digest VARCHAR NOT NULL,
    nonce BYTEA NOT NULL,
    ciphertext BYTEA,
    disposed_at TIMESTAMP WITH TIME ZONE,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE INDEX ix_tenant_controlled_digest ON tenant_controlled_objects (org_id, digest)
""")
    op.execute("""
CREATE TABLE tenant_data_holds (
    owner_id BIGINT NOT NULL,
    resource VARCHAR,
    reason VARCHAR NOT NULL,
    released_at TIMESTAMP WITH TIME ZONE,
    released_by BIGINT,
    release_reason VARCHAR,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE INDEX ix_tenant_holds_resource ON tenant_data_holds (org_id, resource, released_at)
""")
    op.execute("""
CREATE TABLE tenant_policies (
    org_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    profile JSONB NOT NULL,
    retention JSONB NOT NULL,
    audit_salt BYTEA NOT NULL,
    PRIMARY KEY (org_id),
    CHECK (version > 0),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE TABLE tenant_policy_changes (
    version INTEGER NOT NULL,
    actor BIGINT NOT NULL,
    action VARCHAR NOT NULL,
    request_digest VARCHAR NOT NULL,
    state JSONB NOT NULL,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    UNIQUE (org_id, version),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    # Never expose controlled records to a legacy client by rolling back populated tables.
    op.execute("LOCK TABLE tenant_policies, tenant_controlled_objects IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().exec_driver_sql(
        "SELECT EXISTS (SELECT FROM tenant_policies) OR EXISTS (SELECT FROM tenant_controlled_objects)"
    ).scalar_one():
        raise RuntimeError("Tenant controls exist. Freeze writes, retain the schema and roll forward.")
    op.drop_table("tenant_policy_changes")
    op.drop_table("tenant_policies")
    op.drop_table("tenant_data_holds")
    op.drop_table("tenant_controlled_objects")
    op.drop_table("tenant_control_events")
    op.drop_table("tenant_audit_deliveries")
