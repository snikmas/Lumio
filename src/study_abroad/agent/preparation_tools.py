"""Model-callable preparation adapters over the shared domain operations."""

from collections.abc import Callable
from uuid import UUID

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from pydantic import BaseModel, ConfigDict, model_validator

from study_abroad.agent.contracts import JsonObject, runtime_context
from study_abroad.agent.tool_support import make_tool
from study_abroad.application import preparation
from study_abroad.application.errors import (
    ApplicationStorageError,
    DraftConflict,
    WorkflowConflict,
)
from study_abroad.application.ports import ApplicationRepository, ProgrammeSource
from study_abroad.application.preparation_contracts import (
    InspectionCoverage,
    InspectProgrammeRequest,
)
from study_abroad.application.preparation_inspection import prepare_programme
from study_abroad.application.programme_inspection import (
    LiveProgrammeInspectionService,
)
from study_abroad.domain.models import ApplicationDraft
from study_abroad.domain.workflow import TargetResolution


class ToolArguments(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True, strict=True)


class InspectProgrammeArguments(InspectProgrammeRequest):
    """Use the same inspection schema for direct callers and the model tool."""


class DraftArguments(ToolArguments):
    draft: ApplicationDraft


class SaveApplicationDraft(ApplicationDraft):
    """Saving needs the explicit identity allocated during inspection/preview."""

    draft_id: UUID

    @model_validator(mode="before")
    @classmethod
    def accept_domain_draft(cls, value: object) -> object:
        return value.model_dump() if isinstance(value, ApplicationDraft) else value


class SaveDraftArguments(ToolArguments):
    draft: SaveApplicationDraft


def build_preparation_tools(
    *,
    repository: ApplicationRepository,
    source_adapter: ProgrammeSource | None = None,
    inspection_service: LiveProgrammeInspectionService | None = None,
    save_handler: Callable[[ApplicationDraft], UUID | TargetResolution] | None = None,
) -> list[BaseTool]:
    """Bind storage/source dependencies outside the model-visible schemas."""
    if source_adapter is None and inspection_service is None:
        raise ValueError("Inspection needs an explicitly selected source service.")

    def inspect_programme(
        config: RunnableConfig,
        source_url: str | None = None,
        intake: str | None = None,
        refresh: bool = False,
        allow_provisional: bool = False,
        application_id: UUID | None = None,
    ) -> JsonObject:
        selected = runtime_context(config).get("selected_application_id")
        return prepare_programme(
            {
                "source_url": source_url,
                "intake": intake,
                "refresh": refresh,
                "allow_provisional": allow_provisional,
                "application_id": application_id,
            },
            repository=repository,
            source_adapter=source_adapter,
            inspection_service=inspection_service,
            selected_application_id=selected,
        ).model_dump(mode="json")

    def preview_preparation(draft: ApplicationDraft) -> JsonObject:
        validated = preparation.preview_preparation(draft)
        return {
            "ok": True,
            "data": {
                "draft": validated.model_dump(mode="json"),
                "saved": False,
                "coverage": InspectionCoverage(scope="draft_validation_only").model_dump(
                    mode="json"
                ),
            },
        }

    def save_application(draft: ApplicationDraft) -> JsonObject:
        try:
            application_id = (
                save_handler(draft)
                if save_handler is not None
                else preparation.save_application(draft, repository=repository)
            )
        except ApplicationStorageError:
            return _failure("application_storage_error", "Application could not be saved.")
        except DraftConflict:
            return _failure("draft_conflict", "This draft ID already has different saved content.")
        except WorkflowConflict:
            return _failure(
                "target_choice_conflict", "Reload and explicitly select the saved target."
            )
        if isinstance(application_id, TargetResolution):
            if application_id.state == "resolved":
                return {
                    "ok": True,
                    "data": {
                        "application_id": str(application_id.application_id),
                        "resolution_id": str(application_id.resolution_id),
                        "saved": True,
                        "reused_confirmed_choice": True,
                        "new_draft_saved": False,
                        "message": "Reused the confirmed target choice; no new draft was merged.",
                    },
                }
            commands = [
                f"/choose {application_id.resolution_id} resume {match.application_id}"
                for match in application_id.matches
            ]
            return {
                "ok": False,
                "data": {"saved": False},
                "error": {
                    "code": "target_choice_required",
                    "message": application_id.question
                    + " The applicant can choose: "
                    + "; ".join(commands)
                    + ". A mistaken provisional identity needs an explicit "
                    "correct_provisional choice; a genuinely different target "
                    "needs a separate record.",
                    "resolution_id": str(application_id.resolution_id),
                    "matches": [m.model_dump(mode="json") for m in application_id.matches],
                },
            }
        return {
            "ok": True,
            "data": {
                "application_id": str(application_id),
                "draft_id": str(draft.draft_id),
                "saved": True,
            },
        }

    return [
        make_tool(
            name="inspect_programme",
            description=(
                "Inspect an explicit programme URL and intake; missing scope asks for "
                "clarification. "
                "Use allow_provisional=true only after explicit applicant uncertainty. "
                "Use application_id only for an explicitly requested saved-scope recheck. "
                "Return an unsaved "
                "sourced draft. Fixture mode never fetches the web. Live mode can reuse "
                "fresh evidence; use refresh=true for preparation/review rechecks."
                " Live source review returns separate scoped fee, potential funding and "
                "eligibility-criteria assessments in provenance.assessment. Applicant fulfilment "
                "is unknown; this is not a complete funding search. Empty fee/scholarship "
                "fields do not show those details are absent from sources."
            ),
            args_schema=InspectProgrammeArguments,
            func=inspect_programme,
        ),
        make_tool(
            name="preview_preparation",
            description=(
                "Validate a preparation draft without saving or web research. Preserve its "
                "draft ID; structural validation does not prove source truth or readiness."
                " Validation does not assess fees, funding or applicant eligibility; "
                "follow data.coverage and never infer source absence from empty fields."
            ),
            args_schema=DraftArguments,
            func=preview_preparation,
        ),
        make_tool(
            name="save_application",
            description=(
                "Save a validated draft durably without web research. Reuse the identical "
                "draft ID/content on retries; success follows a committed write. A possible "
                "saved target match requires an explicit applicant choice; never infer it."
            ),
            args_schema=SaveDraftArguments,
            func=save_application,
        ),
    ]


def _failure(code: str, message: str) -> JsonObject:
    return {"ok": False, "error": {"code": code, "message": message}}
