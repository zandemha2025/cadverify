"""Tenant-owned part identities, evidence, access and independent reviews (0066)."""
from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger, Boolean, CheckConstraint, ForeignKey, ForeignKeyConstraint,
    Index, Integer, Text, UniqueConstraint, func, text,
)
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column
from ulid import ULID

from src.db.engine import Base


class _Record:
    org_id: Mapped[str] = mapped_column(Text, ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True)
    id: Mapped[str] = mapped_column(Text, primary_key=True, default=lambda: str(ULID()))
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())


class UsageDesign(_Record, Base):
    # design_revisions already names the separate generative-design workspace.
    __tablename__ = "usage_designs"
    __table_args__ = (
        UniqueConstraint("org_id", "source", "part_number", "revision", "iteration", "configuration"),
        CheckConstraint("valid_to IS NULL OR valid_to > valid_from"),
    )
    source: Mapped[str]
    part_number: Mapped[str]
    revision: Mapped[str]
    iteration: Mapped[str]
    configuration: Mapped[str]
    lifecycle: Mapped[str]
    evidence: Mapped[str]
    owner: Mapped[int] = mapped_column(BigInteger)
    valid_from: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True))
    valid_to: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))


class RevisionArtifact(_Record, Base):
    __tablename__ = "revision_artifacts"
    __table_args__ = (
        ForeignKeyConstraint(["org_id", "design_id"], ["usage_designs.org_id", "usage_designs.id"], ondelete="CASCADE"),
        UniqueConstraint("org_id", "design_id", "representation"),
        UniqueConstraint("org_id", "design_id", "representation", "mesh_hash"),
    )
    design_id: Mapped[str]
    mesh_hash: Mapped[str]
    representation: Mapped[str]
    units: Mapped[str]


class PartUsage(_Record, Base):
    __tablename__ = "part_usages"
    __table_args__ = (
        ForeignKeyConstraint(
            ["org_id", "design_id", "representation", "mesh_hash"],
            ["revision_artifacts.org_id", "revision_artifacts.design_id",
             "revision_artifacts.representation", "revision_artifacts.mesh_hash"],
        ),
        UniqueConstraint("org_id", "design_id", "program", "site", "occurrence", "duty", "variant"),
        CheckConstraint(
            "(design_id IS NULL AND representation IS NULL AND legacy IS NOT NULL AND version = 0) OR "
            "(design_id IS NOT NULL AND representation IS NOT NULL AND legacy IS NULL AND version > 0 "
            "AND program IS NOT NULL AND site IS NOT NULL AND occurrence IS NOT NULL AND duty IS NOT NULL "
            "AND variant IS NOT NULL AND owner IS NOT NULL)"
        ),
        Index("ix_usage_mesh", "org_id", "mesh_hash"),
        Index("uq_usage_unresolved", "org_id", "mesh_hash", unique=True, postgresql_where=text("design_id IS NULL")),
    )
    mesh_hash: Mapped[str]
    design_id: Mapped[str | None]
    representation: Mapped[str | None]
    program: Mapped[str | None]
    site: Mapped[str | None]
    occurrence: Mapped[str | None]
    duty: Mapped[str | None]
    variant: Mapped[str | None]
    owner: Mapped[int | None] = mapped_column(BigInteger)
    legacy: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    version: Mapped[int] = mapped_column(Integer)
    active: Mapped[bool] = mapped_column(Boolean)


def _usage_fk() -> ForeignKeyConstraint:
    return ForeignKeyConstraint(["org_id", "usage_id"], ["part_usages.org_id", "part_usages.id"], ondelete="CASCADE")


class UsageRequirements(Base):
    __tablename__ = "usage_requirements"
    __table_args__ = (_usage_fk(), CheckConstraint("version > 0"))
    org_id: Mapped[str] = mapped_column(Text, primary_key=True)
    usage_id: Mapped[str] = mapped_column(Text, primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    digest: Mapped[str]
    document: Mapped[dict[str, Any]] = mapped_column(JSONB)
    author: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())


class UsageGrant(_Record, Base):
    __tablename__ = "usage_grants"
    __table_args__ = (
        _usage_fk(),
        CheckConstraint("expires_at IS NULL OR expires_at > valid_from"),
        CheckConstraint("action IN ('read','write','release','admin','engineering','quality','purchasing')"),
        Index("ix_usage_grants_live", "org_id", "user_id", "api_key_id", "usage_id", "action",
              postgresql_where=text("revoked_at IS NULL")),
    )
    usage_id: Mapped[str]
    user_id: Mapped[int] = mapped_column(BigInteger)
    # Preserve the issuing membership even when SCIM removes a person.
    membership_id: Mapped[str]
    api_key_id: Mapped[int] = mapped_column(BigInteger)
    action: Mapped[str]
    grantor: Mapped[int] = mapped_column(BigInteger)
    policy_version: Mapped[int]
    reason: Mapped[str]
    valid_from: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))
    revoked_by: Mapped[int | None] = mapped_column(BigInteger)
    revoke_reason: Mapped[str | None]


class DecisionUsage(_Record, Base):
    __tablename__ = "decision_usages"
    __table_args__ = (
        ForeignKeyConstraint(["org_id", "usage_id", "version"],
            ["usage_requirements.org_id", "usage_requirements.usage_id", "usage_requirements.version"],
            ondelete="CASCADE"),
        Index("ix_usage_decisions", "org_id", "usage_id", "created_at"),
        UniqueConstraint("org_id", "usage_id", "id", "snapshot_hash"),
    )
    usage_id: Mapped[str]
    version: Mapped[int]
    author: Mapped[int] = mapped_column(BigInteger)
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB)
    snapshot_hash: Mapped[str]
    superseded_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))


class UsageReview(_Record, Base):
    __tablename__ = "usage_reviews"
    __table_args__ = (
        ForeignKeyConstraint(["org_id", "usage_id", "decision_id", "snapshot_hash"],
            ["decision_usages.org_id", "decision_usages.usage_id", "decision_usages.id",
             "decision_usages.snapshot_hash"], ondelete="CASCADE"),
        ForeignKeyConstraint(["org_id", "grant_id"], ["usage_grants.org_id", "usage_grants.id"], ondelete="CASCADE"),
        UniqueConstraint("org_id", "decision_id", "sequence"),
        CheckConstraint("seat IN ('engineering','quality','purchasing')"),
        CheckConstraint("action IN ('approve','reject','withdraw')"),
    )
    usage_id: Mapped[str]
    decision_id: Mapped[str]
    snapshot_hash: Mapped[str]
    seat: Mapped[str]
    sequence: Mapped[int]
    action: Mapped[str]
    actor: Mapped[int] = mapped_column(BigInteger)
    grant_id: Mapped[str]
    reason: Mapped[str]
    exception_scope: Mapped[str | None]
    valid_until: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))


class UsageCommand(_Record, Base):
    """One receipt per tenant and client command. Keep pointers, never cached permissions."""
    __tablename__ = "usage_commands"
    __table_args__ = (_usage_fk(),)
    usage_id: Mapped[str]
    actor: Mapped[int] = mapped_column(BigInteger)
    api_key_id: Mapped[int] = mapped_column(BigInteger)
    operation: Mapped[str]
    digest: Mapped[str]
    result_id: Mapped[str]
    version: Mapped[int]


class UsageTransition(Base):
    __tablename__ = "usage_transition_events"
    __table_args__ = (
        UniqueConstraint("org_id", "command_id"),
        CheckConstraint("sequence > 0"),
        CheckConstraint("(usage_id IS NULL) = (usage_version IS NULL)"),
        CheckConstraint("action IN ('capture','review','enable','freeze','replay','rollback')"),
        CheckConstraint("mode IN ('individual','shadow','enabled','frozen')"),
        ForeignKeyConstraint(["org_id", "usage_id", "usage_version"],
            ["usage_requirements.org_id", "usage_requirements.usage_id", "usage_requirements.version"],
            ondelete="CASCADE"),
    )
    org_id: Mapped[str] = mapped_column(Text, ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True)
    sequence: Mapped[int] = mapped_column(Integer, primary_key=True)
    actor: Mapped[int] = mapped_column(BigInteger)
    command_id: Mapped[str] = mapped_column(Text)
    request_hash: Mapped[str] = mapped_column(Text)
    action: Mapped[str] = mapped_column(Text)
    mode: Mapped[str] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(Text)
    mesh_hash: Mapped[str | None] = mapped_column(Text)
    usage_id: Mapped[str | None] = mapped_column(Text)
    usage_version: Mapped[int | None]
    proof: Mapped[dict[str, Any]] = mapped_column(JSONB)
    chain_hash: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())


class UsageReleaseWatch(Base):
    __tablename__ = "usage_release_watch"
    __table_args__ = (_usage_fk(), Index("ix_usage_release_due", "due_at", "org_id", "usage_id"))
    org_id: Mapped[str] = mapped_column(Text, primary_key=True)
    usage_id: Mapped[str] = mapped_column(Text, primary_key=True)
    due_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    finding: Mapped[str | None] = mapped_column(Text)
