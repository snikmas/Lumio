"""Explicit task controls through ChatSessions; never make a model call."""

import json

from study_abroad.agent.chat import ChatError
from study_abroad.agent.contracts import JsonObject
from study_abroad.application.preparation_views import PreparationControlResult
from study_abroad.application.sessions import ChatSessions
from study_abroad.domain.json_data import json_object

COMMANDS = {
    "/workflows": "list",
    "/workflow": "show",
    "/start-workflow": "start",
    "/activate-workflow": "activate",
    "/answer-workflow": "answer",
    "/retry-workflow": "retry",
    "/continue-workflow": "continue",
    "/refresh-workflow": "refresh",
    "/save-workflow": "save",
    "/revise-workflow": "revise",
}


def control(
    runtime: ChatSessions,
    session_id: str,
    operation: str,
    arguments: JsonObject | None = None,
    *,
    action_id: str | None = None,
) -> PreparationControlResult:
    if arguments is not None and not isinstance(arguments, dict):
        raise ChatError("invalid_arguments", "Supply a JSON object for workflow arguments.")
    arguments = dict(arguments or {})
    if operation in {"answer", "retry", "save", "revise", "continue", "refresh"}:
        summary = runtime.view(session_id).get("workflow_summary")
        arguments.setdefault("workflow_id", summary["workflow_id"] if summary else None)
        arguments.setdefault("workflow_revision", summary["workflow_revision"] if summary else None)
        if operation == "answer":
            pending = json_object(summary).get("pending_clarification") if summary else None
            revision = pending.get("question_revision") if isinstance(pending, dict) else None
            arguments.setdefault("question_revision", revision)
    return runtime.preparation_control(session_id, operation, arguments, action_id=action_id)


def run_task_control(
    command: str, argument: str, *, runtime: ChatSessions, session_id: str
) -> bool:
    if command not in COMMANDS:
        return False
    operation = COMMANDS[command]
    if operation in {"start", "revise"}:
        try:
            request = json.loads(argument)
        except ValueError:
            raise ChatError("invalid_arguments", "Supply a JSON inspection request.") from None
        if not isinstance(request, dict):
            raise ChatError("invalid_arguments", "Supply a JSON object for the inspection request.")
        arguments = request if operation == "start" else {"request": request}
    elif operation in {"show", "activate"}:
        arguments = {"selector": argument.strip()} if argument.strip() else {}
    elif operation == "answer":
        arguments = {"answer": argument}
    else:
        arguments = {}
    print(json.dumps(control(runtime, session_id, operation, arguments), ensure_ascii=False))
    return True
