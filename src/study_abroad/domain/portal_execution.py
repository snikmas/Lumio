"""Exact-package execution records for an explicitly isolated synthetic portal contract."""

from typing import Literal
from uuid import UUID, uuid4

from pydantic import AwareDatetime, Field, JsonValue, field_validator

from study_abroad.domain.models import DomainModel

SYNTHETIC_DESTINATION: Literal["https://portal.synthetic.invalid"] = (
    "https://portal.synthetic.invalid"
)


class ExecutionOriginal(DomainModel):
    document_id: UUID
    version: int = Field(ge=1, strict=True)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    filename: str
    slot: str


class ExecutionPlan(DomainModel):
    operation_id: UUID = Field(default_factory=uuid4)
    package_id: UUID
    package_digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    destination: Literal["https://portal.synthetic.invalid"] = SYNTHETIC_DESTINATION
    contract: Literal["synthetic-admissions-v1"] = "synthetic-admissions-v1"
    fields: dict[str, str]
    documents: list[ExecutionOriginal]
    human_steps: list[str] = Field(
        default_factory=lambda: ["authentication", "declarations_signature"]
    )
    provenance: Literal["synthetic_execution"] = "synthetic_execution"
    digest: str = ""


class ExecutionReceipt(DomainModel):
    operation_id: UUID
    plan_digest: str = Field(pattern=r"^[a-f0-9]{64}$")
    destination: Literal["https://portal.synthetic.invalid"] = SYNTHETIC_DESTINATION
    status: Literal["draft", "not_received", "received", "unknown"]
    receipt_id: str | None = Field(default=None, min_length=1, max_length=160)
    institution_confirmed: Literal[False] = False


class PortalExecution(DomainModel):
    plan: ExecutionPlan
    revision: int = 1
    state: Literal[
        "review",
        "authorized",
        "preparing",
        "preparation_unknown",
        "human_pause",
        "approved",
        "dispatching",
        "outcome_unknown",
        "received",
        "not_received",
        "revoked",
    ] = "review"
    preparation_authorized_at: AwareDatetime | None = None
    approved_at: AwareDatetime | None = None
    approval_expires_at: AwareDatetime | None = None
    approval_consumed_at: AwareDatetime | None = None
    receipt: ExecutionReceipt | None = None


class ExecutionCommand(DomainModel):
    action_id: UUID
    handoff_id: UUID
    action: Literal[
        "create",
        "authorize_preparation",
        "prepare",
        "approve_dispatch",
        "dispatch",
        "reconcile",
        "revoke",
    ]
    expected_revision: int = Field(ge=0, strict=True)
    plan_digest: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    confirmed_exact_package: bool = Field(default=False, strict=True)
    human_steps_completed: bool = Field(default=False, strict=True)

    @field_validator("confirmed_exact_package", "human_steps_completed", mode="before")
    @classmethod
    def strict_confirmation(cls, value: JsonValue) -> bool:
        if not isinstance(value, bool):
            raise ValueError("Explicit boolean confirmation is required.")
        return value
