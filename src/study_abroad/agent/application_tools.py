"""Read-only tools over authoritative saved application operations."""

from collections.abc import Callable
from typing import NotRequired, TypedDict
from uuid import UUID

from langchain_core.tools import BaseTool
from pydantic import BaseModel, ConfigDict, Field

from study_abroad.agent.contracts import JsonObject, ReviewReader
from study_abroad.agent.tool_support import make_tool
from study_abroad.application import preparation
from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    WorkflowConflict,
)
from study_abroad.application.ports import ApplicationRepository
from study_abroad.domain.academic_display import academic_names
from study_abroad.domain.json_data import json_object
from study_abroad.domain.models import Application, ApplicationStatus


class ApplicationSummary(TypedDict):
    application_id: str
    version: int
    target: JsonObject
    institution_zh: str | None
    programme_zh: str | None
    application_kind: str
    preparation_state: str
    next_action: JsonObject
    source_modes: list[str]
    updated_at: str
    blockers: NotRequired[list[str]]
    unknowns: NotRequired[list[str]]
    stage: NotRequired[str]


class ApplicationIdInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    application_id: UUID = Field(description="Identifier of an existing saved application.")


class ListApplicationsInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    limit: int = Field(default=20, ge=1, le=100, strict=True)
    offset: int = Field(default=0, ge=0, strict=True)


def _failure(code: str, message: str) -> JsonObject:
    return json_object({"ok": False, "error": {"code": code, "message": message}})


def _summary(
    application: Application, status: ApplicationStatus | None = None
) -> ApplicationSummary:
    draft = application.draft
    summary: ApplicationSummary = {
        "application_id": str(application.application_id),
        "version": application.version,
        "target": draft.target.model_dump(mode="json"),
        "institution_zh": academic_names().get(draft.target.institution or ""),
        "programme_zh": academic_names().get(draft.target.programme or ""),
        "application_kind": draft.application_kind,
        "preparation_state": draft.preparation_state.value,
        "next_action": draft.next_action.model_dump(mode="json"),
        "source_modes": sorted({item.mode.value for item in draft.evidence}),
        "updated_at": application.updated_at.isoformat(),
    }
    if status is not None:
        summary["next_action"] = status.next_action.model_dump(mode="json")
        summary["blockers"] = status.blockers
        summary["unknowns"] = status.unknowns
        if journey := getattr(status, "journey", None):
            summary["stage"] = journey.stage
    return summary


def build_application_tools(
    *,
    repository: ApplicationRepository,
    status_reader: Callable[[UUID], ApplicationStatus] | None = None,
    review_reader: ReviewReader | None = None,
) -> list[BaseTool]:
    """Bind trusted storage once; model inputs cannot choose a workspace or repository.

    Listing bounds the tool response, but the current repository still loads all
    applications before slicing. This is not database-level pagination.
    """

    def current_status(application: Application) -> ApplicationStatus | None:
        if status_reader is None:
            return None
        status = status_reader(application.application_id)
        if (status.application_id, status.version) != (
            application.application_id,
            application.version,
        ):
            raise WorkflowConflict("Application changed while loading its current status.")
        return status

    def get_application(application_id: UUID) -> JsonObject:
        try:
            application = preparation.get_application(application_id, repository=repository)
            status = current_status(application)
            reviews = review_reader(application_id, application.version) if review_reader else []
        except ApplicationNotFound:
            return _failure("application_not_found", "The saved application was not found.")
        except ApplicationStorageError:
            return _failure("application_storage_error", "Could not load the saved application.")
        except WorkflowConflict:
            return _failure("application_conflict", "Application changed; reload its saved status.")
        data = application.model_dump(mode="json")
        if reviews:
            data["manual_reviews"] = reviews
        if status is not None:
            data["status"] = preparation.application_status_view(status)
        return json_object({"ok": True, "data": data})

    def list_applications(limit: int = 20, offset: int = 0) -> JsonObject:
        try:
            applications = preparation.list_applications(repository=repository)
            selected = applications[offset : offset + limit]
            summaries = [
                _summary(application, current_status(application)) for application in selected
            ]
        except ApplicationStorageError:
            return _failure("application_storage_error", "Could not list saved applications.")
        except ApplicationNotFound:
            return _failure("application_not_found", "A listed saved application was not found.")
        except WorkflowConflict:
            return _failure("application_conflict", "Application changed; reload its saved status.")
        next_offset = offset + len(selected)
        truncated = next_offset < len(applications)
        return json_object(
            {
                "ok": True,
                "data": {
                    "applications": summaries,
                    "total_count": len(applications),
                    "returned_count": len(selected),
                    "offset": offset,
                    "limit": limit,
                    "truncated": truncated,
                    "next_offset": next_offset if truncated else None,
                },
            }
        )

    def get_application_status(application_id: UUID) -> JsonObject:
        try:
            status = (
                status_reader(application_id)
                if status_reader is not None
                else preparation.get_application_status(application_id, repository=repository)
            )
        except ApplicationNotFound:
            return _failure("application_not_found", "The saved application was not found.")
        except ApplicationStorageError:
            return _failure("application_storage_error", "Could not load saved preparation status.")
        return json_object({"ok": True, "data": status.model_dump(mode="json")})

    return [
        make_tool(
            name="get_application",
            description=(
                "Load the authoritative saved application by ID, including stored requirements, "
                "evidence and source labels. Current status.next_action and status.blockers, when "
                "provided, take precedence over the draft's original suggestion. "
                "Use status.journey to report saved stage and submission provenance. "
                "Does not research, refresh, or create "
                "a record; missing records and storage failures are errors."
            ),
            args_schema=ApplicationIdInput,
            func=get_application,
        ),
        make_tool(
            name="list_applications",
            description=(
                "List compact saved application summaries in stable creation order. Returns "
                "bounded results with counts, truncation and next_offset; default limit 20, "
                "maximum 100. The repository currently loads all records before slicing. "
                "Does not research or infer live admission outcomes."
            ),
            args_schema=ListApplicationsInput,
            func=list_applications,
        ),
        make_tool(
            name="get_application_status",
            description=(
                "Summarize saved journey stage, recorded submission, follow-up, result, "
                "preparation evidence and next action for a saved application ID. "
                "It does not check live admissions portals or refresh sources."
            ),
            args_schema=ApplicationIdInput,
            func=get_application_status,
        ),
    ]
