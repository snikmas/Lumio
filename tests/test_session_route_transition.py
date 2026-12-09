"""Explicit live route changes use offline orchestration and preserve retained work."""

import json
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID

import pytest
from research_job_support import origin, staged_jobs
from test_catalogue_memory_tools import tool_result
from test_preparation_graph import REQUEST, counts, identity
from test_session_ownership import WRITE_CLAIM, held_process

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import FixtureChatModel
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.research_jobs import ResearchConfiguration, ResearchJobs
from study_abroad.infrastructure.providers.codex_subscription import (
    CodexSubscriptionClient,
    SubscriptionError,
)
from study_abroad.infrastructure.tracing import LangSmithTracing

SOL_ROUTE = "codex-subscription:gpt-6.1-sol:high"
OLD_ROUTE = "deepseek:deepseek-flash:high"


def target(path, **kwargs):
    return create_chat_runtime(
        workspace=path,
        provider="codex-subscription-sol",
        source_hosts=["example.edu"],
        **kwargs,
    )


def transition(rt, chat, **kwargs):
    return rt.transition_route(chat, expected_route=OLD_ROUTE, cloud_consent=True, **kwargs)


def stored_work(rt, chat):
    applications = [a.model_dump(mode="json") for a in rt.applications.list()]
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        workflows = tx.workflows(UUID(chat), limit=None)
        return {
            "binding": tx.binding(UUID(chat)),
            "workflows": workflows,
            "stages": [tx.stages(w) for w in workflows],
            "artifacts": [tx.artifact(w) for w in workflows if w.artifact_ref],
            "applications": applications,
        }


def test_transition_keeps_saved_application_unsaved_task_history_and_pending_model(
    tmp_path, monkeypatch
):
    old, chat = origin(tmp_path)
    old.policy["search_provider"] = "deepseek"
    chat = old.create(cloud_consent=True)["session_id"]
    old.send(chat, f"inspect {REQUEST['source_url']} --intake 'September 2027'")
    preview = old.preparation_control(chat, "show")
    assert preview["kind"] == "preview", preview
    denied = old.send(chat, "save")
    assert tool_result(denied)["error"]["code"] == "preparation_review_required"
    assert denied["selected_application_id"] is None
    assert old.applications.list() == []
    assert old.preparation_control(chat, "show") == preview

    saved = old.preparation_control(
        chat,
        "save",
        identity(preview),
        action_id="save-exact-preview",
        expected_context=denied["context_revision"],
    )
    assert saved["ok"] and saved["data"]["saved"], saved
    application = saved["data"]["application_id"]
    assert saved["data"]["application"]["draft"] == preview["data"]["draft"]
    assert old.view(chat)["selected_application_id"] == application

    unsaved = old.preparation_control(chat, "start", REQUEST)
    assert unsaved["kind"] == "preview", unsaved
    assert identity(unsaved)["workflow_id"] != identity(preview)["workflow_id"]

    class Exhausted(FixtureChatModel):
        def _generate(self, *args, **kwargs):
            raise SubscriptionError("provider_insufficient_funds", "No funds.")

    old.model = Exhausted()
    with pytest.raises(ChatError, match="No funds"):
        old.send(chat, "Explain the current saved application and separate unsaved task.")
    before = old.view(chat)
    records = stored_work(old, chat)
    provider_counts = counts(tmp_path)
    assert before["pending"] == ["model"]
    assert before["selected_application_id"] == application
    assert before["active_workflow_id"] == identity(unsaved)["workflow_id"]
    assert len(records["workflows"]) == 2
    assert len(records["applications"]) == 1

    def forbidden(*args, **kwargs):
        raise AssertionError("Transition dispatched a provider or fetch")

    monkeypatch.setattr(CodexSubscriptionClient, "complete", forbidden)
    monkeypatch.setattr(
        "study_abroad.infrastructure.sources.public_web.PublicWebFetcher.fetch", forbidden
    )
    new = target(tmp_path)
    after = transition(new, chat)
    assert after["route"] == SOL_ROUTE
    for key in (
        "messages",
        "pending",
        "selected_application_id",
        "active_workflow_id",
        "workflow_binding_revision",
        "status",
        "error_code",
    ):
        assert after[key] == before[key]
    assert stored_work(new, chat) == records
    assert counts(tmp_path) == provider_counts
    assert after["workflow_summary"]["progress"]["error_code"] == "refresh_required"
    assert "save" not in after["workflow_summary"]["progress"]["allowed_actions"]
    assert after["workflow_summary"]["artifact_is_historical"]
    with new.store.connection() as db:
        audit = dict(db.execute("SELECT * FROM chat_route_transitions").fetchone())
    assert audit["previous_route"] == OLD_ROUTE
    assert json.loads(audit["previous_policy"])["search_provider"] == "deepseek"
    assert audit["route"] == SOL_ROUTE
    assert json.loads(audit["policy"]).get("search_provider", "none") == "none"
    with pytest.raises(ChatError) as error:
        old.continue_pending(chat)
    assert error.value.code == "session_mode_mismatch"
    # Fresh consent was route-specific; migration itself never resumes the turn.
    new.model = FixtureChatModel()
    resumed = new.continue_pending(chat)
    assert resumed["pending"] == []
    assert resumed["messages"][:-1] == before["messages"]
    assert resumed["selected_application_id"] == application
    assert stored_work(new, chat) == records
    assert counts(tmp_path) == provider_counts


@pytest.mark.parametrize("consent", [False, None, "yes", 1])
def test_transition_requires_fresh_explicit_new_route_consent(tmp_path, consent):
    old, chat = origin(tmp_path)
    info = old.store.get(chat)
    with pytest.raises(ChatError) as error:
        target(tmp_path).transition_route(chat, expected_route=OLD_ROUTE, cloud_consent=consent)
    assert error.value.code == "cloud_consent_required"
    assert old.store.get(chat) == info


def test_transition_excludes_active_turn_cross_process_and_pending_tools(tmp_path):
    old, chat = origin(tmp_path)
    new = target(tmp_path)
    with held_process(WRITE_CLAIM, old.store.directory, chat):
        with pytest.raises(ChatError) as error:
            transition(new, chat)
        assert error.value.code == "session_busy"
    old.interrupt_after = ["model"]
    before = old.send(chat, f"inspect {REQUEST['source_url']} --provisional")
    assert before["pending"] == ["tools"]
    with pytest.raises(ChatError) as error:
        transition(new, chat)
    assert error.value.code == "pending_turn"
    assert old.view(chat) == before
    assert counts(tmp_path) == (0, 0)


def test_transition_rejects_active_job_without_changing_job_or_route(tmp_path):
    old, chat = origin(tmp_path)
    jobs = staged_jobs(tmp_path)
    job = jobs.perform("enqueue", chat_id=chat, action_id="start", request=REQUEST)
    assert job["ok"], job
    info = old.store.get(chat)
    with pytest.raises(ChatError) as error:
        transition(target(tmp_path), chat)
    assert error.value.code == "research_job_busy"
    assert old.store.get(chat) == info
    assert jobs.perform("show", job_id=job["data"]["job_id"]) == job
    assert counts(tmp_path) == (0, 0)


@pytest.mark.parametrize("change", ["hosts", "mode", "runtime", "search", "route", "stop"])
def test_transition_cannot_expand_source_policy_or_erase_stop(tmp_path, change):
    old, chat = origin(tmp_path)
    new = target(tmp_path)
    if change == "hosts":
        new.policy["source_hosts"] = ["other.edu"]
    elif change == "mode":
        new.policy["mode"] = "fixture"
    elif change == "runtime":
        new.policy["runtime_version"] = 2
    elif change == "search":
        new.policy["search_provider"] = "deepseek"
    elif change == "route":
        new.route = old.route
    else:
        old.store.update(chat, status="stopping", stop_requested=True)
    info = old.store.get(chat)
    with pytest.raises(ChatError) as error:
        transition(new, chat)
    assert error.value.code == ("stopped" if change == "stop" else "session_mode_mismatch")
    assert old.store.get(chat) == info


@pytest.mark.parametrize("operation", ["revoke", "stop"])
def test_concurrent_permission_change_wins_over_transition(tmp_path, monkeypatch, operation):
    old, chat = origin(tmp_path)
    new = target(tmp_path)
    write = new.store.transition_route

    recorded = threading.Event()
    method = "consent" if operation == "revoke" else "request_stop"
    original = getattr(old.store, method)

    def signal(*args, **kwargs):
        original(*args, **kwargs)
        recorded.set()

    monkeypatch.setattr(old.store, method, signal)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = []

        def concurrent(info, **kwargs):
            # Both operations record intent before trying the held app write lock.
            pending.append(
                pool.submit(old.consent, chat, granted=False)
                if operation == "revoke"
                else pool.submit(old.stop, chat)
            )
            assert recorded.wait(5)
            write(info, **kwargs)

        monkeypatch.setattr(new.store, "transition_route", concurrent)
        with pytest.raises(ChatError) as error:
            transition(new, chat)
        pending[0].result(timeout=10)
    assert error.value.code == "context_conflict"
    info = old.store.get(chat)
    assert info["route"] == OLD_ROUTE
    assert not info["cloud_consent"] if operation == "revoke" else info["status"] == "stopped"


def test_stale_client_cannot_grant_consent_after_route_change(tmp_path, monkeypatch):
    old, chat = origin(tmp_path)
    new = target(tmp_path)
    write = old.store.consent

    def concurrent(*args, **kwargs):
        transition(new, chat)
        new.consent(chat, granted=False)
        write(*args, **kwargs)

    monkeypatch.setattr(old.store, "consent", concurrent)
    with pytest.raises(ChatError) as error:
        old.consent(chat, granted=True)
    assert error.value.code == "session_mode_mismatch"
    assert not new.store.get(chat)["cloud_consent"]


def test_cli_explicit_route_switch_is_separate_from_continue(tmp_path):
    old, chat = origin(tmp_path)
    old.model = FixtureChatModel()
    old.interrupt_after = ["tools"]
    before = old.send(chat, "list")
    command = [
        sys.executable,
        "-c",
        "from study_abroad.clients.terminal.cli import main; main()",
        "chat",
        "--workspace",
        str(tmp_path),
        "--provider",
        "codex-subscription-sol",
        "--source-host",
        "example.edu",
        "--search-provider",
        "none",
        "--session",
        chat,
        "--switch-from-route",
        OLD_ROUTE,
        "--allow-cloud-context",
        "--json",
    ]
    result = subprocess.run(command, capture_output=True, text=True, timeout=20)
    assert result.returncode == 0, result.stdout + result.stderr
    view = json.loads(result.stdout)
    assert view["ok"] and view["route"] == SOL_ROUTE
    assert view["messages"] == before["messages"]
    assert view["pending"] == ["model"]


def test_sol_research_configuration_and_origin_match_without_dispatch(tmp_path, monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("Configuration or enqueue dispatched a provider")

    monkeypatch.setattr(CodexSubscriptionClient, "complete", forbidden)
    new = target(tmp_path)
    chat = new.create(cloud_consent=True)["session_id"]
    configuration = ResearchConfiguration.capture(
        tmp_path,
        provider="codex-subscription-sol",
        source_hosts=["example.edu"],
        search_provider="none",
    )
    jobs = ResearchJobs(tmp_path, configuration)
    job = jobs.perform("enqueue", chat_id=chat, request=REQUEST, action_id="sol-job")
    assert job["ok"], job
    assert job["data"]["session_route"] == SOL_ROUTE
    assert job["data"]["configuration"]["provider"] == "codex-subscription-sol"
    assert job["data"]["configuration"]["search_provider"] == "none"
    tasks = jobs.tasks_factory(tmp_path, configuration)
    assert tasks.inspection_service.backend.client.model == "gpt-6.1-sol"
    assert tasks.inspection_service.backend.search is None


def test_sol_trace_and_model_metadata_use_selected_model(tmp_path, monkeypatch):
    from test_tracing import RecordingClient

    monkeypatch.setattr(
        CodexSubscriptionClient,
        "_complete",
        lambda *a, **kw: {"message": "Ready.", "tool_call": None},
    )
    recorder = RecordingClient()
    rt = target(tmp_path, tracing=LangSmithTracing(recorder, "synthetic-route-test"))
    assert rt.model._llm_type == "codex-subscription-gpt-6.1-sol-high"
    assert rt.preparation_tasks.inspection_service.backend.client.route == SOL_ROUTE
    chat = rt.create(cloud_consent=True)["session_id"]
    rt.send(chat, "Ready?")
    llm = next(run for run in recorder.created if run["name"] == "codex.complete")
    assert llm["extra"]["metadata"]["ls_model_name"] == "gpt-6.1-sol"
    assert llm["extra"]["metadata"]["ls_provider"] == "openai"


def test_sol_failures_retain_exact_route_without_luna_or_deepseek_fallback(tmp_path, monkeypatch):
    selected = []

    def unavailable(self, **kwargs):
        selected.append(self.model)
        raise SubscriptionError("subscription_model_unavailable", "No fallback.")

    monkeypatch.setattr(CodexSubscriptionClient, "_complete", unavailable)
    rt = target(tmp_path)
    chat = rt.create(cloud_consent=True)["session_id"]
    with pytest.raises(ChatError) as error:
        rt.send(chat, "Ready?")
    assert error.value.code == "subscription_model_unavailable"
    assert selected == ["gpt-6.1-sol"]
    assert rt.view(chat)["pending"] == ["model"]
    assert rt.store.get(chat)["route"] == SOL_ROUTE
