"""Tenant-owned import journals, atomic snapshot pointers and local proposal receipts."""

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column

from src.db.engine import Base


class _Tenant:
    org_id: Mapped[str] = mapped_column(
        Text, ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True, sort_order=-1
    )


def _batch_fk():
    return ForeignKeyConstraint(
        ["org_id", "batch_id"], ["import_batches.org_id", "import_batches.id"], ondelete="CASCADE"
    )


class ImportBatch(_Tenant, Base):
    __tablename__ = "import_batches"
    __table_args__ = (
        UniqueConstraint("org_id", "digest"),
        CheckConstraint("status IN ('ready','blocked','published','restored')"),
        CheckConstraint("row_count >= 0 AND row_count <= 10000"),
        Index("ix_import_recent", "org_id", "source", "created_at"),
    )
    id: Mapped[str] = mapped_column(Text, primary_key=True)
    source: Mapped[str]
    schema_version: Mapped[int]
    mapping_version: Mapped[str]
    actor_id: Mapped[int] = mapped_column(BigInteger)
    file_hash: Mapped[str]
    digest: Mapped[str]
    as_of: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True))
    cursor: Mapped[str]
    complete: Mapped[bool]
    row_count: Mapped[int]
    settings: Mapped[dict] = mapped_column(JSONB)
    report: Mapped[dict] = mapped_column(JSONB)
    status: Mapped[str]
    parent_id: Mapped[str | None]
    snapshot_hash: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    published_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))


class ImportRow(_Tenant, Base):
    __tablename__ = "import_rows"
    __table_args__ = (_batch_fk(), CheckConstraint("row_no > 0"))
    batch_id: Mapped[str] = mapped_column(Text, primary_key=True)
    row_no: Mapped[int] = mapped_column(primary_key=True)
    source_key: Mapped[str]
    revision: Mapped[str]
    event_time: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True))
    received_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    original_unit: Mapped[str | None]
    normalized: Mapped[dict] = mapped_column(JSONB)
    digest: Mapped[str]
    tombstone: Mapped[bool]
    status: Mapped[str]
    reason: Mapped[str | None]


class SourceEvent(_Tenant, Base):
    __tablename__ = "source_events"
    __table_args__ = (
        ForeignKeyConstraint(
            ["org_id", "batch_id", "row_no"],
            ["import_rows.org_id", "import_rows.batch_id", "import_rows.row_no"],
            ondelete="CASCADE",
        ),
    )
    source: Mapped[str] = mapped_column(Text, primary_key=True)
    source_key: Mapped[str] = mapped_column(Text, primary_key=True)
    revision: Mapped[str] = mapped_column(Text, primary_key=True)
    batch_id: Mapped[str]
    row_no: Mapped[int]
    digest: Mapped[str]
    event_time: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True))


class Publication(_Tenant, Base):
    __tablename__ = "import_publications"
    __table_args__ = (
        _batch_fk(),
        ForeignKeyConstraint(
            ["org_id", "source", "source_key", "revision"],
            ["source_events.org_id", "source_events.source", "source_events.source_key", "source_events.revision"],
            ondelete="CASCADE",
        ),
    )
    batch_id: Mapped[str] = mapped_column(Text, primary_key=True)
    source_key: Mapped[str] = mapped_column(Text, primary_key=True)
    source: Mapped[str]
    revision: Mapped[str]


class SourceHead(_Tenant, Base):
    __tablename__ = "source_heads"
    __table_args__ = (_batch_fk(),)
    source: Mapped[str] = mapped_column(Text, primary_key=True)
    batch_id: Mapped[str]
    cursor: Mapped[str]
    snapshot_hash: Mapped[str]
    as_of: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())


class SandboxChange(_Tenant, Base):
    __tablename__ = "sandbox_changes"
    __table_args__ = (
        _batch_fk(),
        UniqueConstraint("org_id", "command_id"),
        CheckConstraint("reviewer IS NULL OR reviewer <> actor"),
        CheckConstraint("status IN ('proposed','reviewed','rejected','uncertain','applied')"),
    )
    id: Mapped[str] = mapped_column(Text, primary_key=True)
    batch_id: Mapped[str]
    command_id: Mapped[str]
    actor: Mapped[int] = mapped_column(BigInteger)
    reviewer: Mapped[int | None] = mapped_column(BigInteger)
    statement: Mapped[dict] = mapped_column(JSONB)
    signature: Mapped[str]
    status: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())


class SandboxValue(_Tenant, Base):
    __tablename__ = "sandbox_values"
    __table_args__ = (
        ForeignKeyConstraint(
            ["org_id", "change_id"], ["sandbox_changes.org_id", "sandbox_changes.id"], ondelete="CASCADE"
        ),
    )
    source: Mapped[str] = mapped_column(Text, primary_key=True)
    source_key: Mapped[str] = mapped_column(Text, primary_key=True)
    change_id: Mapped[str]
    value: Mapped[str]
