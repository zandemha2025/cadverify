"""Customer policy history, legal holds and an audit delivery queue (0070)."""
from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, Index, LargeBinary, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column
from ulid import ULID

from src.db.engine import Base


class TenantPolicy(Base):
    __tablename__ = "tenant_policies"
    __table_args__ = (CheckConstraint("version > 0"),)
    org_id: Mapped[str] = mapped_column(Text, ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True)
    version: Mapped[int]
    profile: Mapped[dict[str, Any]] = mapped_column(JSONB)
    retention: Mapped[dict[str, Any]] = mapped_column(JSONB)
    # Separate random pseudonymization seed per org. Never expose it in the policy response.
    audit_salt: Mapped[bytes] = mapped_column(LargeBinary)


class _Scoped:
    org_id: Mapped[str] = mapped_column(Text, ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True)
    id: Mapped[str] = mapped_column(Text, primary_key=True, default=lambda: str(ULID()))
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())


class PolicyChange(_Scoped, Base):
    __tablename__ = "tenant_policy_changes"
    __table_args__ = (UniqueConstraint("org_id", "version"),)
    version: Mapped[int]
    actor: Mapped[int] = mapped_column(BigInteger)
    action: Mapped[str]
    request_digest: Mapped[str]
    state: Mapped[dict[str, Any]] = mapped_column(JSONB)


class DataHold(_Scoped, Base):
    __tablename__ = "tenant_data_holds"
    __table_args__ = (Index("ix_tenant_holds_resource", "org_id", "resource", "released_at"),)
    owner_id: Mapped[int] = mapped_column(BigInteger)
    resource: Mapped[str | None]
    reason: Mapped[str]
    released_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))
    released_by: Mapped[int | None] = mapped_column(BigInteger)
    release_reason: Mapped[str | None]


class ControlEvent(_Scoped, Base):
    __tablename__ = "tenant_control_events"
    __table_args__ = (Index("ix_tenant_events", "org_id", "created_at", "id"),)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    digest: Mapped[str]


class AuditDelivery(_Scoped, Base):
    __tablename__ = "tenant_audit_deliveries"
    event_ids: Mapped[list[str]] = mapped_column(JSONB)
    digest: Mapped[str]
    requested_by: Mapped[int] = mapped_column(BigInteger)
    acknowledged_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))


class ControlledObject(_Scoped, Base):
    """A small encrypted controlled upload. Keep tombstones after disposal."""
    __tablename__ = "tenant_controlled_objects"
    __table_args__ = (Index("ix_tenant_controlled_digest", "org_id", "digest"),)
    owner_id: Mapped[int] = mapped_column(BigInteger)
    data_class: Mapped[str]
    policy_version: Mapped[int]
    region: Mapped[str]
    key_version: Mapped[str]
    digest: Mapped[str]
    nonce: Mapped[bytes] = mapped_column(LargeBinary)
    ciphertext: Mapped[bytes | None] = mapped_column(LargeBinary)
    disposed_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))


class WorkloadLease(Base):
    """No customer content, filenames or billing data."""
    __tablename__ = "workload_leases"
    __table_args__ = (CheckConstraint("bytes >= 0"), Index("ix_workload_tenant", "tenant", "expires_at"))
    id: Mapped[str] = mapped_column(Text, primary_key=True)
    tenant: Mapped[str] = mapped_column(Text)
    bytes: Mapped[int] = mapped_column(BigInteger)
    expires_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True))
