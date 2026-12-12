"""Validated portal requests, projections, and package integrity policy."""

from __future__ import annotations

import hashlib
import json
from typing import Literal, NotRequired, Self, TypedDict
from uuid import UUID

from pydantic import Field, JsonValue, field_validator, model_validator

from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import DomainModel
from study_abroad.domain.portal_pilot import (
    DocumentSlot,
    FactKey,
    HumanStep,
    PortalPackage,
    SelectedOriginal,
)
from study_abroad.domain.workflow import (
    AwardPhase,
)


class PortalReceipt(TypedDict):
    application_id: str
    revision: int


class PendingStep(TypedDict):
    handoff_id: str
    step: HumanStep


class PortalView(TypedDict):
    available: bool
    reason: str | None
    route: NotRequired[JsonObject]
    record: NotRequired[JsonObject]
    application_version: NotRequired[int]
    scope: NotRequired[JsonObject]
    lifecycle: NotRequired[JsonObject]
    package: NotRequired[JsonObject | None]
    package_current: NotRequired[bool]
    approval: NotRequired[JsonObject | None]
    handoffs: NotRequired[list[JsonObject]]
    pending_steps: NotRequired[list[PendingStep]]
    review_issues: NotRequired[list[str]]
    warnings: NotRequired[list[str]]
    confirmed_application_facts: NotRequired[dict[str, JsonObject]]
    fact_conflicts: NotRequired[dict[str, list[str]]]
    linked_application_facts: NotRequired[dict[str, JsonObject]]


class ApplicantInput(DomainModel):
    @field_validator(
        "confirmed_exact_route",
        "confirmed_facts",
        "confirmed_sources",
        "checked_official_records",
        mode="before",
        check_fields=False,
    )
    @classmethod
    def explicit_confirmation(cls, value: JsonValue) -> Literal[True]:
        if value is not True:
            raise ValueError("Explicit applicant confirmation is required.")
        return value


class StartPreparation(ApplicantInput):
    action_id: UUID
    application_kind: Literal["admission", "scholarship"]
    instruction_language: Literal["Chinese", "English"]
    linked_admission_id: UUID | None = None
    confirmed_exact_route: Literal[True]
    resume_existing: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def linked_award(self) -> Self:
        if (self.application_kind == "scholarship") != (self.linked_admission_id is not None):
            raise ValueError("A linked award needs its admission; admission cannot link itself.")
        return self


class SavePreparation(ApplicantInput):
    action: Literal["save"]
    action_id: UUID
    expected_revision: int = Field(ge=1, strict=True)
    expected_application_version: int = Field(ge=1, strict=True)
    facts: dict[FactKey, str] = Field(max_length=8)
    confirmed_facts: Literal[True]
    confirmed_sources: Literal[True]
    studying_in_china: bool = Field(strict=True)
    registration_mode: Literal["first_time", "existing_student"]
    documents: dict[DocumentSlot, list[SelectedOriginal]]
    award_phase: AwardPhase

    @model_validator(mode="after")
    def bounded_values(self) -> Self:
        if any(not v.strip() or len(v) > 300 for v in self.facts.values()):
            raise ValueError("Enter bounded confirmed reference facts only.")
        if any(len(v) > 30 for v in self.documents.values()):
            raise ValueError("Select at most 30 originals per requirement.")
        return self


class ReviewAction(ApplicantInput):
    action: Literal["freeze", "approve", "revoke", "handoff"]
    action_id: UUID
    expected_revision: int = Field(ge=1, strict=True)
    expected_application_version: int = Field(ge=1, strict=True)
    package_id: UUID | None = None
    package_digest: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    approval_id: UUID | None = None

    @model_validator(mode="after")
    def exact_operation(self) -> Self:
        if self.action == "freeze":
            valid = (
                self.package_id is None and self.package_digest is None and self.approval_id is None
            )
        else:
            valid = self.package_id is not None and self.package_digest is not None
            valid = valid and (
                (self.action in {"revoke", "handoff"}) == (self.approval_id is not None)
            )
        if not valid:
            raise ValueError("Identify the exact reviewed operation.")
        return self


class ProgressAction(ApplicantInput):
    action: Literal["report"]
    action_id: UUID
    handoff_id: UUID
    expected_handoff_version: int = Field(ge=1, strict=True)
    step: HumanStep
    state: Literal["waiting", "user_reported", "outcome_unknown"]


class ReconcileAction(ApplicantInput):
    action: Literal["reconcile"]
    action_id: UUID
    handoff_id: UUID
    expected_handoff_version: int = Field(ge=1, strict=True)
    step: HumanStep
    result: Literal["not_sent", "reported_complete"]
    checked_official_records: Literal[True]


class AwardPhaseAction(ApplicantInput):
    action: Literal["award_phase"]
    action_id: UUID
    expected_revision: int = Field(ge=1, strict=True)
    expected_application_version: int = Field(ge=1, strict=True)
    phase: AwardPhase
    confirmed_facts: Literal[True]


PortalCommand = SavePreparation | ReviewAction | ProgressAction | ReconcileAction | AwardPhaseAction


def digest(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def package_digest(package: PortalPackage) -> str:
    return digest(package.model_dump(mode="json", exclude={"digest"}))
