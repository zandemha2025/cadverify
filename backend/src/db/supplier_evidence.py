"""Buyer-owned supplier releases, replies, and reviewed cost evidence."""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, ForeignKeyConstraint, Integer, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from ulid import ULID

from src.db.models import Base


def scoped(column: str, table: str) -> ForeignKeyConstraint:
    return ForeignKeyConstraint(["org_id", column], [f"{table}.org_id", f"{table}.id"], ondelete="CASCADE")


class BuyerRow:
    id: Mapped[str] = mapped_column(Text, primary_key=True, default=lambda: str(ULID()))
    org_id: Mapped[str] = mapped_column(Text, ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    actor_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SupplierContact(BuyerRow, Base):
    __tablename__ = "supplier_contacts"
    __table_args__ = (UniqueConstraint("org_id", "id"),)
    recipient_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("users.id"), index=True)
    identity_hash: Mapped[str] = mapped_column(Text)
    facility_id: Mapped[str] = mapped_column(Text)
    supplier_group: Mapped[str] = mapped_column(Text)
    contact_label: Mapped[str] = mapped_column(Text)
    verified_name: Mapped[str] = mapped_column(Text)
    verification_ref: Mapped[str] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SupplierInvitation(BuyerRow, Base):
    __tablename__ = "supplier_invitations"
    __table_args__ = (
        UniqueConstraint("org_id", "id"),
        scoped("contact_id", "supplier_contacts"),
        scoped("usage_id", "part_usages"),
        UniqueConstraint("org_id", "manifest_sha256"),
    )
    contact_id: Mapped[str] = mapped_column(Text, index=True)
    usage_id: Mapped[str] = mapped_column(Text, index=True)
    manifest: Mapped[dict] = mapped_column(JSONB)
    manifest_sha256: Mapped[str] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    state: Mapped[str] = mapped_column(Text, default="open")


class SupplierReply(BuyerRow, Base):
    __tablename__ = "supplier_replies"
    __table_args__ = (
        scoped("invitation_id", "supplier_invitations"),
        UniqueConstraint("invitation_id", "actor_id", "retry_key"),
        UniqueConstraint("invitation_id", "version"),
    )
    invitation_id: Mapped[str] = mapped_column(Text)
    retry_key: Mapped[str] = mapped_column(Text)
    version: Mapped[int | None] = mapped_column(Integer)
    body: Mapped[dict] = mapped_column(JSONB)


class SupplierTransfer(BuyerRow, Base):
    __tablename__ = "supplier_transfers"
    __table_args__ = (scoped("invitation_id", "supplier_invitations"),)
    invitation_id: Mapped[str] = mapped_column(Text, index=True)
    action: Mapped[str] = mapped_column(Text)
    outcome: Mapped[str] = mapped_column(Text)
    artifact_sha256: Mapped[str | None] = mapped_column(Text)


class EvidenceImport(BuyerRow, Base):
    __tablename__ = "supplier_evidence_imports"
    __table_args__ = (
        UniqueConstraint("org_id", "id"),
        UniqueConstraint("org_id", "actor_id", "file_sha256", "mapping_sha256"),
    )
    file_sha256: Mapped[str] = mapped_column(Text)
    mapping_sha256: Mapped[str] = mapped_column(Text)
    rows: Mapped[list] = mapped_column(JSONB)
    receipt: Mapped[dict | None] = mapped_column(JSONB)


class CostEvidence(BuyerRow, Base):
    __tablename__ = "supplier_cost_evidence"
    __table_args__ = (
        UniqueConstraint("org_id", "id"),
        scoped("import_id", "supplier_evidence_imports"),
        scoped("usage_id", "part_usages"),
        UniqueConstraint("org_id", "reference"),
    )
    import_id: Mapped[str] = mapped_column(Text)
    usage_id: Mapped[str] = mapped_column(Text, index=True)
    usage_version: Mapped[int] = mapped_column(Integer)
    reference: Mapped[str] = mapped_column(Text)
    payload: Mapped[dict] = mapped_column(JSONB)
    fingerprint: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="pending")


class EvidenceReview(BuyerRow, Base):
    __tablename__ = "supplier_evidence_reviews"
    __table_args__ = (scoped("evidence_id", "supplier_cost_evidence"),)
    evidence_id: Mapped[str] = mapped_column(Text, index=True)
    decision: Mapped[str] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(Text)
    fingerprint: Mapped[str] = mapped_column(Text)


class EvidenceFit(BuyerRow, Base):
    __tablename__ = "supplier_evidence_fits"
    __table_args__ = (UniqueConstraint("org_id", "fingerprint"),)
    body: Mapped[dict] = mapped_column(JSONB)
    fingerprint: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text)
    reviewed_by: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("users.id"))
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
