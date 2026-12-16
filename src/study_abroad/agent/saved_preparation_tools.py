"""Thin tools over shared saved-preparation access; no paths or caller claims."""

from collections.abc import Callable
from uuid import uuid4

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from pydantic import JsonValue

from study_abroad.agent.contracts import JsonObject, SavedPreparationAccess, runtime_context
from study_abroad.agent.tool_support import make_tool
from study_abroad.application.saved_preparation import MUTATIONS, REQUESTS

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
        "at its expected version. Returns a handoff to explicit direct controls; never writes. "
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


def build_saved_preparation_tools(access: SavedPreparationAccess) -> list[BaseTool]:
    def bind(operation: str) -> Callable[..., JsonObject]:
        def execute(config: RunnableConfig, **arguments: JsonValue) -> JsonObject:
            context = runtime_context(config)
            if operation in MUTATIONS and not context.get(
                "direct_saved_preparation_control", False
            ):
                application = str(arguments["application_id"])
                version = str(arguments["expected_application_version"])
                command = (
                    f"/attach-document {arguments['document_id']} {version} {application}"
                    if operation == "attach_application_document"
                    else f"/refresh-saved {version} {application}"
                )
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
                }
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
            )

        return execute

    return [
        make_tool(name=name, description=DESCRIPTIONS[name], args_schema=schema, func=bind(name))
        for name, schema in REQUESTS.items()
    ]
