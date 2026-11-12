"""Validated, client-independent programme preparation boundary."""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, HttpUrl, StrictBool

from study_abroad.domain.models import ApplicationDraft, NonEmptyText, SourceMode


class ContractModel(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class InspectProgrammeRequest(ContractModel):
    source_url: HttpUrl | None = None
    intake: NonEmptyText | None = None
    refresh: StrictBool = False
    allow_provisional: StrictBool = False
    application_id: UUID | None = None


class PreparationProvenance(ContractModel):
    mode: SourceMode
    reused: StrictBool = False
    requested_intake: NonEmptyText | None = None
    checked_at: AwareDatetime | None = None
    warnings: list[NonEmptyText] = Field(default_factory=list)
    requirements_exhaustive: Literal[False] = False
    validation_limit: NonEmptyText = "Provenance and structure checks do not prove semantic truth."


class PreparationContext(ContractModel):
    application_id: UUID | None = None
    selected_application_id: UUID | None = None
    source_url: HttpUrl
    requested_intake: NonEmptyText | None = None
    source_established_intake: NonEmptyText | None = None
    provisional: StrictBool


class PreparationError(ContractModel):
    code: NonEmptyText
    message: NonEmptyText
    previous_evidence_available: StrictBool | None = None
    cached_evidence_stale: StrictBool | None = None


class PreparationPreviewData(ContractModel):
    draft: ApplicationDraft
    provenance: PreparationProvenance
    saved: Literal[False] = False
    context: PreparationContext


class PreparationPreview(ContractModel):
    kind: Literal["preview"] = "preview"
    ok: Literal[True] = True
    data: PreparationPreviewData
    error: None = None


class PreparationClarificationData(ContractModel):
    reason: Literal["missing_scope", "scope_conflict"] = "missing_scope"
    fields: list[Literal["source_url", "intake", "application_id"]] = Field(min_length=1)
    question: NonEmptyText
    application_id: UUID | None = None
    selected_application_id: UUID | None = None


class PreparationClarification(ContractModel):
    kind: Literal["clarification"] = "clarification"
    ok: Literal[False] = False
    data: PreparationClarificationData
    error: PreparationError


class PreparationFailure(ContractModel):
    kind: Literal["failure"] = "failure"
    ok: Literal[False] = False
    data: None = None
    error: PreparationError


PreparationResult = Annotated[
    PreparationPreview | PreparationClarification | PreparationFailure,
    Field(discriminator="kind"),
]
