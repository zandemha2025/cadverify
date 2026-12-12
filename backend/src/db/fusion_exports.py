"""Identity of a Fusion document version and its exact saved analysis and cost."""
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column
from ulid import ULID

from src.db.engine import Base


class FusionExport(Base):
    __tablename__ = "fusion_exports"
    __table_args__ = (
        UniqueConstraint("org_id", "site_id", "document_id", "revision"),
        UniqueConstraint("org_id", "site_id", "document_id", "version_id"),
        CheckConstraint("revision > 0"),
    )
    id: Mapped[str] = mapped_column(Text, primary_key=True, default=lambda: str(ULID()))
    org_id: Mapped[str] = mapped_column(Text, ForeignKey("organizations.id", ondelete="CASCADE"))
    actor_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("users.id", ondelete="CASCADE"))
    site_id: Mapped[str] = mapped_column(Text)
    document_id: Mapped[str] = mapped_column(Text)
    revision: Mapped[int] = mapped_column(BigInteger)
    version_id: Mapped[str] = mapped_column(Text)
    manifest: Mapped[dict] = mapped_column(JSONB)
    analysis_id: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("analyses.id", ondelete="SET NULL"))
    decision_id: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("cost_decisions.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
