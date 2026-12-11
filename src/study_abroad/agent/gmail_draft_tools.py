"""The agent can prepare local inquiries, never operate a mailbox or approve/send mail."""

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from pydantic import JsonValue

from study_abroad.agent.contracts import InquiryDraftAccess, JsonObject, runtime_context
from study_abroad.agent.tool_support import make_tool
from study_abroad.application.gmail_drafts import TOOL_NAME, InquiryDraftRequest


def build_gmail_draft_tools(access: InquiryDraftAccess) -> list[BaseTool]:
    def prepare(config: RunnableConfig, **arguments: JsonValue) -> JsonObject:
        context = runtime_context(config)
        return access(
            arguments,
            action_id=context.get("preparation_action_id"),
            chat_id=context.get("thread_id"),
            selected_application_id=context.get("selected_application_id"),
            expected_binding_revision=context.get("workflow_binding_revision"),
            permission_check=context.get("saved_preparation_permission_check"),
        )

    return [
        make_tool(
            name=TOOL_NAME,
            description=(
                "Prepare a local inquiry only on request for the exact selected saved application "
                "and current attached-document versions. Preserve unresolved questions. Use only "
                "consented chat text and safe document IDs/versions. Never read originals "
                "or stored mail. Drafting needs neither a connected account nor an active task. "
                "The applicant must open the inquiry panel, bind a verified sending account, "
                "review the recipient, message and files, then approve/send in direct controls. "
                "This tool cannot connect, read, authorize threads, approve, send, revoke or "
                "follow up. A saved draft is not approval."
            ),
            args_schema=InquiryDraftRequest,
            func=prepare,
        )
    ]
