"""Project retained evidence from trusted tool results in the current turn."""

from collections.abc import Iterator, Sequence
from uuid import UUID

from langchain_core.messages import BaseMessage, HumanMessage, ToolMessage
from pydantic import BaseModel, Field, HttpUrl, ValidationError

from study_abroad.agent.message_content import message_text
from study_abroad.application.inspection_assessment import InspectionAssessment
from study_abroad.application.support_views import ChatExploreFilters
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import SourceEvidence, SourceMode


class CitationRequirement(BaseModel):
    evidence_ids: list[str] = Field(default_factory=list)


class CitationCatalogue(BaseModel):
    requirements: list[CitationRequirement] = Field(default_factory=list)


class CitationTarget(BaseModel):
    institution: str | None = None
    programme: str | None = None
    intake: str | None = None


class CitationRecord(BaseModel):
    """Only citation-bearing fields; each evidence item is validated independently."""

    opportunity_id: str | None = None
    name: str | None = None
    target: CitationTarget = Field(default_factory=CitationTarget)
    requirements: list[CitationRequirement] = Field(default_factory=list)
    catalogue: CitationCatalogue | None = None
    evidence: list[JsonObject] = Field(default_factory=list)
    mode: str | None = None


class DraftContainer(BaseModel):
    draft: CitationRecord | None = None


class EvidenceEntry(BaseModel):
    record: CitationRecord


class AnswerSource(BaseModel):
    evidence_id: UUID
    opportunity_id: str | None = None
    title: str
    url: HttpUrl
    excerpt: str
    checked_at: str
    applicability: str
    intake: str | None = None
    provenance: str


class EvidenceData(DraftContainer):
    record: CitationRecord | None = None
    assessment: InspectionAssessment | None = None
    answer_sources: list[AnswerSource] = Field(default_factory=list)
    entries: list[EvidenceEntry] = Field(default_factory=list)
    preview: DraftContainer | None = None
    application: DraftContainer | None = None


class DirectoryAnswerData(BaseModel):
    answer_sources: list[AnswerSource] = Field(default_factory=list)
    explore_filters: ChatExploreFilters | None = None


class DirectoryAnswerResult(BaseModel):
    ok: bool
    data: DirectoryAnswerData | None = None


class EvidenceResult(BaseModel):
    ok: bool
    data: EvidenceData | None = None


def answer_citations(messages: Sequence[BaseMessage]) -> list[JsonObject]:
    current: list[ToolMessage] = []
    for message in reversed(messages):
        if isinstance(message, HumanMessage):
            break
        if isinstance(message, ToolMessage):
            current.append(message)
    citations: dict[tuple[str | None, str], JsonObject] = {}
    for message in reversed(current):
        if message.name in {"explore_catalogue", "get_directory_detail"}:
            result = DirectoryAnswerResult.model_validate_json(message_text(message))
            if result.ok and result.data:
                for directory_source in result.data.answer_sources:
                    citation = directory_source.model_dump(mode="json")
                    citations[None, str(directory_source.evidence_id)] = citation
        for record in _evidence_records(message):
            target = record.target
            requirements = (
                record.catalogue.requirements if record.catalogue else record.requirements
            )
            requirement_sources = {
                identifier for item in requirements for identifier in item.evidence_ids
            }
            sources = sorted(
                record.evidence,
                key=lambda source: source.get("evidence_id") not in requirement_sources,
            )
            for source in sources:
                try:
                    evidence = SourceEvidence.model_validate(source)
                except ValidationError:
                    continue
                identifier = str(evidence.evidence_id)
                opportunity_id = record.opportunity_id
                citations[opportunity_id, identifier] = {
                    "evidence_id": identifier,
                    "opportunity_id": opportunity_id,
                    "title": record.name
                    or target.programme
                    or target.institution
                    or "Programme evidence",
                    "url": str(evidence.url),
                    "excerpt": evidence.excerpt,
                    "checked_at": evidence.checked_at.isoformat(),
                    "applicability": evidence.applicable_scope,
                    "intake": target.intake,
                    **_manual_attribution(evidence),
                    "provenance": (
                        "maintained"
                        if opportunity_id
                        and record.mode == "maintained"
                        and evidence.mode == SourceMode.LIVE
                        else evidence.mode.value
                    ),
                }
    return list(citations.values())


def _manual_attribution(evidence: SourceEvidence) -> dict[str, str]:
    if evidence.mode != SourceMode.MANUAL:
        return {}
    method = "unspecified"
    parts = evidence.source_version.split(":")
    if len(parts) == 3 and parts[0] == "operator-review":
        try:
            UUID(parts[1])
        except ValueError:
            pass
        else:
            method = {"human": "human_checked", "ai_assisted_operator": "ai_assisted"}.get(
                parts[2], "unspecified"
            )
    return {"source_version": evidence.source_version, "review_method": method}


def _evidence_records(message: ToolMessage) -> Iterator[CitationRecord]:
    if message.name not in {
        "get_catalogue_detail",
        "get_application",
        "compare_catalogue",
        "inspect_programme",
        "preview_preparation",
        "preparation_workflow",
        "research_job",
        "check_applicant_eligibility",
    }:
        return
    result = EvidenceResult.model_validate_json(message_text(message))
    if not result.ok or result.data is None:
        return
    data = result.data
    if message.name == "check_applicant_eligibility":
        if data.assessment is not None:
            identifiers = {
                identifier
                for check in data.assessment.eligibility_checks
                for identifier in check.evidence_ids
            }
            yield CitationRecord(
                name="Eligibility criteria",
                requirements=[CitationRequirement(evidence_ids=[str(key) for key in identifiers])],
                evidence=[
                    source.model_dump(mode="json")
                    for source in data.assessment.sources
                    if source.evidence_id in identifiers
                ],
            )
    elif message.name == "get_catalogue_detail":
        if data.record is not None:
            yield data.record
    elif message.name == "compare_catalogue":
        yield from (entry.record for entry in data.entries)
    else:
        draft = (
            data.draft
            or (data.preview.draft if data.preview else None)
            or (data.application.draft if data.application else None)
        )
        if draft is not None:
            yield draft
