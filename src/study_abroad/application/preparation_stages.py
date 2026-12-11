"""Bounded durable research boundaries, separate from application milestones."""

from __future__ import annotations

import hashlib
import json
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import Field, model_validator

from study_abroad.application.preparation_contracts import ContractModel
from study_abroad.domain.json_data import JsonObject

STAGES: tuple[StageName, ...] = (
    "resolve_target",
    "gather_sources",
    "extract_requirements",
    "validate_evidence",
    "present_preview",
)
StageName = Literal[
    "resolve_target",
    "gather_sources",
    "extract_requirements",
    "validate_evidence",
    "present_preview",
]


def content_hash(payload: JsonObject) -> str:
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


class StageArtifact(ContractModel):
    artifact_id: UUID
    chat_id: UUID
    workflow_id: UUID
    generation: Annotated[int, Field(strict=True, ge=1)]
    stage: StageName
    schema_version: Literal[1] = 1
    policy: Annotated[str, Field(min_length=1, max_length=500)]
    input_ref: UUID | None = None
    status: Literal["running", "done", "failed", "stopped"]
    payload: JsonObject | None = None
    digest: str | None = None
    error_code: Annotated[str, Field(min_length=1, max_length=120)] | None = None

    @model_validator(mode="after")
    def bounded_content(self) -> Self:
        if self.status == "done":
            if self.payload is None or self.digest != content_hash(self.payload):
                raise ValueError("Committed stage content is missing or corrupt.")
        elif self.payload is not None or self.digest is not None:
            raise ValueError("Uncommitted stage cannot advertise a result.")
        if len(json.dumps(self.payload, ensure_ascii=False).encode("utf-8")) > 4_000_000:
            raise ValueError("Stage artifact exceeds its content bound.")
        return self


class PreparationProgress(ContractModel):
    workflow_id: UUID
    generation: int
    research_job_id: UUID | None = None
    current_stage: StageName | None = None
    last_committed_stage: StageName | None = None
    execution_state: Literal[
        "legacy",
        "queued",
        "running",
        "preserved",
        "failed",
        "interrupted",
        "stopped",
        "preview_ready",
    ]
    artifact_refs: dict[StageName, UUID] = Field(default_factory=dict)
    error_code: str | None = None
    allowed_actions: list[str] = Field(default_factory=list)
    source_pages: int = 0
    checked_at: str | None = None
    stale: bool = False
    search_integration: str = "none"
    search_attempted: bool = False
    search_outcome: str = "disabled"
    search_candidates: int = 0
    search_fetched_pages: int = 0


def stage_payload(artifact: StageArtifact) -> JsonObject:
    assert artifact.payload is not None
    return artifact.payload
