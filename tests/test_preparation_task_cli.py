"""Each terminal call runs in a fresh OS process against the same workspace."""

import json

from test_chat_cli import command
from test_preparation_tasks import B_INTAKE, A, B, identity, outcome, request


def task(workspace, chat, action, args=None, expected=0):
    return json.loads(
        command(
            workspace,
            "--session",
            chat,
            "--workflow",
            action,
            "--workflow-args",
            json.dumps(args or {}),
            "--json",
            expected=expected,
        )
    )


def test_separate_process_terminal_journey_and_shared_chat_operations(tmp_path):
    created = json.loads(command(tmp_path, "--message", "help", "--json"))
    chat = created["session_id"]
    first = task(tmp_path, chat, "start", request())
    question = task(tmp_path, chat, "start", {"source_url": B["candidate_url"]})
    assert question["kind"] == "clarification"
    listed = task(tmp_path, chat, "list")
    assert len(listed["data"]["workflows"]) == 2
    restored = task(tmp_path, chat, "activate", {"selector": identity(first)["workflow_id"]})
    assert restored["data"]["draft"] == first["data"]["draft"]
    # Conversational save loads the artifact created by the direct terminal control.
    saved_chat = json.loads(command(tmp_path, "--session", chat, "--message", "save", "--json"))
    saved = outcome(saved_chat)
    assert saved["data"]["application"]["draft"] == first["data"]["draft"]
    back = task(tmp_path, chat, "activate", {"selector": identity(question)["workflow_id"]})
    assert (
        back["data"]["workflow"]["pending_clarification"]
        == question["data"]["workflow"]["pending_clarification"]
    )
    answered = task(tmp_path, chat, "answer", {"answer": B_INTAKE})
    assert answered["kind"] == "preview"
    assert answered["data"]["context"]["requested_intake"] == B_INTAKE
    assert answered["data"]["draft"]["target"]["intake"] is None
    apps = json.loads(command(tmp_path, "--session", chat, "--message", "list", "--json"))
    assert outcome(apps)["data"]["total_count"] == 1


def test_interactive_controls_and_schema_errors(tmp_path):
    chat = json.loads(command(tmp_path, "--message", "help", "--json"))["session_id"]
    output = command(
        tmp_path,
        "--session",
        chat,
        stdin=(
            f"/start-workflow {json.dumps({'source_url': A['candidate_url']})}\n"
            "/workflows\n/workflow\n"
            f"/answer-workflow {A['intake']}\n/save-workflow\n/quit\n"
        ),
    )
    assert '"phase": "awaiting_clarification"' in output
    assert '"phase": "completed"' in output
    bad = task(tmp_path, chat, "activate", {"selector": "Manchester", "retry_count": 0}, expected=1)
    assert bad["error"]["code"] == "invalid_arguments"
