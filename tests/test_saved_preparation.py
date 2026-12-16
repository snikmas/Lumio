"""Synthetic B5 journeys through real repositories, tools, graphs and processes."""

import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from uuid import UUID, uuid4

import pytest
from test_tracing import RecordingClient

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.agent.saved_preparation_tools import build_saved_preparation_tools
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.application.runtime import open_workflow
from study_abroad.application.saved_preparation import SavedPreparationAccess
from study_abroad.application.target_resolution import independently_owned_draft
from study_abroad.domain.models import SourceMode
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
from study_abroad.infrastructure.tracing import LangSmithTracing, traced

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
URL = "https://www.comp.nus.edu.sg/programmes/ug/cs/"
ATTACH = "attach_application_document"
REFRESH = "refresh_saved_requirements"
LIST = "list_application_documents"
META = "get_document_metadata"


@pytest.fixture
def prepared(tmp_path, draft):
    with open_workflow(tmp_path, FIXTURES) as service:
        application_id = service.save_application(draft)
        other = service.save_application(independently_owned_draft(draft))
        inbox = tmp_path / "inbox"
        inbox.mkdir()
        selected = inbox / "synthetic-private-mary-passport.pdf"
        selected.write_bytes(b"synthetic private contents only")
        document = service.register_document(selected, kind="transcript")
        access = SavedPreparationAccess(
            service,
            source_mode="fixture",
            context_transaction=lambda tx: PreparationTransaction(
                tx.session, gmail_gates=tx.gmail_gates, workspace=tx.workspace
            ),
        )
        yield service, access, application_id, other, document


def arguments(application_id, document=None, version=1):
    values = {"application_id": str(application_id), "expected_application_version": version}
    if document:
        values["document_id"] = str(document.document_id)
    return values


def invoke(access, operation, values, action_id="synthetic-action", **context):
    tools = {tool.name: tool for tool in build_saved_preparation_tools(access.perform)}
    return tools[operation].invoke(
        values,
        config={
            "configurable": {
                "preparation_action_id": action_id,
                "direct_saved_preparation_control": True,
                **context,
            }
        },
    )


def test_safe_reads_direct_tool_parity_and_no_side_effects(prepared, monkeypatch):
    service, access, app_id, other, document = prepared
    before = service.get_application(app_id)
    monkeypatch.setattr(
        service, "_inspect_programme_draft", lambda *a, **k: pytest.fail("research")
    )
    empty = access.perform(LIST, {"application_id": app_id})
    assert empty == invoke(access, LIST, {"application_id": app_id})
    assert empty["ok"] and empty["data"]["documents"] == []
    metadata = access.perform(META, {"application_id": app_id, "document_id": document.document_id})
    assert metadata == invoke(
        access, META, {"application_id": app_id, "document_id": document.document_id}
    )
    assert metadata["data"]["association"] == "unattached"
    assert service.get_application(app_id) == before
    assert not access.perform(LIST, {"application_id": uuid4()})["ok"]
    assert service.get_application(other).version == 1
    exported = json.dumps(metadata)
    for private in (document.filename, document.relative_path, document.sha256, "private contents"):
        assert private not in exported


def test_attachment_replay_and_new_stale_action_parity(prepared):
    service, access, app_id, other, document = prepared
    before = service.get_application(app_id)
    request = arguments(app_id, document)
    result = access.perform(ATTACH, request, action_id="same-action")
    assert result == invoke(access, ATTACH, request, action_id="same-action")
    assert result["ok"] and result["data"]["application_version"] == 2
    assert result["data"]["association_only"]
    assert (
        access.perform(ATTACH, request, action_id="fresh-stale")["error"]["code"]
        == "application_conflict"
    )
    assert (
        invoke(access, ATTACH, request, action_id="fresh-stale")["error"]["code"]
        == "application_conflict"
    )
    request["expected_application_version"] = 2
    assert invoke(access, ATTACH, request, action_id="fresh")["data"]["application_version"] == 2
    after = service.get_application(app_id)
    assert after.draft == before.draft
    assert service.get_application(other).version == 1
    with service.records.transaction(write=False) as tx:
        state = tx.preparation(app_id)
        assert state.document_ids == [document.document_id]
        assert not state.confirmations and not state.facts
    service.documents.verify(document)
    assert (
        invoke(access, ATTACH, arguments(other, document), action_id="same-action")["error"]["code"]
        == "action_conflict"
    )
    assert (
        access.perform(META, {"application_id": other, "document_id": document.document_id})[
            "error"
        ]["code"]
        == "document_not_found"
    )


@pytest.mark.parametrize(
    "change", ["unknown", "missing", "tampered", "paused", "selected", "binding"]
)
def test_rejected_attachment_preserves_both_applications(prepared, tmp_path, change):
    service, access, app_id, other, document = prepared
    context = {}
    request = arguments(app_id, document)
    if change == "unknown":
        request["document_id"] = str(uuid4())
    elif change == "missing":
        (tmp_path / document.relative_path).unlink()
    elif change == "tampered":
        (tmp_path / document.relative_path).write_bytes(b"changed original")
    elif change == "paused":
        service.pause_application(app_id)
        request["expected_application_version"] = 2
    elif change == "selected":
        context["selected_application_id"] = str(other)
    elif change == "binding":
        context.update(chat_id=str(uuid4()), expected_binding_revision=1)
    before = service.get_application(app_id)
    direct = access.perform(ATTACH, request, action_id="rejected", **context)
    tool_context = dict(context)
    if "chat_id" in tool_context:
        tool_context["thread_id"] = tool_context.pop("chat_id")
        tool_context["workflow_binding_revision"] = tool_context.pop("expected_binding_revision")
    wrapped = invoke(access, ATTACH, request, **tool_context)
    assert not direct["ok"] and direct["error"]["code"] == wrapped["error"]["code"]
    assert service.get_application(app_id) == before
    assert service.get_application(other).version == 1
    assert access.perform(LIST, {"application_id": app_id})["data"]["total_count"] == 0


@pytest.mark.parametrize(
    "bad",
    [
        {"path": "/private/synthetic.pdf"},
        {"provider": "fake"},
        {"expected_application_version": True},
        {"application_id": "synthetic-private-path"},
        {"document_id": "private-filename.pdf"},
        {"consent": True},
    ],
)
def test_invalid_mutations_do_not_echo_sensitive_arguments(prepared, bad):
    service, access, app_id, _, document = prepared
    request = {**arguments(app_id, document), **bad}
    direct = access.perform(ATTACH, request, action_id="invalid")
    wrapped = invoke(access, ATTACH, request)
    assert direct["error"]["code"] == wrapped["error"]["code"] == "invalid_arguments"
    assert "private" not in json.dumps(direct) + json.dumps(wrapped)
    assert service.get_application(app_id).version == 1


def test_pagination_and_storage_failure_are_not_empty_success(prepared, monkeypatch):
    service, access, app_id, _, document = prepared
    service.attach_document(app_id, document.document_id)
    result = invoke(access, LIST, {"application_id": app_id, "limit": 1})
    assert len(result["data"]["documents"]) == 1
    assert result["data"]["next_offset"] is None
    end = invoke(access, LIST, {"application_id": app_id, "offset": 1})
    assert end["data"]["documents"] == [] and end["data"]["total_count"] == 1

    def unavailable(*args, **kwargs):
        raise ApplicationStorageError("private database path")

    monkeypatch.setattr(service.records, "transaction", unavailable)
    result = access.perform(LIST, {"application_id": app_id})
    assert not result["ok"] and result["error"]["code"] == "application_storage_error"
    assert "private" not in json.dumps(result)


@pytest.mark.parametrize("failed", [False, True])
def test_saved_refresh_receipt_preservation_and_replay(prepared, monkeypatch, failed):
    service, access, app_id, _, document = prepared
    original = service.get_application(app_id)
    calls = []

    def research(*args, **kwargs):
        calls.append(1)
        if failed:
            raise ResearchFailure("provider_timeout", "private backend payload")
        updated = original.draft.model_copy(deep=True)
        updated.requirements[0].text = "Updated synthetic requirement."
        return updated

    monkeypatch.setattr(service, "_inspect_programme_draft", research)
    result = access.perform(REFRESH, arguments(app_id), action_id="refresh-1")
    assert result == invoke(access, REFRESH, arguments(app_id), action_id="refresh-1")
    assert len(calls) == 1
    assert result["ok"] is not failed
    after = service.get_application(app_id)
    status = service.get_application_status(app_id)
    if failed:
        assert after.draft == original.draft
        assert status.refresh_error.startswith("provider_timeout:")
        assert status.last_refresh_succeeded_at is None
        assert "private" not in json.dumps(result)
    else:
        assert after.draft.requirements[0].text == "Updated synthetic requirement."
        assert status.last_refresh_succeeded_at
    assert status.last_refresh_attempt_at
    assert result["data"]["application_version"] == after.version
    assert after.draft.draft_id == original.draft.draft_id
    assert (
        access.perform(REFRESH, arguments(app_id), action_id="refresh-2")["error"]["code"]
        == "application_conflict"
    )
    again = invoke(
        access, REFRESH, arguments(app_id, version=after.version), action_id="deliberate"
    )
    assert len(calls) == 2
    assert again["ok"] is not failed


def test_unknown_refresh_is_not_redispatched_even_with_new_action(prepared, monkeypatch):
    service, access, app_id, _, _ = prepared
    calls = []

    def interrupted(*args, **kwargs):
        calls.append(1)
        raise KeyboardInterrupt

    monkeypatch.setattr(service, "_inspect_programme_draft", interrupted)
    with pytest.raises(KeyboardInterrupt):
        access.perform(REFRESH, arguments(app_id), action_id="unknown")
    assert (
        invoke(access, REFRESH, arguments(app_id), action_id="unknown")["error"]["code"]
        == "outcome_unknown"
    )
    assert (
        invoke(access, REFRESH, arguments(app_id), action_id="new")["error"]["code"]
        == "outcome_unknown"
    )
    assert calls == [1]
    assert service.get_application(app_id).version == 1


@pytest.mark.parametrize("change", ["edit", "pause"])
def test_slow_refresh_cannot_overwrite_concurrent_change(prepared, monkeypatch, change):
    service, access, app_id, _, document = prepared
    entered, finish = Event(), Event()
    before = service.get_application(app_id)

    def research(*args, **kwargs):
        entered.set()
        assert finish.wait(10)
        return before.draft

    monkeypatch.setattr(service, "_inspect_programme_draft", research)
    with ThreadPoolExecutor() as pool:
        pending = pool.submit(access.perform, REFRESH, arguments(app_id), action_id="slow")
        assert entered.wait(10)
        if change == "edit":
            service.attach_document(app_id, document.document_id)
        else:
            service.pause_application(app_id)
        accepted = service.get_application(app_id)
        finish.set()
        result = pending.result(timeout=10)
    assert result["error"]["code"] == "application_conflict"
    assert service.get_application(app_id) == accepted
    assert accepted.draft == before.draft
    # A known rejected publish has a failure receipt, not an orphaned intent.
    if change == "pause":
        service.resume_application(app_id)
    monkeypatch.setattr(service, "_inspect_programme_draft", lambda *a, **k: before.draft)
    current = service.get_application(app_id)
    assert access.perform(
        REFRESH, arguments(app_id, version=current.version), action_id="deliberate-after-conflict"
    )["ok"]


def test_source_mode_and_permission_block_before_dispatch(prepared, monkeypatch):
    service, access, app_id, _, _ = prepared
    monkeypatch.setattr(
        service, "_inspect_programme_draft", lambda *a, **k: pytest.fail("dispatch")
    )
    access.source_mode = "live"
    assert (
        access.perform(REFRESH, arguments(app_id), action_id="mode")["error"]["code"]
        == "source_mode_conflict"
    )
    access.source_mode = "fixture"

    def denied():
        raise ChatError("cloud_consent_required", "No permission")

    with pytest.raises(ChatError, match="No permission"):
        access.perform(REFRESH, arguments(app_id), action_id="denied", permission_check=denied)
    assert service.get_application(app_id).version == 1


def fresh_runtime(path, **kwargs):
    return create_chat_runtime(workspace=path, provider="fixture", fixtures=FIXTURES, **kwargs)


def saved_chat(path, **kwargs):
    runtime = fresh_runtime(path, **kwargs)
    chat = runtime.create()["session_id"]
    runtime.send(chat, f"inspect {URL} --intake AY2027/28")
    saved = runtime.send(chat, "save")
    return runtime, chat, saved["selected_application_id"]


def test_scripted_chat_safe_metadata_and_authoritative_mutation_reply(tmp_path):
    sink = RecordingClient()
    runtime, chat, app_id = saved_chat(
        tmp_path, tracing=LangSmithTracing(sink, "test", capture_content=True)
    )
    with open_workflow(tmp_path, FIXTURES) as service:
        inbox = tmp_path / "inbox"
        inbox.mkdir()
        original = inbox / "synthetic-secret-filename-mary.pdf"
        original.write_bytes(b"synthetic secret contents")
        document = service.register_document(original, kind="transcript")

    class Client:
        def __init__(self):
            self.calls = []

        def complete(self, **kwargs):
            self.calls.append(kwargs)
            if len(self.calls) > 1:
                pytest.fail("Completed document action must not ask a model to invent its result")
            return {
                "message": "",
                "tool_call": {
                    "name": ATTACH,
                    "arguments_json": json.dumps(arguments(app_id, document)),
                },
            }

    client = Client()
    runtime.model = SubscriptionChatModel(client=client)
    view = runtime.send(chat, f"Attach registered document {document.document_id} at version 1.")
    assert "saved_change_confirmation_required" in view["messages"][-1]["data"]["content"]
    assert runtime.applications.get(UUID(app_id)).version == 1
    committed = runtime.saved_preparation_control(chat, ATTACH, arguments(app_id, document))
    assert committed["ok"] and committed["data"]["application_version"] == 2
    assert len(client.calls) == 1
    runtime.model = fresh_runtime(tmp_path).model
    for command in ("documents", f"document {document.document_id}"):
        result = runtime.send(chat, command)
        assert result["messages"][-2]["type"] == "tool"
    exported = json.dumps(sink.created, default=str) + json.dumps(client.calls, default=str)
    for private in (document.filename, document.relative_path, document.sha256, "secret contents"):
        assert private not in exported
    before = runtime.applications.status(UUID(app_id))
    direct = runtime.saved_preparation_control(chat, LIST, {"application_id": app_id})
    assert direct["data"]["total_count"] == 1
    after = runtime.applications.status(UUID(app_id))
    assert before == after
    new_chat = fresh_runtime(tmp_path).create()["session_id"]
    assert fresh_runtime(tmp_path).view(new_chat)["selected_application_id"] is None


def test_saved_refresh_cannot_bypass_active_failed_task(tmp_path):
    runtime, chat, app_id = saved_chat(tmp_path)
    runtime.send(chat, f"inspect {URL} --intake AY2027/28")
    result = runtime.saved_preparation_control(chat, REFRESH, arguments(app_id))
    assert result["error"]["code"] == "workflow_recovery_required"
    assert runtime.applications.get(UUID(app_id)).version == 1


def test_explicit_attachment_response_loss_replays_in_fresh_process(tmp_path, monkeypatch):
    runtime, chat, app_id = saved_chat(tmp_path)
    with open_workflow(tmp_path, FIXTURES) as service:
        inbox = tmp_path / "inbox"
        inbox.mkdir()
        source = inbox / "synthetic.pdf"
        source.write_bytes(b"synthetic original")
        document = service.register_document(source, kind="transcript")
    original = runtime.applications.saved_preparation

    def after_commit(*args, **kwargs):
        result = original(*args, **kwargs)
        assert result["ok"]
        raise KeyboardInterrupt

    # Explicit controls can lose a response after commit; replay the exact action ID.
    runtime.tools = [t for t in runtime.tools if t.name not in {ATTACH, LIST, META, REFRESH}]
    runtime.tools.extend(build_saved_preparation_tools(after_commit))
    with pytest.raises(KeyboardInterrupt):
        runtime.saved_preparation_control(
            chat, ATTACH, arguments(app_id, document), action_id="response-lost"
        )
    assert runtime.applications.get(UUID(app_id)).version == 2
    pending = fresh_runtime(tmp_path).view(chat)
    assert pending["pending"] == []
    script = """
import json, sys
from pathlib import Path
from study_abroad.application.chat_runtime import create_chat_runtime
r = create_chat_runtime(workspace=Path(sys.argv[1]), provider='fixture', fixtures=Path(sys.argv[2]))
view = r.view(sys.argv[3])
receipt = r.saved_preparation_control(sys.argv[3], 'attach_application_document',
          {'application_id':sys.argv[4], 'document_id':sys.argv[5],
           'expected_application_version':1}, action_id='response-lost')
from study_abroad.application.saved_preparation import render_result
docs = r.saved_preparation_control(sys.argv[3], 'list_application_documents',
                                   {'application_id':sys.argv[4]})
print(json.dumps({'pending':view['pending'],
                  'reply':render_result('attach_application_document', receipt), 'docs':docs}))
"""
    process = subprocess.run(
        [
            sys.executable,
            "-c",
            script,
            str(tmp_path),
            str(FIXTURES),
            chat,
            app_id,
            str(document.document_id),
        ],
        capture_output=True,
        text=True,
        timeout=40,
    )
    assert process.returncode == 0, process.stderr
    result = json.loads(process.stdout)
    assert not result["pending"] and "Association only" in result["reply"]
    assert result["docs"]["data"]["total_count"] == 1
    assert runtime.applications.get(UUID(app_id)).version == 2


@pytest.mark.parametrize("code", ["provider_timeout", "budget_exhausted", "source_url_blocked"])
def test_saved_refresh_failure_cycles_reuse_b4_policy(prepared, monkeypatch, code):
    service, access, app_id, _, _ = prepared
    calls = []

    def fail(*args, **kwargs):
        calls.append(1)
        raise ResearchFailure(code, "synthetic private provider error")

    monkeypatch.setattr(service, "_inspect_programme_draft", fail)
    allowed = 3 if code == "provider_timeout" else 1
    for attempt in range(allowed):
        version = service.get_application(app_id).version
        result = access.perform(
            REFRESH, arguments(app_id, version=version), action_id=f"attempt-{attempt}"
        )
        assert result["error"]["code"] == code
        assert (
            invoke(
                access, REFRESH, arguments(app_id, version=version), action_id=f"attempt-{attempt}"
            )
            == result
        )
    result = access.perform(
        REFRESH,
        arguments(app_id, version=service.get_application(app_id).version),
        action_id="beyond-policy",
    )
    assert result["error"]["code"] == ("retry_limit" if allowed == 3 else "retry_not_allowed")
    assert len(calls) == allowed


@pytest.mark.parametrize("search", [False, True])
def test_revoked_consent_between_fetch_and_provider_prevents_dispatch(prepared, search):
    from test_live_programme_backend import Client, Fetcher

    from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
    from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch

    service, access, app_id, _, _ = prepared
    revoked = False

    class RevokingFetcher(Fetcher):
        def fetch(self, url):
            nonlocal revoked
            result = super().fetch(url)
            revoked = True
            return result

    def permission():
        if revoked:
            raise ChatError("cloud_consent_required", "Consent revoked")

    client, fetcher = Client(), RevokingFetcher()
    service.inspection_service = LiveProgrammeInspectionService(
        LiveProgrammeResearch(fetcher=fetcher, client=client, allow_search=search)
    )
    # Synthetic live labels exercise mode validation. No actual network/provider.
    with service.records.transaction() as tx:
        app = tx.application(app_id)
        for evidence in app.draft.evidence:
            evidence.mode = SourceMode.LIVE
        tx.save_preparation(tx.preparation(app_id), app.version, app.draft)
    access.source_mode = "live"
    before = service.get_application(app_id)
    result = access.perform(
        REFRESH,
        arguments(app_id, version=before.version),
        action_id="revoked",
        permission_check=permission,
    )
    assert result["error"]["code"] == "cloud_consent_required"
    assert client.calls == [] and len(fetcher.calls) == 1
    assert service.get_application(app_id) == before


def test_invalid_document_arguments_not_exported_by_decorated_provider(tmp_path):
    sink = RecordingClient()
    runtime, chat, app_id = saved_chat(
        tmp_path, tracing=LangSmithTracing(sink, "test", capture_content=True)
    )
    private = "/synthetic-private/mary-filename.pdf"

    class Client:
        @traced("synthetic.complete", "llm")
        def complete(self, **kwargs):
            return {
                "message": "",
                "tool_call": {
                    "name": ATTACH,
                    "arguments_json": json.dumps({**arguments(app_id), "document_id": private}),
                },
            }

    runtime.model = SubscriptionChatModel(client=Client())
    view = runtime.send(chat, "Associate the registered synthetic document.")
    assert "invalid_arguments" in view["messages"][-1]["data"]["content"]
    assert private not in json.dumps(sink.created, default=str) + json.dumps(view, default=str)


@pytest.mark.parametrize("crash", ["after_commit", "during_research"])
def test_saved_refresh_reconciles_in_separate_process(prepared, tmp_path, crash):
    service, _, app_id, _, _ = prepared
    script = """
import json, os, sys
from pathlib import Path
from study_abroad.application.runtime import open_workflow
from study_abroad.application.saved_preparation import SavedPreparationAccess
workspace, fixtures = Path(sys.argv[1]), Path(sys.argv[2])
with open_workflow(workspace, fixtures) as service:
    access = SavedPreparationAccess(service, source_mode='fixture')
    def research(*args, **kwargs):
        counter = workspace / 'synthetic-dispatches.txt'
        counter.write_text(counter.read_text() + 'x' if counter.exists() else 'x')
        if sys.argv[3] == 'during_research':
            os._exit(25)
        return service.get_application(sys.argv[4]).draft
    service._inspect_programme_draft = research
    result = access.perform('refresh_saved_requirements',
        {'application_id':sys.argv[4], 'expected_application_version':1}, action_id='crash')
    if sys.argv[3] == 'after_commit':
        os._exit(24)
    print(json.dumps(result))
"""
    command = [sys.executable, "-c", script, str(tmp_path), str(FIXTURES), crash, str(app_id)]
    process = subprocess.run(command, capture_output=True, text=True, timeout=40)
    assert process.returncode == (24 if crash == "after_commit" else 25), process.stderr
    command[-2] = "reconcile"
    reopened = subprocess.run(command, capture_output=True, text=True, timeout=40)
    assert reopened.returncode == 0, reopened.stderr
    result = json.loads(reopened.stdout)
    assert result["ok"] is (crash == "after_commit")
    if crash == "during_research":
        assert result["error"]["code"] == "outcome_unknown"
    assert (tmp_path / "synthetic-dispatches.txt").read_text() == "x"
    assert service.get_application(app_id).version == 1


def test_new_completed_app_scoped_task_recovers_saved_refresh_cycle(tmp_path, monkeypatch):
    from study_abroad.application.workflow import WorkflowService
    from study_abroad.clients.terminal.preparation_tasks import control

    runtime, chat, app_id = saved_chat(tmp_path)
    calls = []
    original = WorkflowService._inspect_programme_draft

    def fail(self, *args, **kwargs):
        calls.append(1)
        raise ResearchFailure("budget_exhausted", "Synthetic quota denied")

    monkeypatch.setattr(WorkflowService, "_inspect_programme_draft", fail)
    result = runtime.saved_preparation_control(chat, REFRESH, arguments(app_id), action_id="budget")
    assert result["error"]["code"] == "budget_exhausted"
    version = runtime.applications.get(UUID(app_id)).version
    blocked = runtime.saved_preparation_control(chat, REFRESH, arguments(app_id, version=version))
    assert blocked["error"]["code"] == "retry_not_allowed"
    assert len(calls) == 1
    monkeypatch.setattr(WorkflowService, "_inspect_programme_draft", original)
    preview = control(runtime, chat, "start", {"application_id": app_id})
    assert preview["ok"], preview
    saved = control(runtime, chat, "save")
    assert saved["ok"], saved
    version = runtime.applications.get(UUID(app_id)).version
    recovered = runtime.saved_preparation_control(chat, REFRESH, arguments(app_id, version=version))
    assert recovered["ok"], recovered


def test_last_retry_conflict_does_not_reset_consumed_allowance(prepared, monkeypatch):
    service, access, app_id, _, document = prepared
    calls = []

    def research(*args, **kwargs):
        calls.append(1)
        if len(calls) <= 2:
            raise ResearchFailure("provider_timeout", "Synthetic timeout")
        service.attach_document(app_id, document.document_id)
        return service.get_application(app_id).draft

    monkeypatch.setattr(service, "_inspect_programme_draft", research)
    for attempt in range(3):
        result = access.perform(
            REFRESH,
            arguments(app_id, version=service.get_application(app_id).version),
            action_id=f"consumed-{attempt}",
        )
    assert result["error"]["code"] == "application_conflict"
    denied = access.perform(
        REFRESH,
        arguments(app_id, version=service.get_application(app_id).version),
        action_id="fourth",
    )
    assert denied["error"]["code"] == "retry_limit"
    assert len(calls) == 3
