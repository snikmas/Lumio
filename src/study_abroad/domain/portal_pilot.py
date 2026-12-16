"""Local preparation records. None of these states establish institutional acceptance."""

from typing import Literal
from uuid import UUID, uuid4

from pydantic import AwareDatetime, Field

from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import DomainModel
from study_abroad.domain.portal_execution import PortalExecution
from study_abroad.domain.workflow import ConfirmedFact

FactKey = Literal[
    "legal_name",
    "email",
    "registration_email",
    "passport_number",
    "nationality",
    "date_of_birth",
    "current_qualification",
    "graduation_date",
]
DocumentSlot = Literal[
    "passport",
    "degrees",
    "transcripts",
    "language",
    "study_plan",
    "recommendations",
    "medical",
    "noncriminal",
    "china_study",
    "supervisor",
    "achievements",
]
HumanStep = Literal[
    "registration",
    "authentication",
    "verification",
    "form_entry",
    "upload",
    "fee",
    "declarations_signature",
    "submission",
]


class SelectedOriginal(DomainModel):
    document_id: UUID
    version: int = Field(ge=1, strict=True)


class PortalPreparation(DomainModel):
    application_id: UUID
    route_id: str
    actor: str
    revision: int = 1
    content_revision: int = 1
    sources_reviewed_at: AwareDatetime | None = None
    linked_admission_id: UUID | None = None
    instruction_language: Literal["Chinese", "English"]
    registration_mode: Literal["first_time", "existing_student"] | None = None
    fact_keys: list[FactKey] = Field(default_factory=list)
    studying_in_china: bool | None = None
    documents: dict[DocumentSlot, list[SelectedOriginal]] = Field(default_factory=dict)
    package_id: UUID | None = None
    approval_id: UUID | None = None
    handoff_id: UUID | None = None


class PackageOriginal(DomainModel):
    document_id: UUID
    version: int
    sha256: str
    filename: str
    slot: DocumentSlot


class PortalPackage(DomainModel):
    package_id: UUID = Field(default_factory=uuid4)
    application_id: UUID
    application_version: int
    preparation_revision: int
    actor: str
    created_at: AwareDatetime
    expires_at: AwareDatetime
    # A JSON snapshot of the current application's exact scope, never other applications.
    scope: JsonObject
    destination: str
    instruction_language: str
    facts: list[ConfirmedFact]
    documents: list[PackageOriginal]
    studying_in_china: bool
    warnings: list[str]
    conflict_digest: str
    sources: list[JsonObject]
    human_steps: list[JsonObject]
    purpose: Literal["local_preparation_handoff"] = "local_preparation_handoff"
    digest: str = ""


class HumanProgress(DomainModel):
    step: HumanStep
    state: Literal["waiting", "user_reported", "outcome_unknown"]
    recorded_at: AwareDatetime
    actor: str
    provenance: Literal["applicant_report"] = "applicant_report"


class StepReconciliation(DomainModel):
    result: Literal["not_sent", "reported_complete"]
    recorded_at: AwareDatetime
    actor: str


class PortalHandoff(DomainModel):
    handoff_id: UUID
    application_id: UUID
    package_id: UUID
    approval_id: UUID
    actor: str
    created_at: AwareDatetime
    number: int
    version: int = 1
    progress: dict[HumanStep, HumanProgress] = Field(default_factory=dict)
    reconciliations: dict[HumanStep, StepReconciliation] = Field(default_factory=dict)
    institution_confirmed: Literal[False] = False
    execution: PortalExecution | None = None


class PortalAction(DomainModel):
    application_id: UUID
    actor: str
    created_at: AwareDatetime
    operation: str
    request_digest: str
    result: JsonObject
