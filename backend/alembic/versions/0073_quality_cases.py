"""Append-only quality cases scoped to a controlled usage and its specification version."""

from alembic import op

revision = "0073_quality_cases"
down_revision = "0072_fusion_exports"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
        CREATE TABLE quality_events (
            org_id TEXT NOT NULL,
            case_id TEXT NOT NULL,
            version INTEGER NOT NULL CHECK (version > 0),
            usage_id TEXT NOT NULL,
            usage_version INTEGER NOT NULL CHECK (usage_version > 0),
            lot TEXT NOT NULL,
            actor_id BIGINT NOT NULL,
            command_key TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            snapshot JSONB NOT NULL,
            recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (org_id, case_id, version),
            UNIQUE (org_id, command_key),
            FOREIGN KEY (org_id, usage_id) REFERENCES part_usages(org_id,id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE UNIQUE INDEX uq_quality_lot ON quality_events (org_id, usage_id, usage_version, lot)
        WHERE version = 1
    """)
    op.execute("CREATE INDEX ix_quality_usage ON quality_events (org_id, usage_id, case_id, version)")


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("LOCK TABLE quality_events IN ACCESS EXCLUSIVE MODE")
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM quality_events) THEN
                RAISE EXCEPTION 'Preserve the quality history. Downgrade requires an empty journal.';
            END IF;
        END $$
    """)
    op.drop_table("quality_events")
