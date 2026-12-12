"""Bound concurrent CAD work across processes using short-lived tenant reservations."""
from alembic import op

revision = "0071_workload"
down_revision = "0070_tenant_controls"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
        CREATE TABLE workload_leases (
            id TEXT PRIMARY KEY,
            tenant TEXT NOT NULL,
            bytes BIGINT NOT NULL CHECK (bytes >= 0),
            expires_at TIMESTAMPTZ NOT NULL
        )
    """)
    op.execute("CREATE INDEX ix_workload_tenant ON workload_leases (tenant, expires_at)")


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("LOCK TABLE workload_leases IN ACCESS EXCLUSIVE MODE")
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM workload_leases WHERE expires_at > now()) THEN
                RAISE EXCEPTION 'Drain active tenant workloads before downgrading';
            END IF;
        END $$
    """)
    op.drop_table("workload_leases")
