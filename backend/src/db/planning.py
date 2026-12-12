"""Scenario heads, immutable calculation snapshots and independent review receipts."""

from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, ForeignKeyConstraint, Index, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column

from src.db.engine import Base


class Scenario(Base):
    __tablename__ = "planning_scenarios"
    __table_args__ = (
        ForeignKeyConstraint(["org_id", "usage_id"], ["part_usages.org_id", "part_usages.id"], ondelete="CASCADE"),
        UniqueConstraint("org_id", "creation_key"),
        CheckConstraint("sector IN ('spares', 'tooling') AND version > 0"),
        Index("ix_planning_latest", "org_id", "updated_at", "id"),
    )
    org_id: Mapped[str] = mapped_column(Text, ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True)
    id: Mapped[str] = mapped_column(Text, primary_key=True)
    sector: Mapped[str]
    usage_id: Mapped[str | None]
    owner_id: Mapped[int] = mapped_column(BigInteger)
    version: Mapped[int]
    creation_key: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())


class ScenarioRevision(Base):
    __tablename__ = "planning_revisions"
    __table_args__ = (
        ForeignKeyConstraint(["org_id", "scenario_id"],
                             ["planning_scenarios.org_id", "planning_scenarios.id"], ondelete="CASCADE"),
        CheckConstraint("version > 0"),
    )
    org_id: Mapped[str] = mapped_column(Text, primary_key=True)
    scenario_id: Mapped[str] = mapped_column(Text, primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    actor_id: Mapped[int] = mapped_column(BigInteger)
    title: Mapped[str]
    inputs: Mapped[dict] = mapped_column(JSONB)
    basis: Mapped[dict] = mapped_column(JSONB)
    report: Mapped[dict] = mapped_column(JSONB)
    input_sha256: Mapped[str]
    result_sha256: Mapped[str]
    recorded_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())


class ScenarioReview(Base):
    __tablename__ = "planning_reviews"
    __table_args__ = (
        ForeignKeyConstraint(["org_id", "scenario_id", "version"],
                             ["planning_revisions.org_id", "planning_revisions.scenario_id",
                              "planning_revisions.version"], ondelete="CASCADE"),
        UniqueConstraint("org_id", "scenario_id", "version", "actor_id"),
        CheckConstraint("role IN ('engineering', 'quality', 'sourcing') AND decision IN ('reviewed', 'rejected')"),
    )
    org_id: Mapped[str] = mapped_column(Text, primary_key=True)
    scenario_id: Mapped[str] = mapped_column(Text, primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    role: Mapped[str] = mapped_column(primary_key=True)
    actor_id: Mapped[int] = mapped_column(BigInteger)
    decision: Mapped[str]
    reason: Mapped[str]
    expires_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True))
    recorded_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
