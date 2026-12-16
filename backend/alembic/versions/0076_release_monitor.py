"""Bounded review of time-sensitive approvals and invitation rights."""
from alembic import op

revision = "0076_release_monitor"
down_revision = "0075_usage_transition"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
        CREATE TABLE usage_release_watch (
            org_id TEXT NOT NULL, usage_id TEXT NOT NULL,
            due_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            finding TEXT,
            PRIMARY KEY (org_id, usage_id),
            FOREIGN KEY (org_id, usage_id) REFERENCES part_usages(org_id, id) ON DELETE CASCADE
        )
    """)
    op.execute("CREATE INDEX ix_usage_release_due ON usage_release_watch (due_at, org_id, usage_id)")
    op.execute("""
        INSERT INTO usage_release_watch (org_id, usage_id)
        SELECT DISTINCT r.org_id, r.usage_id FROM usage_reviews r
        JOIN decision_usages d ON (d.org_id, d.id) = (r.org_id, r.decision_id)
        WHERE r.action = 'approve' AND d.superseded_at IS NULL
    """)


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("LOCK TABLE usage_release_watch IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().exec_driver_sql("SELECT EXISTS (SELECT 1 FROM usage_release_watch)").scalar_one():
        raise RuntimeError("Release watches exist. Freeze writes, retain the schema and roll forward.")
    op.drop_table("usage_release_watch")
