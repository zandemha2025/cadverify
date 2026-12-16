"""One immutable row per certificate, replacement, exception or independent review."""

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKeyConstraint,
    Index,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column

from src.db.engine import Base


class QualityEvent(Base):
    __tablename__ = "quality_events"
    __table_args__ = (
        ForeignKeyConstraint(["org_id", "usage_id"], ["part_usages.org_id", "part_usages.id"], ondelete="CASCADE"),
        CheckConstraint("version > 0"),
        CheckConstraint("usage_version > 0"),
        UniqueConstraint("org_id", "command_key"),
        Index(
            "uq_quality_lot",
            "org_id",
            "usage_id",
            "usage_version",
            "lot",
            unique=True,
            postgresql_where=text("version = 1"),
        ),
        Index("ix_quality_usage", "org_id", "usage_id", "case_id", "version"),
    )
    org_id: Mapped[str] = mapped_column(Text, primary_key=True)
    case_id: Mapped[str] = mapped_column(Text, primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    usage_id: Mapped[str]
    usage_version: Mapped[int]
    lot: Mapped[str]
    actor_id: Mapped[int] = mapped_column(BigInteger)
    command_key: Mapped[str]
    fingerprint: Mapped[str]
    snapshot: Mapped[dict] = mapped_column(JSONB)
    recorded_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
