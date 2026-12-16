"""Evidence-preserving inspection summaries, without admission or award guarantees."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from study_abroad.application.eligibility_criteria import (
    ApplicantEligibilityFacts,
    EligibilityCriterion,
)
from study_abroad.application.source_grounding import criterion_is_grounded
from study_abroad.domain.models import (
    ApplicationDraft,
    EvidenceState,
    FeeEstimate,
    NonEmptyText,
    ScholarshipOpportunity,
    SourceEvidence,
)


class AssessmentModel(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class EligibilityCheck(AssessmentModel):
    requirement_id: UUID
    criterion: NonEmptyText
    applicable_scope: NonEmptyText
    status: Literal["matched", "mismatched", "unknown"] = "unknown"
    comparison: EligibilityCriterion | None = None
    evidence_state: EvidenceState
    evidence_ids: list[UUID]
    reason: NonEmptyText = "Applicant fulfilment requires verified personal evidence."


class InspectionAssessment(AssessmentModel):
    fees: list[FeeEstimate] = Field(default_factory=list)
    potential_funding: list[ScholarshipOpportunity] = Field(default_factory=list)
    eligibility_checks: list[EligibilityCheck] = Field(default_factory=list)
    sources: list[SourceEvidence] = Field(default_factory=list)
    fee_status: Literal["partial", "unknown"]
    funding_status: Literal["potential", "unknown"]
    applicant_eligibility: Literal[
        "unknown", "reported_facts_match", "reported_fact_mismatch", "partially_compared"
    ] = "unknown"
    unknowns: list[NonEmptyText]
    next_actions: list[NonEmptyText]
    limit: NonEmptyText = (
        "A partial source review cannot prove total cost, award availability, eligibility or "
        "admission. Funding is conditional and has not been deducted from fees."
    )


def assess_inspection(
    draft: ApplicationDraft, eligibility_rules: dict[UUID, EligibilityCriterion] | None = None
) -> InspectionAssessment:
    """Expose scoped facts and each unverified criterion instead of a single blanket label."""
    unknowns = list(draft.source_gaps)
    actions = []
    if not draft.fees:
        unknowns.append("No fee records were extracted; this does not establish free study.")
        actions.append("Check the official fee schedule for this intake and your fee category.")
    else:
        unknowns.append("Total cost, living expenses and personal fee status remain unverified.")
        actions.append("Verify each fee's currency, period, intake and student category.")
    if not draft.scholarships:
        unknowns.append("No funding terms were extracted; funding availability remains unknown.")
        actions.append("Review the official funding directory and separate award deadlines.")
    else:
        unknowns.append("Personal award eligibility, availability and selection remain unknown.")
        actions.append("Verify each award's conditions, application route and separate deadline.")
    unknowns.append("Published criteria do not establish the applicant's fulfilment or admission.")
    actions.append("Compare the cited eligibility criteria with verified applicant evidence.")

    def grounded_rule(
        requirement_id: UUID, evidence_ids: list[UUID]
    ) -> EligibilityCriterion | None:
        rule = (eligibility_rules or {}).get(requirement_id)
        sources = {source.evidence_id: source for source in draft.evidence}
        if (
            rule is None
            or not evidence_ids
            or not all(
                evidence_id in sources and criterion_is_grounded(rule, sources[evidence_id].excerpt)
                for evidence_id in evidence_ids
            )
        ):
            return None
        return rule

    return InspectionAssessment(
        fees=draft.fees,
        potential_funding=draft.scholarships,
        eligibility_checks=[
            EligibilityCheck(
                requirement_id=item.requirement_id,
                comparison=grounded_rule(item.requirement_id, item.evidence_ids),
                criterion=item.text,
                applicable_scope=item.applicable_scope,
                evidence_state=item.evidence_state,
                evidence_ids=item.evidence_ids,
            )
            for item in draft.requirements
        ],
        sources=draft.evidence,
        fee_status="partial" if draft.fees else "unknown",
        funding_status="potential" if draft.scholarships else "unknown",
        unknowns=list(dict.fromkeys(unknowns)),
        next_actions=actions,
    )


def compare_applicant_facts(
    assessment: InspectionAssessment, facts: ApplicantEligibilityFacts
) -> InspectionAssessment:
    """Compare explicit reported facts locally, without deciding admission eligibility."""
    result = assessment.model_copy(deep=True)
    for check in result.eligibility_checks:
        check.status = "unknown"
        check.reason = "No supported, directly comparable source criterion is available."
        rule = check.comparison
        sources = {source.evidence_id: source for source in assessment.sources}
        if rule is None or check.evidence_state != EvidenceState.SUPPORTED:
            continue
        if not check.evidence_ids or not all(
            evidence_id in sources and criterion_is_grounded(rule, sources[evidence_id].excerpt)
            for evidence_id in check.evidence_ids
        ):
            continue
        if rule.kind == "categorical":
            value = facts.categorical(rule.field)
            matches = value in rule.accepted_values if value is not None else None
            levels = {"secondary": 0, "bachelor": 1, "master": 2, "phd": 3}
            if rule.field == "prior_qualification" and value not in rule.accepted_values:
                if value == "other" or (
                    value in levels
                    and any(
                        levels[value] > levels[accepted]
                        for accepted in rule.accepted_values
                        if accepted in levels
                    )
                ):
                    check.reason = (
                        "Qualification equivalence or the prior degree needs verification."
                    )
                    continue
        else:
            numeric = facts.numeric(rule.field)
            matches = (
                (rule.minimum is None or numeric >= rule.minimum)
                and (rule.maximum is None or numeric <= rule.maximum)
                if numeric is not None
                else None
            )
        if matches is None:
            check.reason = f"Supply an explicit {rule.field} fact to compare this criterion."
        else:
            check.status = "matched" if matches else "mismatched"
            check.reason = (
                "The reported fact matches this published criterion; evidence remains unverified."
                if matches
                else "The reported fact does not match this criterion; "
                "verify applicability and exemptions."
            )
    statuses = {check.status for check in result.eligibility_checks}
    if "mismatched" in statuses:
        result.applicant_eligibility = "reported_fact_mismatch"
    elif statuses == {"matched"}:
        result.applicant_eligibility = "reported_facts_match"
    elif "matched" in statuses:
        result.applicant_eligibility = "partially_compared"
    else:
        result.applicant_eligibility = "unknown"
    result.limit += (
        " Comparison uses only explicitly supplied, unverified applicant facts and supported "
        "typed criteria. A match is not an admission or scholarship eligibility decision."
    )
    return result
