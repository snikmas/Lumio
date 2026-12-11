"""Selected-record portal read only; model arguments cannot choose records or authority."""

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from pydantic import BaseModel, ConfigDict

from study_abroad.agent.contracts import JsonObject, PortalReviewAccess, runtime_context
from study_abroad.agent.tool_support import make_tool
from study_abroad.application.portal_assistant import TOOL_NAME


class PortalReviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


def safe_portal_arguments(arguments: object) -> JsonObject:
    return {} if isinstance(arguments, dict) and not arguments else {"invalid_arguments": True}


def build_portal_tools(access: PortalReviewAccess) -> list[BaseTool]:
    def get_portal_review(config: RunnableConfig) -> tuple[JsonObject, JsonObject | None]:
        context = runtime_context(config)
        return access(
            selected_application_id=context.get("selected_application_id"),
            turn_application_id=context.get("portal_turn_application_id"),
            chat_id=context.get("thread_id"),
            expected_binding_revision=context.get("workflow_binding_revision"),
            permission_check=context.get("saved_preparation_permission_check"),
        )

    return [
        make_tool(
            name=TOOL_NAME,
            description=(
                "Read minimal saved portal preparation/review status for the conversation's "
                "selected application only. No arguments, facts, files, IDs or credentials. "
                "Returns status, not eligibility or institutional confirmation. Direct the "
                "applicant to the same app-local review controls; never approves, confirms, "
                "selects documents, registers, uploads or submits. Unavailable selection "
                "requires the direct controls."
            ),
            args_schema=PortalReviewInput,
            func=get_portal_review,
            response_format="content_and_artifact",
        )
    ]
