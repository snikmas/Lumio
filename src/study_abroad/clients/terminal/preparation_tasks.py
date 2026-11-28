"""Explicit task controls through ChatSessions; never make a model call."""

import json

from study_abroad.agent.chat import ChatError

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


def control(runtime, session_id, operation, arguments=None, *, action_id=None):
    if arguments is not None and not isinstance(arguments, dict):
        raise ChatError("invalid_arguments", "Supply a JSON object for workflow arguments.")
    arguments = dict(arguments or {})
    if operation in {"answer", "retry", "save", "revise", "continue", "refresh"}:
        summary = runtime.view(session_id).get("workflow_summary") or {}
        for key in ("workflow_id", "workflow_revision"):
            arguments.setdefault(key, summary.get(key))
        if operation == "answer":
            pending = summary.get("pending_clarification") or {}
            arguments.setdefault("question_revision", pending.get("question_revision"))
    return runtime.preparation_control(session_id, operation, arguments, action_id=action_id)


def run_task_control(command, argument, *, runtime, session_id):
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
