"""Keep protected data out of unscoped ORM readers, including lists and counts.

Controlled operations read their own tables. Only migration and source identity
checks query legacy columns directly, with explicit tenant and hash predicates.
"""
from __future__ import annotations

from sqlalchemy import and_, event, exists, or_, select
from sqlalchemy.orm import ORMExecuteState, Session, with_loader_criteria

from src.db.models import (
    Analysis, Batch, BatchItem, BomEdge, CostDecision, GroundTruthRecordRow,
    Job, ManifestPart, PartContext, PartSignature, PartSummary,
)
from src.db.usages import PartUsage, UsageDesign


def _controlled(org_id, digest):
    return exists(select(1).select_from(PartUsage).where(
        PartUsage.org_id == org_id, PartUsage.mesh_hash == digest, PartUsage.design_id.is_not(None)
    ).correlate_except(PartUsage))


def _references(org_id, *terms):
    # In an unscoped declaration the part number might identify several
    # revisions. A match can deny legacy access, never grant access to a part.
    return exists(select(1).select_from(PartUsage).join(UsageDesign, and_(
        UsageDesign.org_id == PartUsage.org_id, UsageDesign.id == PartUsage.design_id)
    ).where(PartUsage.org_id == org_id, or_(
        *(term == field for term in terms for field in (PartUsage.mesh_hash, UsageDesign.part_number))
    )).correlate_except(PartUsage, UsageDesign))


def hidden_tree(org_id, assembly):
    edge = BomEdge.__table__.alias()
    # A partial tree would give a false demand multiplier.
    return exists(select(1).select_from(edge).where(
        edge.c.org_id == org_id, edge.c.assembly_key == assembly,
        _references(edge.c.org_id, edge.c.assembly_key, edge.c.child_ref, edge.c.parent_ref),
    ).correlate_except(edge))


async def controlled_terms(session, org_id: str, terms: set) -> set[str]:
    protected = set()
    values = [v for v in terms if v]
    for i in range(0, len(values), 4000):
        chunk = values[i:i + 4000]
        matches = await session.execute(select(PartUsage.mesh_hash, UsageDesign.part_number)
            .join(UsageDesign, and_(UsageDesign.org_id == PartUsage.org_id, UsageDesign.id == PartUsage.design_id))
            .where(PartUsage.org_id == org_id, or_(
                PartUsage.mesh_hash.in_(chunk), UsageDesign.part_number.in_(chunk))))
        for mesh, number in matches:
            protected.update((mesh, number))
    return protected


def _hidden_batch():
    item = BatchItem.__table__.alias()
    cost = CostDecision.__table__.alias()
    analysis = Analysis.__table__.alias()
    return exists(select(1).select_from(
        item.outerjoin(cost, item.c.cost_decision_id == cost.c.id)
            .outerjoin(analysis, item.c.analysis_id == analysis.c.id)
    ).where(item.c.org_id == Batch.org_id, item.c.batch_id == Batch.id,
            or_(_controlled(item.c.org_id, cost.c.mesh_hash),
                _controlled(item.c.org_id, analysis.c.mesh_hash))).correlate_except(item, cost, analysis))


_LEGACY_FILTERS = (
    *(with_loader_criteria(model, ~_controlled(model.org_id, model.mesh_hash), include_aliases=True)
      for model in (Analysis, CostDecision, PartContext, PartSignature, PartSummary)),
    with_loader_criteria(GroundTruthRecordRow,
                         ~_controlled(GroundTruthRecordRow.org_id, GroundTruthRecordRow.evidence_sha256),
                         include_aliases=True),
    with_loader_criteria(Job, ~_controlled(Job.org_id, Job.params_json["mesh_hash"].astext), include_aliases=True),
    with_loader_criteria(BomEdge, ~hidden_tree(BomEdge.org_id, BomEdge.assembly_key), include_aliases=True),
    with_loader_criteria(ManifestPart, ~_references(ManifestPart.org_id, ManifestPart.part_id,
                                                   ManifestPart.parent_assembly), include_aliases=True),
    with_loader_criteria(Batch, ~_hidden_batch(), include_aliases=True),
)


@event.listens_for(Session, "do_orm_execute")
def _hide_unscoped_records(state: ORMExecuteState) -> None:
    if state.is_select and state.is_orm_statement and state.session.get_bind().dialect.name == "postgresql":
        state.statement = state.statement.options(*_LEGACY_FILTERS)
