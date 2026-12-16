"""Bounded AI opinions; references establish scope, not institutional endorsement."""

import re
from collections.abc import Mapping
from typing import Annotated, Literal, Self, TypedDict
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints, TypeAdapter

from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.structured_output import strict_schema


class AssessmentOpportunity(TypedDict):
    id: str


class AssessmentScope(TypedDict):
    allowed_source_refs: dict[str, JsonValue]
    opportunities: list[AssessmentOpportunity]


_scope = TypeAdapter(AssessmentScope)

AssessmentKind = Literal["matches", "profile_review", "writing_review", "writing_outline"]
Perspective = Literal["balanced", "sceptical", "opportunity", "fit_story"]
PERSPECTIVES = ("balanced", "sceptical", "opportunity", "fit_story")
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Reference = Annotated[str, StringConstraints(min_length=1, max_length=240)]


class Output(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class Evidence(Output):
    text: Text
    source_refs: list[Reference] = Field(default_factory=list, max_length=16)


class Reader(Output):
    perspective: Perspective
    takeaway: Text
    impression: Text
    evidence: list[Evidence] = Field(default_factory=list, max_length=12)
    concerns: list[Evidence] = Field(default_factory=list, max_length=12)


class RequirementAssessment(Output):
    text: Text
    status: Literal["supported", "gap", "unknown"]
    source_refs: list[Reference] = Field(default_factory=list, max_length=16)


class Match(Output):
    opportunity_id: UUID
    status: Literal["aligned", "needs_review", "unknown"]
    rationale: Text
    requirements: list[RequirementAssessment] = Field(default_factory=list, max_length=24)


class OutlineSection(Output):
    heading: Text
    points: list[Text] = Field(default_factory=list, max_length=12)


class Suggestion(Output):
    before: Text
    after: Text
    reason: Text


class RubricItem(Output):
    criterion: Text
    assessment: Text


class AssessmentResult(Output):
    summary: str = Field(min_length=1, max_length=4000)
    evidence: list[Evidence] = Field(default_factory=list, max_length=24)
    concerns: list[Evidence] = Field(default_factory=list, max_length=24)
    actions: list[Text] = Field(default_factory=list, max_length=16)
    readers: list[Reader] = Field(default_factory=list, max_length=4)
    matches: list[Match] = Field(default_factory=list, max_length=4)
    outline: list[OutlineSection] = Field(default_factory=list, max_length=16)
    suggestions: list[Suggestion] = Field(default_factory=list, max_length=16)
    rubric: list[RubricItem] = Field(default_factory=list, max_length=16)

    @classmethod
    def provider_schema(cls) -> JsonObject:
        """Codex strict structured output requires every object property explicitly."""
        return strict_schema(cls.model_json_schema())

    def validate_scope(self, kind: AssessmentKind, payload: Mapping[str, JsonValue]) -> Self:
        """Reject invented references/identities and incomplete kind-specific results."""
        scope = _scope.validate_python(payload)
        sections = {
            "readers": "profile_review",
            "matches": "matches",
            "outline": "writing_outline",
            "suggestions": "writing_review",
            "rubric": "writing_review",
        }
        if any(getattr(self, section) and kind != owner for section, owner in sections.items()):
            raise ValueError("Output contains sections from another assessment kind")
        allowed = scope["allowed_source_refs"]
        selected = {item["id"] for item in scope["opportunities"]}
        matches = [str(item.opportunity_id) for item in self.matches]
        if not self.summary.strip() or len(matches) != len(set(matches)):
            raise ValueError("Invalid assessment")
        if not set(matches) <= selected:
            raise ValueError("Unknown opportunity")
        if kind == "matches" and (
            set(matches) != selected or any(not item.requirements for item in self.matches)
        ):
            raise ValueError("Every selected opportunity needs a requirement assessment")
        readers = [item.perspective for item in self.readers]
        if len(readers) != len(set(readers)) or (
            kind == "profile_review" and set(readers) != set(PERSPECTIVES)
        ):
            raise ValueError("Four distinct reader perspectives are required")
        if kind == "writing_review" and not self.rubric:
            raise ValueError("Writing review needs qualitative rubric feedback")
        if kind == "writing_outline" and (
            not self.outline or any(not section.points for section in self.outline)
        ):
            raise ValueError("Writing outline needs sections and points")
        citations: list[Evidence | RequirementAssessment] = [*self.evidence, *self.concerns]
        for reader in self.readers:
            citations.extend(reader.evidence)
            citations.extend(reader.concerns)
        for match in self.matches:
            citations.extend(match.requirements)
            for requirement in match.requirements:
                # Another selected course cannot establish this course's requirements.
                prefix = f"opportunity:{match.opportunity_id}:evidence:"
                if any(
                    ref.startswith("opportunity:") and not ref.startswith(prefix)
                    for ref in requirement.source_refs
                ):
                    raise ValueError("Requirement references cross source scope")
                if requirement.status == "supported" and not any(
                    ref.startswith(prefix) for ref in requirement.source_refs
                ):
                    raise ValueError("Supported requirements need programme evidence references")
        if any(not item.source_refs for item in [*self.evidence, *self.concerns]):
            raise ValueError("Factual observations need source references")
        if any(
            not item.source_refs
            for reader in self.readers
            for item in [*reader.evidence, *reader.concerns]
        ):
            raise ValueError("Reader observations need source references")
        text = self.model_dump_json()
        guarantees = re.finditer(
            r"guarantee(?:d|s)?\s+(?:you\s+)?(?:admission|acceptance|an?\s+offer)"
            r"|(?:will|certain\s+to)\s+be\s+admitted"
            r"|(?:admission|acceptance)\s+is\s+guaranteed"
            r"|(?:保证|确保|必定|一定|肯定)(?:被)?录取|包录取",
            text,
            re.IGNORECASE,
        )
        for guarantee in guarantees:
            preceding = text[: guarantee.start()]
            if (
                re.search(
                    r"(?:\bno|\bnot|\bcannot|\bcan't|\bnever|不|不能|无法|不会|并非)\s*$",
                    preceding,
                    re.IGNORECASE,
                )
                is None
            ):
                raise ValueError("Assessment cannot guarantee admission")
        if any(ref not in allowed for item in citations for ref in item.source_refs):
            raise ValueError("Unknown source reference")
        return self
