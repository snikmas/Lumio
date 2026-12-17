"""Synthetic regressions for the concrete browser persona defects."""

import json
from pathlib import Path
from uuid import UUID

import pytest
from test_browser_workspace import act, client, view
from test_preparation_tasks import B, control, forbid_source, identity, outcome, request, runtime

from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.runtime import open_workflow
from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError


def two_tasks(path):
    rt = runtime(path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request())
    saved = control(rt, chat, "save", identity(first))
    application = saved["data"]["application_id"]
    second = control(rt, chat, "start", request(B))
    return rt, chat, application, first, second


def retained(rt, chat):
    return {str(task.workflow_id): task.model_dump(mode="json") for task in read_tasks(rt, chat)}


def read_tasks(rt, chat):
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        return tx.workflows(UUID(chat), limit=None)


@pytest.mark.parametrize("via", ["chat", "direct", "browser"])
def test_load_saved_record_activates_unique_task_and_preserves_all_work(tmp_path, via):
    rt, chat, app, first, second = two_tasks(tmp_path)
    before = retained(rt, chat)
    app_before = rt.applications.get(UUID(app))
    rt = runtime(tmp_path)  # real checkpoint and application repository reopen
    forbid_source(rt)
    if via == "chat":
        result = rt.send(chat, f"get {app}")
    elif via == "direct":
        result = rt.select(chat, app, expected_context=rt.view(chat)["context_revision"])
    else:
        with client(rt) as c:
            act(c, chat, "select", application_id=app)
            result = view(c, chat)
    assert result["selected_application_id"] == app
    assert result["active_workflow_id"] == identity(first)["workflow_id"]
    assert result["workflow_selection_required"] is False
    assert retained(rt, chat) == before  # only binding changed, no task revisions/retries/artifacts
    assert rt.applications.get(UUID(app)) == app_before
    reopened = runtime(tmp_path).view(chat)
    assert reopened["active_workflow_id"] == identity(first)["workflow_id"]
    assert reopened["selected_application_id"] == app


def test_saved_selection_replays_after_activation_commit_before_checkpoint(tmp_path, monkeypatch):
    rt, chat, app, first, _ = two_tasks(tmp_path)
    before = retained(rt, chat)
    original = rt.preparation_tasks.select_application

    def interrupted(*args, **kwargs):
        result = original(*args, **kwargs)
        assert result["workflow_selection_required"] is False
        raise KeyboardInterrupt

    monkeypatch.setattr(rt.preparation_tasks, "select_application", interrupted)
    with pytest.raises(KeyboardInterrupt):
        rt.send(chat, f"get {app}")
    rt = runtime(tmp_path)
    forbid_source(rt)
    pending = rt.view(chat)
    assert pending["pending"] == ["tools"]
    binding = pending["workflow_binding_revision"]
    done = rt.continue_pending(chat)
    assert done["pending"] == []
    assert done["active_workflow_id"] == identity(first)["workflow_id"]
    assert done["selected_application_id"] == app
    assert done["workflow_selection_required"] is False
    assert done["workflow_binding_revision"] == binding
    assert retained(rt, chat) == before


@pytest.mark.parametrize("match", ["missing", "ambiguous"])
@pytest.mark.parametrize("via", ["chat", "direct"])
def test_unresolved_saved_selection_survives_restart_and_blocks_wrong_task_writes(
    tmp_path, match, via
):
    rt, owner, app, first, _ = two_tasks(tmp_path)
    if match == "missing":
        chat = rt.create()["session_id"]
        second = control(rt, chat, "start", request(B))
    else:
        chat = owner
        control(rt, chat, "start", {"application_id": app})
        second = control(rt, chat, "start", request(B))
    before = retained(rt, chat)
    forbid_source(rt)
    if via == "chat":
        chosen = rt.send(chat, f"get {app}")
        assert "task selection is unresolved" not in chosen["messages"][-1]["data"]["content"]
        assert outcome(chosen)["data"]["application_id"] == app
    else:
        chosen = rt.select(chat, app)
    assert chosen["workflow_selection_required"] is True
    assert chosen["active_workflow_id"] == identity(second)["workflow_id"]
    rt = runtime(tmp_path)
    forbid_source(rt)
    assert rt.view(chat)["workflow_selection_required"] is True
    assert control(rt, chat, "save", identity(second))["error"]["code"] == (
        "workflow_selection_required"
    )
    blocked = rt.send(chat, "save")
    assert outcome(blocked)["error"]["code"] == "workflow_selection_required"
    assert "请选择要更改的准备任务" in blocked["messages"][-1]["data"]["content"]
    for action in ("answer", "retry", "revise", "continue", "refresh"):
        assert control(rt, chat, action, identity(second))["error"]["code"] == (
            "workflow_selection_required"
        )
    assert retained(rt, chat) == before
    assert len(rt.applications.list()) == 1
    # An explicit task selection resolves the ambiguity and permits its exact save.
    assert control(rt, chat, "activate", {"selector": identity(second)["workflow_id"]})["ok"]
    assert rt.view(chat)["workflow_selection_required"] is False
    assert control(rt, chat, "save", identity(second))["ok"]
    assert len(rt.applications.list()) == 2


def test_new_inspection_with_question_resolves_view_only_selection(tmp_path):
    rt, _, app, _, _ = two_tasks(tmp_path)
    chat = rt.create()["session_id"]
    rt.select(chat, app)
    result = rt.send(chat, f"inspect {B['candidate_url']}")
    assert outcome(result)["kind"] == "clarification"
    assert result["workflow_selection_required"] is False


def test_fresh_list_is_empty_in_chat_and_browser_without_creating_application_storage(tmp_path):
    rt = runtime(tmp_path)
    chat = rt.create()["session_id"]
    assert outcome(rt.send(chat, "list"))["data"]["applications"] == []
    assert BrowserWorkspace(rt).application_list() == []
    assert not rt.applications.path.exists()


@pytest.mark.parametrize("problem", ["corrupt", "directory", "permission"])
def test_list_does_not_hide_existing_storage_errors(tmp_path, monkeypatch, problem):
    rt = runtime(tmp_path)
    if problem == "corrupt":
        rt.applications.path.write_bytes(b"not a sqlite database")
    elif problem == "directory":
        rt.applications.path.mkdir()
    else:
        original = Path.stat

        def denied(path, *args, **kwargs):
            if path == rt.applications.path:
                raise PermissionError("synthetic inaccessible storage")
            return original(path, *args, **kwargs)

        monkeypatch.setattr(Path, "stat", denied)
    tool = next(t for t in rt.tools if t.name == "list_applications")
    assert tool.invoke({})["error"]["code"] == "application_storage_error"
    with pytest.raises(ApplicationStorageError):
        BrowserWorkspace(rt).application_list()


class ScriptedClient:
    def __init__(self, steps):
        self.steps = iter(steps)
        self.calls = []

    def complete(self, **kwargs):
        self.calls.append(kwargs)
        step = next(self.steps)
        if isinstance(step, Exception):
            raise step
        return step


def tool_call(name, **args):
    return {"message": "", "tool_call": {"name": name, "arguments_json": json.dumps(args)}}


def test_document_read_can_load_status_and_deliver_grounded_next_action(tmp_path):
    rt, chat, app, _, _ = two_tasks(tmp_path)
    rt.select(chat, app)
    before = rt.applications.get(UUID(app))
    expected = rt.applications.status(UUID(app)).next_action
    client = ScriptedClient(
        [
            tool_call("list_application_documents", application_id=app),
            tool_call("get_application_status", application_id=app),
            {
                "message": (
                    f"No documents are associated. Readiness is unconfirmed. Next: {expected}"
                ),
                "tool_call": None,
            },
        ]
    )
    rt.model = SubscriptionChatModel(client=client)
    result = rt.send(chat, "Did my upload satisfy the requirements; what is the next action?")
    assert result["pending"] == []
    assert len(client.calls) == 3
    assert client.calls[1]["payload"]["messages"][-1]["name"] == "list_application_documents"
    status_evidence = json.loads(client.calls[2]["payload"]["messages"][-1]["content"])
    assert status_evidence["data"]["next_action"] == expected.model_dump(mode="json")
    assert "Next:" in result["messages"][-1]["data"]["content"]
    names = [m["data"].get("name") for m in result["messages"] if m["type"] == "tool"]
    assert names[-2:] == ["list_application_documents", "get_application_status"]
    assert rt.applications.get(UUID(app)) == before


@pytest.mark.parametrize("failure", ["provider", "invalid", "limit"])
@pytest.mark.parametrize("read_name", ["list_application_documents", "get_document_metadata"])
def test_successful_document_read_finishes_safely_if_followup_fails(tmp_path, failure, read_name):
    rt, chat, app, _, _ = two_tasks(tmp_path)
    before = rt.applications.get(UUID(app))
    args = {"application_id": app}
    if read_name == "get_document_metadata":
        (tmp_path / "inbox").mkdir(exist_ok=True)
        source = tmp_path / "inbox" / "synthetic-transcript.pdf"
        source.write_bytes(b"synthetic registration placeholder")
        with open_workflow(tmp_path, Path(__file__).parent / "fixtures/programmes") as service:
            document = service.register_document(source, kind="transcript")
        args["document_id"] = str(document.document_id)
    read = tool_call(read_name, **args)
    steps = (
        [read] * 8
        if failure == "limit"
        else [
            read,
            (
                SubscriptionError(
                    "subscription_model_unavailable", "Synthetic unavailable follow-up"
                )
                if failure == "provider"
                else {"invalid": "synthetic malformed decision"}
            ),
        ]
    )
    client = ScriptedClient(steps)
    rt.model = SubscriptionChatModel(client=client)
    result = rt.send(chat, "Check the document metadata and tell me what to do next.")
    text = result["messages"][-1]["data"]["content"]
    assert (
        "0 associated document(s)"
        if read_name == "list_application_documents"
        else "Registered document metadata"
    ) in text
    assert "Next: open the saved application status" in text
    assert "does not establish" in text
    assert "The metadata read did not change saved records" in text
    assert result["pending"] == []
    assert len(client.calls) == (8 if failure == "limit" else 2)
    assert rt.applications.get(UUID(app)) == before
    assert runtime(tmp_path).view(chat)["messages"][-1]["data"]["content"] == text


@pytest.mark.parametrize("via", ["chat", "direct"])
@pytest.mark.parametrize("phase", ["question", "failed"])
@pytest.mark.parametrize("already_active", [True, False])
def test_explicit_activation_clears_guard_for_incomplete_task(tmp_path, via, phase, already_active):
    from test_preparation_tasks import B_INTAKE, answer_args

    rt, _, app, _, _ = two_tasks(tmp_path)
    chat = rt.create()["session_id"]
    incomplete = control(
        rt,
        chat,
        "start",
        (
            {"source_url": B["candidate_url"]}
            if phase == "question"
            else {"source_url": "https://example.edu/unknown", "intake": "September 2028"}
        ),
    )
    assert not incomplete["ok"]
    if not already_active:
        control(rt, chat, "start", request())
    rt.select(chat, app)
    assert rt.view(chat)["workflow_selection_required"]
    args = {"selector": identity(incomplete)["workflow_id"]}
    activated = (
        outcome(rt.send(chat, f"return {args['selector']}"))
        if via == "chat"
        else control(rt, chat, "activate", args, action_id="choose-incomplete")
    )
    assert activated["activated"] is True
    assert activated["ok"] is False  # activation succeeded; preparation is still incomplete
    assert rt.view(chat)["workflow_selection_required"] is False
    if via == "direct":
        control(rt, chat, "activate", args, action_id="choose-incomplete")
        assert rt.view(chat)["workflow_selection_required"] is False
    if phase == "question":
        assert control(rt, chat, "answer", answer_args(incomplete, B_INTAKE))["ok"]
    else:
        assert (
            control(rt, chat, "save", identity(incomplete))["error"]["code"] == "preview_required"
        )


@pytest.mark.parametrize("failure", ["provider", "invalid", "limit"])
def test_metadata_status_chain_fallback_uses_recorded_next_action(tmp_path, failure):
    rt, chat, app, _, _ = two_tasks(tmp_path)
    before = rt.applications.get(UUID(app))
    expected = rt.applications.status(UUID(app)).next_action.description
    status = tool_call("get_application_status", application_id=app)
    steps = [tool_call("list_application_documents", application_id=app), status]
    if failure == "limit":
        steps += [status] * 6
    else:
        steps.append(
            SubscriptionError("subscription_model_unavailable", "Synthetic unavailable")
            if failure == "provider"
            else {"invalid": "malformed final answer"}
        )
    script = ScriptedClient(steps)
    rt.model = SubscriptionChatModel(client=script)
    done = rt.send(chat, "Read document metadata, check saved status and give the next action")
    text = done["messages"][-1]["data"]["content"]
    assert "0 associated document(s)" in text
    assert f"Next: {expected}" in text
    assert "does not establish" in text
    assert done["pending"] == []
    assert len(script.calls) == (8 if failure == "limit" else 3)
    assert rt.applications.get(UUID(app)) == before
    assert runtime(tmp_path).view(chat)["messages"][-1]["data"]["content"] == text


def test_failed_read_breaks_metadata_fallback_chain(tmp_path):
    from uuid import uuid4

    from study_abroad.agent.chat import ChatError

    rt, chat, app, _, _ = two_tasks(tmp_path)
    script = ScriptedClient(
        [
            tool_call("list_application_documents", application_id=app),
            tool_call("get_application_status", application_id=str(uuid4())),
            SubscriptionError("subscription_model_unavailable", "Synthetic unavailable"),
        ]
    )
    rt.model = SubscriptionChatModel(client=script)
    with pytest.raises(ChatError) as error:
        rt.send(chat, "Read document metadata then inspect another application status")
    assert error.value.code == "subscription_model_unavailable"
    saved = rt.view(chat)
    assert saved["pending"] == ["model"]
    assert saved["messages"][-1]["type"] == "tool"
    assert json.loads(saved["messages"][-1]["data"]["content"])["error"]["code"] == (
        "application_not_found"
    )


def test_old_activation_receipt_cannot_clear_later_view_only_selection(tmp_path):
    rt, _, app, _, _ = two_tasks(tmp_path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request(B))
    args = {"selector": identity(first)["workflow_id"]}
    control(rt, chat, "activate", args, action_id="old-selection")
    second = control(rt, chat, "start", request())
    rt.select(chat, app)
    assert rt.view(chat)["workflow_selection_required"]
    replay = control(rt, chat, "activate", args, action_id="old-selection")
    assert not replay["activated"]
    assert rt.view(chat)["workflow_selection_required"]
    assert rt.view(chat)["active_workflow_id"] == identity(second)["workflow_id"]
    assert control(rt, chat, "save", identity(second))["error"]["code"] == (
        "workflow_selection_required"
    )


@pytest.mark.parametrize("via", ["chat", "direct"])
@pytest.mark.parametrize("same_task", [True, False])
def test_historical_start_receipt_cannot_clear_a_later_view_only_choice(
    tmp_path, monkeypatch, via, same_task
):
    rt, _, app, _, _ = two_tasks(tmp_path)
    chat = rt.create()["session_id"]
    old = control(rt, chat, "start", request(B), action_id="old-start")
    active = old if same_task else control(rt, chat, "start", request())
    rt.select(chat, app)
    before = retained(rt, chat)
    assert rt.view(chat)["workflow_selection_required"]
    if via == "direct":
        replay = control(rt, chat, "start", request(B), action_id="old-start")
    else:
        original = rt.preparation_tasks.perform

        def replay_identity(chat_id, operation, arguments=None, **context):
            # Simulate a durable host tool action replay through the actual chat
            # adapter, retaining the old start's identity and exact request.
            if operation == "start":
                context["action_id"] = "old-start"
            return original(chat_id, operation, arguments, **context)

        monkeypatch.setattr(rt.preparation_tasks, "perform", replay_identity)
        replay = outcome(
            rt.send(chat, f"inspect {B['candidate_url']} --intake '{request(B)['intake']}'")
        )
    assert replay["ok"] and not replay["activated"]
    assert rt.view(chat)["workflow_selection_required"]
    assert rt.view(chat)["active_workflow_id"] == identity(active)["workflow_id"]
    assert retained(rt, chat) == before
    assert control(rt, chat, "save", identity(active))["error"]["code"] == (
        "workflow_selection_required"
    )
    assert outcome(rt.send(chat, "save"))["error"]["code"] == "workflow_selection_required"
    assert len(rt.applications.list()) == 1


def test_uncheckpointed_start_replay_establishes_its_committed_selection(tmp_path, monkeypatch):
    rt, _, app, _, _ = two_tasks(tmp_path)
    chat = rt.create()["session_id"]
    rt.select(chat, app)
    original = rt.preparation_tasks.perform

    def interrupted(chat_id, operation, arguments=None, **context):
        result = original(chat_id, operation, arguments, **context)
        if operation == "start":
            assert result["activated"]
            raise KeyboardInterrupt
        return result

    monkeypatch.setattr(rt.preparation_tasks, "perform", interrupted)
    with pytest.raises(KeyboardInterrupt):
        rt.send(chat, f"inspect {B['candidate_url']} --intake '{request(B)['intake']}'")
    rt = runtime(tmp_path)
    before = retained(rt, chat)
    forbid_source(rt)
    assert rt.view(chat)["pending"] == ["tools"]
    done = rt.continue_pending(chat)
    assert not done["pending"]
    assert done["workflow_selection_required"] is False
    assert outcome(done)["activated"]
    assert retained(rt, chat) == before
