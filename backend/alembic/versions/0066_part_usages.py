"""Controlled part identities, grants, immutable requirements and review receipts."""
from alembic import op

revision = "0066_part_usages"
down_revision = "0065_draft_editor"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
CREATE TABLE usage_designs (
    source VARCHAR NOT NULL,
    part_number VARCHAR NOT NULL,
    revision VARCHAR NOT NULL,
    iteration VARCHAR NOT NULL,
    configuration VARCHAR NOT NULL,
    lifecycle VARCHAR NOT NULL,
    evidence VARCHAR NOT NULL,
    owner BIGINT NOT NULL,
    valid_from TIMESTAMP WITH TIME ZONE NOT NULL,
    valid_to TIMESTAMP WITH TIME ZONE,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    UNIQUE (org_id, source, part_number, revision, iteration, configuration),
    CHECK (valid_to IS NULL OR valid_to > valid_from),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE TABLE revision_artifacts (
    design_id VARCHAR NOT NULL,
    mesh_hash VARCHAR NOT NULL,
    representation VARCHAR NOT NULL,
    units VARCHAR NOT NULL,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id, design_id) REFERENCES usage_designs (org_id, id) ON DELETE CASCADE,
    UNIQUE (org_id, design_id, representation),
    UNIQUE (org_id, design_id, representation, mesh_hash),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE TABLE part_usages (
    mesh_hash VARCHAR NOT NULL,
    design_id VARCHAR,
    representation VARCHAR,
    program VARCHAR,
    site VARCHAR,
    occurrence VARCHAR,
    duty VARCHAR,
    variant VARCHAR,
    owner BIGINT,
    legacy JSONB,
    version INTEGER NOT NULL,
    active BOOLEAN NOT NULL,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id, design_id, representation, mesh_hash) REFERENCES revision_artifacts (org_id, design_id, representation, mesh_hash),
    UNIQUE (org_id, design_id, program, site, occurrence, duty, variant),
    CHECK ((design_id IS NULL AND representation IS NULL AND legacy IS NOT NULL AND version = 0) OR (design_id IS NOT NULL AND representation IS NOT NULL AND legacy IS NULL AND version > 0 AND program IS NOT NULL AND site IS NOT NULL AND occurrence IS NOT NULL AND duty IS NOT NULL AND variant IS NOT NULL AND owner IS NOT NULL)),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE INDEX ix_usage_mesh ON part_usages (org_id, mesh_hash)
""")
    op.execute("""
CREATE UNIQUE INDEX uq_usage_unresolved ON part_usages (org_id, mesh_hash) WHERE design_id IS NULL
""")
    op.execute("""
CREATE TABLE usage_commands (
    usage_id VARCHAR NOT NULL,
    actor BIGINT NOT NULL,
    api_key_id BIGINT NOT NULL,
    operation VARCHAR NOT NULL,
    digest VARCHAR NOT NULL,
    result_id VARCHAR NOT NULL,
    version INTEGER NOT NULL,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id, usage_id) REFERENCES part_usages (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE TABLE usage_grants (
    usage_id VARCHAR NOT NULL,
    user_id BIGINT NOT NULL,
    membership_id VARCHAR NOT NULL,
    api_key_id BIGINT NOT NULL,
    action VARCHAR NOT NULL,
    grantor BIGINT NOT NULL,
    policy_version INTEGER NOT NULL,
    reason VARCHAR NOT NULL,
    valid_from TIMESTAMP WITH TIME ZONE NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE,
    revoked_at TIMESTAMP WITH TIME ZONE,
    revoked_by BIGINT,
    revoke_reason VARCHAR,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id, usage_id) REFERENCES part_usages (org_id, id) ON DELETE CASCADE,
    CHECK (expires_at IS NULL OR expires_at > valid_from),
    CHECK (action IN ('read','write','release','admin','engineering','quality','purchasing')),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE INDEX ix_usage_grants_live ON usage_grants (org_id, user_id, api_key_id, usage_id, action) WHERE revoked_at IS NULL
""")
    op.execute("""
CREATE TABLE usage_requirements (
    org_id TEXT NOT NULL,
    usage_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    digest VARCHAR NOT NULL,
    document JSONB NOT NULL,
    author BIGINT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, usage_id, version),
    FOREIGN KEY(org_id, usage_id) REFERENCES part_usages (org_id, id) ON DELETE CASCADE,
    CHECK (version > 0)
)
""")
    op.execute("""
CREATE TABLE decision_usages (
    usage_id VARCHAR NOT NULL,
    version INTEGER NOT NULL,
    author BIGINT NOT NULL,
    snapshot JSONB NOT NULL,
    snapshot_hash VARCHAR NOT NULL,
    superseded_at TIMESTAMP WITH TIME ZONE,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id, usage_id, version) REFERENCES usage_requirements (org_id, usage_id, version) ON DELETE CASCADE,
    UNIQUE (org_id, usage_id, id, snapshot_hash),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")
    op.execute("""
CREATE INDEX ix_usage_decisions ON decision_usages (org_id, usage_id, created_at)
""")
    op.execute("""
CREATE TABLE usage_reviews (
    usage_id VARCHAR NOT NULL,
    decision_id VARCHAR NOT NULL,
    snapshot_hash VARCHAR NOT NULL,
    seat VARCHAR NOT NULL,
    sequence INTEGER NOT NULL,
    action VARCHAR NOT NULL,
    actor BIGINT NOT NULL,
    grant_id VARCHAR NOT NULL,
    reason VARCHAR NOT NULL,
    exception_scope VARCHAR,
    valid_until TIMESTAMP WITH TIME ZONE,
    org_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (org_id, id),
    FOREIGN KEY(org_id, usage_id, decision_id, snapshot_hash) REFERENCES decision_usages (org_id, usage_id, id, snapshot_hash) ON DELETE CASCADE,
    FOREIGN KEY(org_id, grant_id) REFERENCES usage_grants (org_id, id) ON DELETE CASCADE,
    UNIQUE (org_id, decision_id, sequence),
    CHECK (seat IN ('engineering','quality','purchasing')),
    CHECK (action IN ('approve','reject','withdraw')),
    FOREIGN KEY(org_id) REFERENCES organizations (id) ON DELETE CASCADE
)
""")


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    # Never expose controlled records to a legacy client by rolling back populated tables.
    op.execute("LOCK TABLE part_usages, usage_designs IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().exec_driver_sql(
        "SELECT EXISTS (SELECT FROM part_usages) OR EXISTS (SELECT FROM usage_designs)"
    ).scalar_one():
        raise RuntimeError("Usage records exist. Freeze writes, retain the schema and roll forward.")
    op.drop_table("usage_reviews")
    op.drop_table("decision_usages")
    op.drop_table("usage_requirements")
    op.drop_table("usage_grants")
    op.drop_table("usage_commands")
    op.drop_table("part_usages")
    op.drop_table("revision_artifacts")
    op.drop_table("usage_designs")
