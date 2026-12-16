"""Thin tools over shared saved-preparation access; no paths or caller claims."""

import re
from collections.abc import Callable
from typing import TYPE_CHECKING
from uuid import uuid4

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from pydantic import JsonValue

from study_abroad.agent.contracts import (
    JsonObject,
    RuntimeContext,
    SavedPreparationAccess,
    runtime_context,
)
from study_abroad.agent.tool_support import make_tool
from study_abroad.application.errors import ApplicationNotFound, RecordNotFound, WorkflowConflict
from study_abroad.application.local_changes import document_change
from study_abroad.application.saved_preparation import MUTATIONS, REQUESTS, AttachDocumentRequest
from study_abroad.domain.json_data import model_json

if TYPE_CHECKING:
    from study_abroad.application.browser import BrowserWorkspace

DESCRIPTIONS = {
    "list_application_documents": (
        "List bounded safe metadata for documents already associated with an exact application. "
        "No filenames, paths, contents, source refresh or changes."
    ),
    "get_document_metadata": (
        "Read safe metadata for an exact registered document and application. An unattached "
        "registered ID may be explicitly selected; documents belonging only to another "
        "application are inaccessible. No file contents or integrity certification."
    ),
    "attach_application_document": (
        "Associate an explicitly selected registered document ID with an exact saved application "
        "at its expected version. Propose a link for the applicant to review. Never writes. "
        "Association only: never "
        "confirms facts, suitability, requirement satisfaction, readiness or cloud processing."
    ),
    "refresh_saved_requirements": (
        "Returns a handoff to explicit direct controls for a saved-record recheck; never writes. "
        "The direct control refreshes the exact saved "
        "application at its expected version, retaining history and affected confirmations. "
        "This changes a saved record; preparation_workflow refresh instead produces an unsaved "
        "candidate. Failed refresh preserves accepted evidence. Never use this to bypass task "
        "recovery, retry limits, consent or source policy. Uncertain actions are not repeated."
    ),
}


def _proposal(
    workspace: "BrowserWorkspace",
    context: RuntimeContext,
    request: AttachDocumentRequest,
) -> JsonObject | None:
    from study_abroad.agent.chat import ChatError

    chat_id = context.get("thread_id")
    version = context.get("workflow_binding_revision")
    permission = context.get("saved_preparation_permission_check")
    selected = str(request.application_id)
    text = context.get("current_user_message", "").strip().casefold()
    if (
        not chat_id
        or version is None
        or not permission
        or selected != context.get("portal_turn_application_id")
        or selected != context.get("selected_application_id")
        or not re.match(
            r"^(?:(?:please|can you|could you|would you)\s+)*(?:attach|link|add)\b"
            r"|^(?:请帮我|请|帮我)?(?:关联|附上|添加|绑定)",
            text,
        )
        or re.search(r"\b(?:don't|don’t|do not|not|never|no changes?)\b|不要|别|不修改", text)
    ):
        return None
    permission()
    try:
        with workspace.workflow() as service, service.records.transaction(write=False) as tx:
            proposal = document_change(service, tx, chat_id, request, version)
    except (ApplicationNotFound, RecordNotFound, WorkflowConflict, ChatError):
        return None
    permission()
    return model_json(proposal)


type ToolResult = tuple[JsonObject, JsonObject | None]


def build_saved_preparation_tools(
    access: SavedPreparationAccess, workspace: "BrowserWorkspace | None" = None
) -> list[BaseTool]:
    def bind(operation: str) -> Callable[..., ToolResult]:
        def execute(config: RunnableConfig, **arguments: JsonValue) -> ToolResult:
            context = runtime_context(config)
            if operation in MUTATIONS and not context.get(
                "direct_saved_preparation_control", False
            ):
                application = str(arguments["application_id"])
                version = str(arguments["expected_application_version"])
                proposal = None
                if operation == "attach_application_document":
                    command = f"/attach-document {arguments['document_id']} {version} {application}"
                    if workspace:
                        proposal = _proposal(
                            workspace, context, AttachDocumentRequest.model_validate(arguments)
                        )
                else:
                    command = f"/refresh-saved {version} {application}"
                return {
                    "ok": False,
                    "error": {
                        "code": "saved_change_confirmation_required",
                        "message": (
                            f"No change was made to application {application} at version "
                            f"{version}. Review the exact document and target in the application's "
                            "document controls, or use the explicit terminal command: " + command
                        ),
                    },
                }, proposal
            chat_id = context.get("thread_id")
            return access(
                operation,
                arguments,
                action_id=context.get("preparation_action_id") or str(uuid4()),
                caller_scope=chat_id or "direct",
                selected_application_id=context.get("selected_application_id"),
                chat_id=chat_id,
                expected_binding_revision=context.get("workflow_binding_revision"),
                permission_check=context.get("saved_preparation_permission_check"),
            ), None

        return execute

    return [
        make_tool(
            name=name,
            description=DESCRIPTIONS[name],
            args_schema=schema,
            func=bind(name),
            response_format="content_and_artifact",
        )
        for name, schema in REQUESTS.items()
    ]
