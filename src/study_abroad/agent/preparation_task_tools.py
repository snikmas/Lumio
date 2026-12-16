"""Narrow chat adapters resolve durable tasks and drafts in trusted application code."""

from typing import Literal
from uuid import UUID

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from pydantic import Field, JsonValue

from study_abroad.agent.contracts import JsonObject, runtime_context
from study_abroad.agent.eligibility_tools import build_eligibility_tool
from study_abroad.agent.preparation_tools import ToolArguments
from study_abroad.agent.tool_support import make_tool
from study_abroad.application.preparation_contracts import (
    InspectProgrammeRequest,
    PreparationFailure,
)
from study_abroad.application.preparation_tasks import PreparationTasks, failure
from study_abroad.application.preparation_workflows import (
    PreparationControlRequest,
    StartPreparationRequest,
    control_arguments_error,
)
from study_abroad.domain.json_data import json_object


class ActiveDraftArguments(ToolArguments):
    # Compatibility for checkpointed B1 calls. This content never supplies the draft
    # to save: a mismatched old call is rejected, and current calls pass no draft.
    draft: JsonObject | None = None


class PreparationControlArguments(PreparationControlRequest):
    action: Literal[
        "list", "show", "activate", "answer", "retry", "revise", "continue", "refresh"
    ] = Field(
        description="list needs no other arguments; show accepts optional selector; activate "
        "requires selector. Only answer/retry/revise/continue/refresh use "
        "workflow_id and workflow_revision. See tool description for exact fields."
    )


def _invalid_control_arguments(_error: Exception) -> str:
    return PreparationFailure(error=control_arguments_error()).model_dump_json()


def build_preparation_task_tools(tasks: PreparationTasks) -> list[BaseTool]:
    def review_required(action: str) -> JsonObject:
        return json_object(
            failure(
                "preparation_review_required",
                f"Review the retained task in Universities & Programmes and use its explicit "
                f"{action.title()} control, or use /{action}-workflow in the terminal. "
                "If a research job owns this task, open that job's review controls.",
            )
        )

    def perform(config: RunnableConfig, action: str, arguments: JsonObject) -> JsonObject:
        context = runtime_context(config)
        chat_id = context.get("thread_id")
        if not chat_id or not context.get("preparation_action_id"):
            return json_object(
                failure(
                    "session_required", "Use preparation controls through the chat session service."
                )
            )
        return json_object(
            tasks.perform(
                chat_id,
                action,
                arguments,
                action_id=context["preparation_action_id"],
                expected_binding_revision=context.get("workflow_binding_revision"),
                selected_application_id=context.get("selected_application_id"),
                workflow_selection_required=context.get("workflow_selection_required", False),
            )
        )

    def inspect_programme(
        config: RunnableConfig,
        source_url: str | None = None,
        intake: str | None = None,
        refresh: bool = False,
        allow_provisional: bool = False,
        application_id: UUID | None = None,
        label: str | None = None,
    ) -> JsonObject:
        return perform(
            config,
            "start",
            StartPreparationRequest.model_validate(
                {
                    "source_url": source_url,
                    "intake": intake,
                    "refresh": refresh,
                    "allow_provisional": allow_provisional,
                    "application_id": application_id,
                    "label": label,
                }
            ).model_dump(mode="json"),
        )

    def active_action(
        config: RunnableConfig, action: str, draft: JsonObject | None = None
    ) -> JsonObject:
        context = runtime_context(config)
        summary = context.get("workflow_summary") or {}
        if draft is not None:
            chat_id = context.get("thread_id")
            if chat_id is None:
                return json_object(
                    failure("session_required", "Use preparation controls through a chat session.")
                )
            current = tasks.perform(chat_id, "show")
            if current.get("data", {}).get("draft") != draft:
                return json_object(
                    failure(
                        "legacy_pending_action",
                        (
                            "This checkpointed draft is not the active preview. Stop the old turn, "
                            "inspect the intended task and request saving explicitly again."
                        ),
                    )
                )
        return perform(
            config,
            action,
            {
                "workflow_id": summary.get("workflow_id"),
                "workflow_revision": summary.get("workflow_revision"),
            }
            if action == "save"
            else {},
        )

    def preview_preparation(config: RunnableConfig, draft: JsonObject | None = None) -> JsonObject:
        return active_action(config, "show", draft)

    def save_application(config: RunnableConfig, draft: JsonObject | None = None) -> JsonObject:
        command = runtime_context(config).get("fixture_preparation_command")
        if command not in {"save", "确认保存申请"}:
            return review_required("save")
        return active_action(config, "save", draft)

    def preparation_workflow(
        config: RunnableConfig, action: str, **kwargs: JsonValue
    ) -> JsonObject:
        if action in {"retry", "refresh"}:
            context = runtime_context(config)
            if context.get("fixture_preparation_command") != action:
                return review_required(action)
        values: JsonObject = {key: value for key, value in kwargs.items() if value is not None}
        if values.get("request") is not None:
            values["request"] = InspectProgrammeRequest.model_validate(
                values["request"]
            ).model_dump(mode="json")
        if values.get("workflow_id"):
            values["workflow_id"] = str(values["workflow_id"])
        return perform(config, action, values)

    return [
        build_eligibility_tool(tasks),
        make_tool(
            name="inspect_programme",
            args_schema=StartPreparationRequest,
            description=(
                "Legacy synchronous entry point; when research_job is available use its enqueue "
                "action for all new research and fresh saved rechecks instead. "
                "Start and activate a distinct durable preparation task. Missing "
                "URL/intake asks a question. Earlier tasks remain preserved. "
                "Independent scope never inherits selection; provisional exploration "
                "requires explicit uncertainty. Initial sourced requirements and partial "
                "fee/funding terms; "
                "For an unsaved fresh recheck of a saved application, pass its explicit "
                "application_id and refresh=true, including after its original task completed. "
                "This creates a research task, not a new application. Do not omit application_id "
                "to update an existing record. Only the applicant's direct Save control updates "
                "that record after applicant review. "
                "Follow provenance.assessment for separate fees, potential funding and eligibility "
                "criteria; personal fulfilment remains unknown. Empty fields do not establish "
                "source absence, and funding discovery remains incomplete."
            ),
            func=inspect_programme,
        ),
        make_tool(
            name="preview_preparation",
            args_schema=ActiveDraftArguments,
            description=(
                "Show the exact active retained preview/question or current saved "
                "application without research. Pass no draft. Follow provenance.coverage: "
                "unassessed fees/funding do not mean those details are absent from sources."
            ),
            func=preview_preparation,
        ),
        make_tool(
            name="save_application",
            args_schema=ActiveDraftArguments,
            description=(
                "Compatibility for exact offline fixture commands. In normal chat, "
                "direct the applicant to the retained task's Save control. "
                "The host resolves the active artifact and its versions."
            ),
            func=save_application,
        ),
        make_tool(
            name="preparation_workflow",
            args_schema=PreparationControlArguments,
            description=(
                'Action-specific arguments: list takes only {"action":"list"}. '
                "Research mutations here are only for old tasks without a research job. "
                "For a job-owned task, use research_job answer with exact job revisions and "
                "direct the applicant to the local review controls for retry or save. "
                "show takes action plus optional selector. To return to a retained task use "
                '{"action":"activate","selector":"EXACT_TASK_ID_OR_UNAMBIGUOUS_LABEL"}. '
                "Never pass workflow_id or revisions for list/show/activate. These actions "
                "do not research or save. Completed-task results include current status: use "
                "status.next_action and status.blockers for current advice. "
                "application.draft.next_action is the original stored suggestion. "
                "Ambiguous labels require the applicant to choose. "
                "Only answer/retry/revise/continue/refresh use the active workflow_id and "
                "workflow_revision. Answer additionally requires question_revision and answer; "
                "revise additionally requires request. Retry and refresh require direct "
                "applicant controls, except for exact offline fixture commands. Retry is "
                "limited to two additional attempts. Continue reuses committed work; refresh "
                "rechecks sources only for a permitted non-completed task and takes exactly "
                "action, workflow_id and workflow_revision, never request. Completed tasks "
                "cannot refresh/revise: for an unsaved recheck use research_job enqueue with "
                "request.application_id=result_application_id, request.refresh=true and the "
                "displayed application version. Only when research_job is unavailable use "
                "inspect_programme with application_id and refresh=true. This starts a research "
                "task without creating/saving an application. Direct Save applies the "
                "reviewed preview."
                " Retained/historical previews disclose provenance.coverage and any separate "
                "source assessment; unknown fees, funding or personal fulfilment stay unknown."
            ),
            func=preparation_workflow,
            validation_error_handler=_invalid_control_arguments,
        ),
    ]
