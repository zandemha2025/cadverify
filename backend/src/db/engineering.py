"""Independent snapshots of dimensional exceptions on an authorized usage."""
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, ForeignKeyConstraint, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column

from src.db.engine import Base


class EngineeringCheck(Base):
    __tablename__ = "engineering_checks"
    __table_args__ = (
        ForeignKeyConstraint(["org_id", "usage_id"], ["part_usages.org_id", "part_usages.id"], ondelete="CASCADE"),
        UniqueConstraint("org_id", "usage_id", "sequence"),
        CheckConstraint("sequence > 0"),
        CheckConstraint("usage_version > 0"),
    )
    org_id: Mapped[str] = mapped_column(primary_key=True)
    id: Mapped[str] = mapped_column(primary_key=True)
    usage_id: Mapped[str]
    sequence: Mapped[int]
    usage_version: Mapped[int]
    actor: Mapped[int] = mapped_column(BigInteger)
    snapshot: Mapped[dict] = mapped_column(JSONB)
    sha256: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
