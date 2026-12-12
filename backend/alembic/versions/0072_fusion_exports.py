"""Bind a controlled local Fusion export to one revision and saved browser record."""
from alembic import op

revision = "0072_fusion_exports"
down_revision = "0071_workload"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
        CREATE TABLE fusion_exports (
            id TEXT PRIMARY KEY,
            org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
            actor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            site_id TEXT NOT NULL,
            document_id TEXT NOT NULL,
            revision BIGINT NOT NULL CHECK (revision > 0),
            version_id TEXT NOT NULL,
            manifest JSONB NOT NULL,
            analysis_id BIGINT REFERENCES analyses(id) ON DELETE SET NULL,
            decision_id BIGINT REFERENCES cost_decisions(id) ON DELETE SET NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE (org_id, site_id, document_id, revision),
            UNIQUE (org_id, site_id, document_id, version_id)
        )
    """)


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("LOCK TABLE fusion_exports IN ACCESS EXCLUSIVE MODE")
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM fusion_exports) THEN
                RAISE EXCEPTION 'Keep the Fusion revision history. Downgrade requires an empty register.';
            END IF;
        END $$
    """)
    op.drop_table("fusion_exports")
