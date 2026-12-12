"""Journal customer-managed changes to the active part-identity policy."""
from alembic import op

revision = "0075_usage_transition"
down_revision = "0074_engineering_cases"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("""
        CREATE TABLE usage_transition_events (
            org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
            sequence INTEGER NOT NULL CHECK (sequence > 0),
            actor BIGINT NOT NULL,
            command_id TEXT NOT NULL,
            request_hash TEXT NOT NULL,
            action TEXT NOT NULL CHECK (action IN ('capture','review','enable','freeze','replay','rollback')),
            mode TEXT NOT NULL CHECK (mode IN ('individual','shadow','enabled','frozen')),
            reason TEXT NOT NULL,
            mesh_hash TEXT,
            usage_id TEXT,
            usage_version INTEGER,
            proof JSONB NOT NULL,
            chain_hash TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (org_id, sequence),
            UNIQUE (org_id, command_id),
            CHECK ((usage_id IS NULL) = (usage_version IS NULL)),
            FOREIGN KEY (org_id, usage_id, usage_version)
                REFERENCES usage_requirements(org_id, usage_id, version) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE FUNCTION keep_transition_event() RETURNS trigger AS $$
        BEGIN
            RAISE EXCEPTION 'Preserve the transition journal';
        END;
        $$ LANGUAGE plpgsql
    """)
    op.execute("""
        CREATE TRIGGER protect_transition BEFORE UPDATE ON usage_transition_events
        FOR EACH ROW EXECUTE FUNCTION keep_transition_event()
    """)
    op.execute("""
        CREATE FUNCTION guard_context_transition() RETURNS trigger AS $$
        DECLARE active_mode TEXT;
        BEGIN
            PERFORM pg_advisory_xact_lock_shared(hashtextextended('usage-transition' || chr(31) || NEW.org_id, 0));
            SELECT mode INTO active_mode FROM usage_transition_events
                WHERE org_id = NEW.org_id ORDER BY sequence DESC LIMIT 1;
            IF active_mode IN ('enabled', 'frozen') THEN
                RAISE EXCEPTION 'Use the controlled requirements for this organization' USING ERRCODE = '23514';
            END IF;
            RETURN NEW;
        END;
        $$ LANGUAGE plpgsql
    """)
    op.execute("""
        CREATE TRIGGER guard_legacy_context BEFORE INSERT OR UPDATE ON part_contexts
        FOR EACH ROW EXECUTE FUNCTION guard_context_transition()
    """)


def downgrade():
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute("LOCK TABLE usage_transition_events IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().exec_driver_sql("SELECT EXISTS (SELECT FROM usage_transition_events)").scalar_one():
        raise RuntimeError("Retain the transition journal. Use a reviewed tenant rollback instead.")
    op.execute("DROP TRIGGER guard_legacy_context ON part_contexts")
    op.execute("DROP FUNCTION guard_context_transition()")
    op.drop_table("usage_transition_events")
    op.execute("DROP FUNCTION keep_transition_event()")
