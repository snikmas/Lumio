"""Client-neutral browser/agent controls over the existing durable research queue."""

from typing import Literal, Self
from uuid import UUID

from pydantic import Field, model_validator

from study_abroad.application.preparation_contracts import ContractModel, InspectProgrammeRequest


class EnqueueResearch(ContractModel):
    request: InspectProgrammeRequest
    opportunity_id: UUID | None = None
    expected_application_version: int | None = Field(default=None, ge=1, strict=True)

    @model_validator(mode="after")
    def application_scope(self) -> Self:
        if (self.request.application_id is None) != (self.expected_application_version is None):
            raise ValueError("Saved-scope research requires the displayed application version.")
        return self


class ResearchJobControl(ContractModel):
    opportunity_id: UUID | None = None
    expected_application_version: int | None = Field(default=None, ge=1, strict=True)
    request: InspectProgrammeRequest | None = None
    action: Literal["enqueue", "list", "show", "cancel", "retry", "answer", "save"]
    job_id: UUID | None = None
    expected_attempt: int | None = Field(default=None, ge=1, le=3, strict=True)
    workflow_revision: int | None = Field(default=None, ge=1, strict=True)
    question_revision: int | None = Field(default=None, ge=1, strict=True)
    answer: str | None = Field(default=None, min_length=1, max_length=2000)
    result_ref: UUID | None = None

    @model_validator(mode="after")
    def application_scope(self) -> Self:
        if self.request and (
            (self.request.application_id is None) != (self.expected_application_version is None)
        ):
            raise ValueError("Saved-scope research requires its displayed version.")
        return self

    @model_validator(mode="after")
    def action_fields(self) -> Self:
        basic = {"job_id", "expected_attempt"}
        required = {
            "enqueue": {"request"},
            "list": set(),
            "show": {"job_id"},
            "cancel": basic,
            "retry": basic,
            "answer": basic | {"workflow_revision", "question_revision", "answer"},
            "save": basic | {"workflow_revision", "result_ref"},
        }[self.action]
        allowed = required | (
            {"opportunity_id", "expected_application_version"}
            if self.action == "enqueue"
            else set()
        )
        present = {
            key for key, value in self.model_dump().items() if key != "action" and value is not None
        }
        if not required <= present or not present <= allowed:
            raise ValueError("Supply exactly this research control's arguments.")
        return self
