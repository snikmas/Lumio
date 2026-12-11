"""Shared durable research controls; models cannot choose runtime configuration."""

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from pydantic import JsonValue

from study_abroad.agent.chat import ChatError
from study_abroad.agent.contracts import JsonObject, runtime_context
from study_abroad.agent.tool_support import make_tool
from study_abroad.application.browser import safe_failure
from study_abroad.application.browser_research_jobs import BrowserResearchJobs
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.research_job_contracts import ResearchJobControl
from study_abroad.application.sessions import ChatSessions
from study_abroad.domain.json_data import json_object


def build_research_job_tools(runtime: ChatSessions) -> list[BaseTool]:
    def research_job(config: RunnableConfig, action: str, **arguments: JsonValue) -> JsonObject:
        try:
            context = runtime_context(config)
            chat_id = context.get("thread_id")
            if not chat_id or not context.get("preparation_action_id"):
                raise ChatError("session_required", "Use research tools through a chat session.")
            permission = context.get("saved_preparation_permission_check")
            if not callable(permission):
                raise ChatError("session_required", "A current chat permission check is required.")
            permission()
            if action in {"save", "retry"}:
                raise ChatError(
                    "research_review_required",
                    "Open this research job and use its reviewed Save or Retry control.",
                )
            return json_object(
                BrowserResearchJobs(runtime).perform(
                    chat_id,
                    {
                        "action": action,
                        **{key: value for key, value in arguments.items() if value is not None},
                    },
                    action_id=None
                    if action in {"list", "show"}
                    else context["preparation_action_id"],
                    binding_revision=context.get("workflow_binding_revision"),
                )
            )
        except (ChatError, PreparationWorkflowError, ValueError) as error:
            return json_object(safe_failure(error))

    return [
        make_tool(
            name="research_job",
            args_schema=ResearchJobControl,
            func=research_job,
            description="Durable programme research queue. Use enqueue for NEW research; it "
            "returns queued, never an application save. request requires explicit source/intake or "
            "provisional choice; opportunity_id binds a catalogue programme. Saved rechecks "
            "also require expected_application_version. list/show read retained progress without "
            "research. job_id and expected_attempt are required for cancel and answer. "
            "Answer needs workflow_revision, question_revision and answer; it returns a "
            "new queued continuation job on the same workflow. For save or retry, show the exact "
            "job and direct the applicant to its local review controls. "
            "Preserve origin chat/model/policy, unknowns and coverage. Never auto-retry quota, "
            "balance or auth failures. Synchronous tools remain only for legacy tasks.",
        )
    ]
