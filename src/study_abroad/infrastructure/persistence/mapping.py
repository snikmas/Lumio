"""Convert between validated domain objects and SQLAlchemy rows without I/O."""

from study_abroad.domain.models import (
    ApplicationDraft,
    FeeEstimate,
    NextAction,
    ProgrammeTarget,
    Requirement,
    ScholarshipOpportunity,
    SourceEvidence,
)
from study_abroad.infrastructure.persistence.models import (
    ApplicationDraftRow,
    NextActionRow,
    ProgrammeTargetRow,
    RequirementEvidenceRow,
    RequirementRow,
    SourceEvidenceRow,
)


def draft_to_row(draft: ApplicationDraft) -> ApplicationDraftRow:
    # Revalidate at the persistence seam, including lists changed after construction.
    draft = ApplicationDraft.model_validate(draft.model_dump())
    evidence = {
        item.evidence_id: SourceEvidenceRow(
            **item.model_dump(exclude={"url"}), url=str(item.url), position=position
        )
        for position, item in enumerate(draft.evidence)
    }
    return ApplicationDraftRow(
        draft_id=draft.draft_id,
        created_at=draft.created_at,
        preparation_state=draft.preparation_state,
        requirements_complete=draft.requirements_complete,
        application_kind=draft.application_kind,
        scholarship_target_id=draft.scholarship_target_id,
        fees=[item.model_dump(mode="json") for item in draft.fees],
        scholarships=[item.model_dump(mode="json") for item in draft.scholarships],
        source_gaps=list(draft.source_gaps),
        target=ProgrammeTargetRow(
            **draft.target.model_dump(exclude={"candidate_url"}),
            candidate_url=str(draft.target.candidate_url),
        ),
        next_action=NextActionRow(**draft.next_action.model_dump()),
        evidence=list(evidence.values()),
        requirements=[
            RequirementRow(
                **item.model_dump(exclude={"evidence_ids"}),
                position=position,
                evidence_links=[
                    RequirementEvidenceRow(evidence=evidence[evidence_id], position=link_position)
                    for link_position, evidence_id in enumerate(item.evidence_ids)
                ],
            )
            for position, item in enumerate(draft.requirements)
        ],
    )


def row_to_draft(row: ApplicationDraftRow) -> ApplicationDraft:
    """Read a complete row while its SQLAlchemy session is open; validate again."""
    return ApplicationDraft(
        draft_id=row.draft_id,
        created_at=row.created_at,
        preparation_state=row.preparation_state,
        requirements_complete=row.requirements_complete,
        application_kind=row.application_kind,
        scholarship_target_id=row.scholarship_target_id,
        fees=[FeeEstimate.model_validate(item) for item in row.fees],
        scholarships=[ScholarshipOpportunity.model_validate(item) for item in row.scholarships],
        source_gaps=row.source_gaps,
        target=ProgrammeTarget.model_validate(row.target, from_attributes=True),
        next_action=NextAction.model_validate(row.next_action, from_attributes=True),
        evidence=[
            SourceEvidence.model_validate(item, from_attributes=True) for item in row.evidence
        ],
        requirements=[
            Requirement(
                requirement_id=item.requirement_id,
                text=item.text,
                applicable_scope=item.applicable_scope,
                evidence_state=item.evidence_state,
                fulfilment=item.fulfilment,
                document_kind=item.document_kind,
                evidence_ids=[link.evidence_id for link in item.evidence_links],
            )
            for item in row.requirements
        ],
    )
