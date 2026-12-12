"""Frozen per-use engineering measurements, separate from release authority."""
from alembic import op

revision = "0074_engineering_cases"
down_revision = "0073_quality_cases"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
        CREATE TABLE engineering_checks (
            org_id TEXT NOT NULL,
            id TEXT NOT NULL,
            usage_id TEXT NOT NULL,
            sequence INTEGER NOT NULL CHECK (sequence > 0),
            usage_version INTEGER NOT NULL CHECK (usage_version > 0),
            actor BIGINT NOT NULL,
            snapshot JSONB NOT NULL,
            sha256 TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (org_id, id),
            UNIQUE (org_id, usage_id, sequence),
            FOREIGN KEY (org_id, usage_id) REFERENCES part_usages(org_id,id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE FUNCTION keep_engineering_measurement() RETURNS trigger AS $$
        BEGIN
            RAISE EXCEPTION 'Recorded engineering measurements cannot be edited';
        END;
        $$ LANGUAGE plpgsql
    """)
    op.execute("""
        CREATE TRIGGER freeze_engineering_measurement BEFORE UPDATE ON engineering_checks
        FOR EACH ROW EXECUTE FUNCTION keep_engineering_measurement()
    """)


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("LOCK TABLE engineering_checks IN ACCESS EXCLUSIVE MODE")
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM engineering_checks) THEN
                RAISE EXCEPTION 'Preserve all historical calculations before downgrade.';
            END IF;
        END $$
    """)
    op.drop_table("engineering_checks")
    op.execute("DROP FUNCTION keep_engineering_measurement()")
