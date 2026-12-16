"""Controlled supplier releases and scoped evidence, with no legacy backfill."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0068_supplier_evidence"
down_revision = "0067_planning"
branch_labels = None
depends_on = None


def _fk(name, table):
    return sa.Column(name, sa.Text(), sa.ForeignKey(f"{table}.id", ondelete="CASCADE"), nullable=False)


def _scope(column, table):
    return sa.ForeignKeyConstraint(["org_id", column], [f"{table}.org_id", f"{table}.id"], ondelete="CASCADE")


def _time(name, nullable=False):
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _row(table, *fields, indexed=()):
    op.create_table(
        table,
        sa.Column("id", sa.Text(), primary_key=True),
        _fk("org_id", "organizations"),
        sa.Column("actor_id", sa.BigInteger(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        *fields,
    )
    for key in ("org_id", *indexed):
        op.create_index(f"ix_{table}_{key}", table, [key])


def _text(name):
    return sa.Column(name, sa.Text(), nullable=False)


def upgrade():
    _row("supplier_contacts",
         sa.UniqueConstraint("org_id", "id"),
         sa.Column("recipient_id", sa.BigInteger(), sa.ForeignKey("users.id"), nullable=False),
         _text("identity_hash"), _text("facility_id"), _text("supplier_group"), _text("contact_label"),
         _text("verified_name"), _text("verification_ref"), _time("expires_at"), _time("revoked_at", True),
         indexed=("recipient_id",))
    _row("supplier_invitations",
         _scope("usage_id", "part_usages"),
         sa.UniqueConstraint("org_id", "id"),
         _text("contact_id"), _scope("contact_id", "supplier_contacts"), _text("usage_id"),
         sa.Column("manifest", JSONB(), nullable=False), _text("manifest_sha256"),
         _time("expires_at"), _time("revoked_at", True), _text("state"),
         sa.UniqueConstraint("org_id", "manifest_sha256"), indexed=("contact_id", "usage_id"))
    _row("supplier_replies",
         _text("invitation_id"), _scope("invitation_id", "supplier_invitations"), _text("retry_key"),
         sa.Column("version", sa.Integer()), sa.Column("body", JSONB(), nullable=False),
         sa.UniqueConstraint("invitation_id", "actor_id", "retry_key"),
         sa.UniqueConstraint("invitation_id", "version"))
    _row("supplier_transfers",
         _text("invitation_id"), _scope("invitation_id", "supplier_invitations"), _text("action"), _text("outcome"),
         sa.Column("artifact_sha256", sa.Text()), indexed=("invitation_id",))
    _row("supplier_evidence_imports",
         sa.UniqueConstraint("org_id", "id"),
         _text("file_sha256"), _text("mapping_sha256"),
         sa.Column("rows", JSONB(), nullable=False), sa.Column("receipt", JSONB()),
         sa.UniqueConstraint("org_id", "actor_id", "file_sha256", "mapping_sha256"))
    _row("supplier_cost_evidence",
         _scope("usage_id", "part_usages"),
         sa.UniqueConstraint("org_id", "id"),
         _text("import_id"), _scope("import_id", "supplier_evidence_imports"), _text("usage_id"),
         sa.Column("usage_version", sa.Integer(), nullable=False), _text("reference"),
         sa.Column("payload", JSONB(), nullable=False), _text("fingerprint"), _text("status"),
         sa.UniqueConstraint("org_id", "reference"), indexed=("usage_id",))
    _row("supplier_evidence_reviews",
         _text("evidence_id"), _scope("evidence_id", "supplier_cost_evidence"), _text("decision"), _text("reason"),
         _text("fingerprint"), indexed=("evidence_id",))
    _row("supplier_evidence_fits",
         sa.Column("body", JSONB(), nullable=False), _text("fingerprint"), _text("status"),
         sa.Column("reviewed_by", sa.BigInteger(), sa.ForeignKey("users.id")), _time("reviewed_at", True),
         sa.UniqueConstraint("org_id", "fingerprint"))

    op.execute("""
        CREATE FUNCTION supplier_preserve_evidence() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF (to_jsonb(OLD) - TG_ARGV) IS DISTINCT FROM (to_jsonb(NEW) - TG_ARGV)
               OR ((to_jsonb(OLD)->>'revoked_at') IS NOT NULL
                    AND (to_jsonb(OLD)->>'revoked_at') IS DISTINCT FROM (to_jsonb(NEW)->>'revoked_at'))
               OR (TG_TABLE_NAME = 'supplier_evidence_imports' AND (to_jsonb(OLD)->>'receipt') IS NOT NULL)
            THEN
                RAISE EXCEPTION 'Issue a new immutable supplier record';
            END IF;
            RETURN NEW;
        END;
        $$
    """)
    for table, changes in {
        "supplier_contacts": "'revoked_at'",
        "supplier_invitations": "'state', 'revoked_at'",
        "supplier_replies": "",
        "supplier_transfers": "",
        "supplier_evidence_imports": "'receipt'",
        "supplier_cost_evidence": "'status'",
        "supplier_evidence_reviews": "",
        "supplier_evidence_fits": "'status', 'reviewed_at', 'reviewed_by'",
    }.items():
        op.execute(f"CREATE TRIGGER preserve_evidence BEFORE UPDATE ON {table} FOR EACH ROW "
                   f"EXECUTE FUNCTION supplier_preserve_evidence({changes})")


def downgrade():
    tables = (
        "supplier_evidence_fits",
        "supplier_evidence_reviews",
        "supplier_cost_evidence",
        "supplier_evidence_imports",
        "supplier_transfers",
        "supplier_replies",
        "supplier_invitations",
        "supplier_contacts",
    )
    op.execute("SET LOCAL lock_timeout = '5000'")
    op.execute(f"LOCK TABLE {', '.join(tables)} IN ACCESS EXCLUSIVE MODE")
    populated = " OR ".join(f"EXISTS (SELECT 1 FROM {table})" for table in tables)
    if op.get_bind().exec_driver_sql(f"SELECT {populated}").scalar_one():
        raise RuntimeError("Supplier records exist. Freeze writes, retain the schema and roll forward.")
    for table in tables:
        op.drop_table(table)
    op.execute("DROP FUNCTION supplier_preserve_evidence()")
