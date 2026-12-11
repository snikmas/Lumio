"""Sourced, deterministic discovery over explicitly selected fixture records."""

import re
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

from study_abroad.application.errors import RecordNotFound
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import ApplicationDraft, EvidenceState, Requirement, SourceMode
from study_abroad.domain.workflow import (
    Comparison,
    Opportunity,
    RequirementsView,
    SearchFilters,
    University,
)


class FixtureCatalogue:
    def __init__(self, directory: Path) -> None:
        self._drafts: dict[UUID, ApplicationDraft] = {}
        self._opportunities: dict[UUID, Opportunity] = {}
        self._universities: dict[UUID, University] = {}
        for path in sorted(directory.glob("*.json")):
            draft = ApplicationDraft.model_validate_json(path.read_text(encoding="utf-8"))
            self._add(draft)
        if not self._drafts:
            raise ValueError("The catalogue requires explicitly selected fixtures.")

    def _add(self, draft: ApplicationDraft) -> None:
        if not draft.evidence or any(e.mode != SourceMode.FIXTURE for e in draft.evidence):
            raise ValueError("Fixture catalogue entries need fixture evidence.")
        target = draft.target
        uid = uuid5(NAMESPACE_URL, f"{target.institution}|{target.country}")
        if target.target_id in self._opportunities:
            raise ValueError("Duplicate programme identity in catalogue.")
        unknowns = ["Eligibility, complete costs and the complete checklist are unassessed."]
        if target.intake is None:
            unknowns.append("Intake is unknown.")
        programme = Opportunity(
            opportunity_id=target.target_id,
            university_id=uid,
            kind="programme",
            name=target.programme or "Unknown programme",
            target=target,
            fees=draft.fees,
            evidence=draft.evidence,
            unknowns=unknowns,
        )
        self._opportunities[target.target_id] = programme
        self._drafts[target.target_id] = draft
        university = self._universities.setdefault(
            uid,
            University(
                university_id=uid,
                name=target.institution or "Unknown institution",
                country=target.country,
                programme_ids=[],
                evidence=[],
                unknowns=["Institution-wide details and rankings have not been established."],
            ),
        )
        university.programme_ids.append(target.target_id)
        university.evidence.extend(draft.evidence)
        for scholarship in draft.scholarships:
            if scholarship.scholarship_id in self._opportunities:
                raise ValueError("Duplicate scholarship identity in catalogue.")
            self._opportunities[scholarship.scholarship_id] = Opportunity(
                opportunity_id=scholarship.scholarship_id,
                university_id=uid,
                kind="scholarship",
                name=scholarship.name,
                target=target,
                fees=draft.fees,
                scholarship=scholarship,
                evidence=draft.evidence,
                unknowns=[
                    scholarship.note,
                    "Applicant eligibility and living-cost gap are unknown.",
                ],
            )
            self._drafts[scholarship.scholarship_id] = draft

    def get(self, opportunity_id: UUID | str) -> Opportunity:
        try:
            return self._opportunities[UUID(str(opportunity_id))].model_copy(deep=True)
        except KeyError:
            raise RecordNotFound("Opportunity is not present in the fixture catalogue.") from None

    def university(self, university_id: UUID | str) -> University:
        try:
            return self._universities[UUID(str(university_id))].model_copy(deep=True)
        except KeyError:
            raise RecordNotFound("University is not present in the fixture catalogue.") from None

    def search(
        self, kind: str, filters: SearchFilters | JsonObject | None = None
    ) -> list[Opportunity]:
        filters = SearchFilters.model_validate(filters or {})
        matches = []
        for opportunity in self._opportunities.values():
            if opportunity.kind != kind:
                continue
            target = opportunity.target
            if filters.country and (target.country or "").casefold() != filters.country.casefold():
                continue
            if (
                filters.subject
                and filters.subject.casefold()
                not in (
                    f"{target.programme or ''} {target.major or ''} {opportunity.name}"
                ).casefold()
            ):
                continue
            if filters.qualification and target.qualification != filters.qualification:
                continue
            if filters.intake and filters.intake != target.intake:
                continue
            draft = self._drafts[opportunity.opportunity_id]
            if filters.funding == "required" and not draft.scholarships:
                continue
            result = opportunity.model_copy(deep=True)
            if filters.budget:
                if filters.budget.amount is None:
                    raise ValueError("A budget filter needs a known annual amount and currency.")
                fees = [
                    f
                    for f in result.fees
                    if f.period == "academic_year"
                    and f.money.currency == filters.budget.currency
                    and f.evidence_state == EvidenceState.SUPPORTED
                    and f.money.amount is not None
                    and target.intake is not None
                    and re.findall(r"20\d{2}", f.academic_year or "")[:1]
                    == re.findall(r"20\d{2}", target.intake)[:1]
                    and bool(re.findall(r"20\d{2}", target.intake))
                ]
                # Multiple categories cannot be resolved from preferences alone.
                if len(fees) == 1:
                    amount = fees[0].money.amount
                    assert amount is not None
                    if amount > filters.budget.amount:
                        continue
                else:
                    result.unknowns.append("Annual tuition cannot be compared with this budget.")
                result.unknowns.append(
                    "Budget compares tuition only, without living or other costs."
                )
            matches.append(result)
        return sorted(matches, key=lambda item: (item.name, str(item.opportunity_id)))

    def requirements(self, target: UUID | str, intake: str | None = None) -> RequirementsView:
        opportunity = self.get(target)
        draft = self._drafts[opportunity.opportunity_id]
        if intake is not None and intake != draft.target.intake:
            raise ValueError("Fixture requirements do not establish the requested intake.")
        requirements = draft.requirements
        if opportunity.scholarship:
            scholarship = opportunity.scholarship
            requirements = [
                Requirement(
                    requirement_id=uuid5(scholarship.scholarship_id, text),
                    text=text,
                    applicable_scope=scholarship.applicable_scope,
                    evidence_ids=scholarship.evidence_ids,
                    evidence_state=EvidenceState.UNCERTAIN,
                )
                for text in scholarship.conditions
            ]
        return RequirementsView(
            opportunity_id=opportunity.opportunity_id,
            intake=draft.target.intake,
            requirements=requirements,
            evidence=draft.evidence,
            complete=draft.requirements_complete and opportunity.kind == "programme",
            unknowns=[
                "Fixture requirements are partial; scholarship conditions need route review."
            ],
        ).model_copy(deep=True)

    def compare(self, opportunity_ids: list[UUID | str]) -> Comparison:
        ids = [UUID(str(item)) for item in opportunity_ids]
        if len(ids) < 2 or len(set(ids)) != len(ids):
            raise ValueError("Compare at least two distinct opportunities.")
        return Comparison(
            opportunities=[self.get(item) for item in ids],
            notes=[
                "Original currencies, fee periods, cohorts and funding conditions are retained.",
                "No net total is inferred; living, insurance and travel may be unknown.",
                "Conditional scholarship coverage does not establish an award or eligibility.",
            ],
        )
