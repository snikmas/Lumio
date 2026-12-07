"""Real Stop/revocation boundaries against owned, blocked synthetic CLI processes."""

import json
import os
import signal
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace
from uuid import UUID

import pytest
from test_chat_sessions import ProgressModel
from test_live_programme_backend import Fetcher
from test_preparation_graph import REQUEST

from study_abroad.agent.chat import ChatError
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.research_jobs import (
    ResearchConfiguration,
    ResearchJobs,
    compose_tasks,
    policy_identity,
)
from study_abroad.infrastructure.providers import codex_subscription as provider


@pytest.fixture
def blocked_codex(monkeypatch):
    popen = subprocess.Popen
    children = []
    model_children = []
    entered = Event()
    state = SimpleNamespace(
        block=True, block_login=False, entered=entered,
        children=model_children, all_children=children,
    )

    def kill_children():
        for child in children:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)

    state.kill_children = kill_children
    monkeypatch.setattr(provider.shutil, "which", lambda name: "/synthetic/codex")

    def spawn(argv, **kwargs):
        if "login" in argv:
            script = (
                "import signal; signal.pause()" if state.block_login
                else "print('Logged in using ChatGPT')"
            )
            args = []
        else:
            output = argv[argv.index("--output-last-message") + 1]
            script = (
                "import signal; signal.pause()"
                if state.block
                else "import pathlib,sys; pathlib.Path(sys.argv[1]).write_text(sys.argv[2])"
            )
            args = [output, json.dumps({
                "message": "Synthetic reply.", "tool_call": None, "conversation_title": None,
            })]
        child = popen([sys.executable, "-c", script, *args], **kwargs)
        children.append(child)
        if "login" not in argv:
            model_children.append(child)
            entered.set()
        elif state.block_login:
            entered.set()
        return child

    monkeypatch.setattr(provider.subprocess, "Popen", spawn)
    try:
        yield state
    finally:
        kill_children()
        for child in children:
            child.wait(timeout=5)


def runtime(path):
    return create_chat_runtime(
        workspace=path, provider="codex-subscription-sol", source_hosts=["example.edu"]
    )


@pytest.mark.parametrize("control", ["stop_turn", "stop", "revoke"])
def test_session_control_reaps_blocked_child_and_allows_next_message(
    tmp_path, blocked_codex, control, monkeypatch,
):
    rt = runtime(tmp_path)
    chat = rt.create(cloud_consent=True)["session_id"]
    other = rt.create(cloud_consent=True)["session_id"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = pool.submit(rt.send, chat, "Synthetic blocked request")
        try:
            assert blocked_codex.entered.wait(5)
            child = blocked_codex.children[0]
            if control == "stop":
                cancel = rt._cancel_research_jobs

                def cancel_after_owner_settles(identifier, **kwargs):
                    cancel(identifier, **kwargs)
                    assert pending.result(timeout=5)["status"] == "stopped"

                monkeypatch.setattr(rt, "_cancel_research_jobs", cancel_after_owner_settles)
            # Same client, different context: stopping one chat must not poison another.
            blocked_codex.block = False
            second = pool.submit(rt.send, other, "Independent request").result(timeout=5)
            assert second["messages"][-1]["data"]["content"] == "Synthetic reply."
            assert child.poll() is None
            if control == "revoke":
                rt.consent(chat, granted=False)
            else:
                assert getattr(rt, control)(chat)["status"] in {"stopping", "stopped"}
            if control == "revoke":
                with pytest.raises(ChatError) as error:
                    pending.result(timeout=5)
                assert error.value.code == "cloud_consent_required"
                rt.consent(chat, granted=True)
            else:
                assert pending.result(timeout=5)["status"] == "stopped"
                if control == "stop":
                    with pytest.raises(ChatError) as error:
                        rt.send(chat, "Request without renewed consent")
                    assert error.value.code == "cloud_consent_required"
                    rt.consent(chat, granted=True)
                # stop_turn must permit the next request without renewed consent.
            assert child.poll() is not None
            assert not rt.view(chat)["pending"]
            result = rt.send(chat, "New explicit request")
            assert result["messages"][-1]["data"]["content"] == "Synthetic reply."
            assert len(blocked_codex.children) == 3
        finally:
            if not pending.done():
                rt.stop(chat)
                blocked_codex.kill_children()


def test_stop_during_login_cannot_dispatch_a_model(tmp_path, blocked_codex):
    rt = runtime(tmp_path)
    chat = rt.create(cloud_consent=True)["session_id"]
    blocked_codex.block_login = True
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(rt.send, chat, "Synthetic login wait")
        try:
            assert blocked_codex.entered.wait(5)
            rt.stop_turn(chat)
            assert pending.result(timeout=5)["status"] == "stopped"
        finally:
            if not pending.done():
                blocked_codex.kill_children()
    assert len(blocked_codex.all_children) == 1
    assert blocked_codex.all_children[0].poll() is not None
    assert blocked_codex.children == []
    assert not rt.view(chat)["pending"]


def test_foreground_tool_stop_preserves_completed_stages(tmp_path, blocked_codex):
    rt = runtime(tmp_path)
    rt.model = ProgressModel(tool_name="inspect_programme", tool_args=REQUEST)
    rt.preparation_tasks.inspection_service.backend.fetcher = Fetcher()
    chat = rt.create(cloud_consent=True)["session_id"]
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(rt.send, chat, "Inspect synthetic programme")
        try:
            assert blocked_codex.entered.wait(5)
            rt.stop_turn(chat)
            result = pending.result(timeout=5)
        finally:
            if not pending.done():
                rt.stop(chat)
                blocked_codex.kill_children()
    assert not result["pending"]
    assert blocked_codex.children[0].poll() is not None
    assert len(blocked_codex.children) == 1
    assert len(rt.model.calls) == 1
    progress = rt.preparation_tasks.context(chat)["workflow_summary"]["progress"]
    assert progress["last_committed_stage"] == "gather_sources"
    assert "extract_requirements" not in progress["artifact_refs"]
    assert rt.applications.list() == []
    with rt.store.claim(chat):
        pass


@pytest.mark.parametrize(
    "control,permission_first",
    [("cancel", False), ("stop", False), ("stop", True),
     ("revoke", False), ("revoke", True), ("shutdown", False)],
)
def test_background_control_reaps_child_releases_worker_and_never_redispatches(
    tmp_path, blocked_codex, control, permission_first, monkeypatch,
):
    configuration = ResearchConfiguration(
        provider="codex-subscription-sol", source_hosts=["example.edu"], policy="pending"
    )

    def tasks_factory(workspace, config):
        tasks = compose_tasks(workspace, config)
        tasks.inspection_service.backend.fetcher = Fetcher()
        return tasks

    configuration.policy = policy_identity(tasks_factory(tmp_path, configuration), configuration)
    jobs = ResearchJobs(tmp_path, configuration, tasks_factory=tasks_factory)
    rt = runtime(tmp_path)
    chat = rt.create(cloud_consent=True)["session_id"]
    queued = jobs.perform("enqueue", chat_id=chat, action_id="enqueue", request=REQUEST)
    assert queued["ok"], queued
    job = queued["data"]
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(jobs.run_once)
        try:
            assert blocked_codex.entered.wait(5)
            if permission_first:
                cancel = rt._cancel_research_jobs

                def cancel_after_permission_failure(identifier, **kwargs):
                    stopped = pending.result(timeout=5)["data"]
                    assert (stopped["state"], stopped["error_code"]) == (
                        "failed", "cloud_consent_required",
                    )
                    cancel(identifier, **kwargs)

                monkeypatch.setattr(rt, "_cancel_research_jobs", cancel_after_permission_failure)
            if control == "cancel":
                assert jobs.perform("cancel", job_id=job["job_id"], action_id="cancel")["ok"]
            elif control == "stop":
                rt.stop(chat)
            elif control == "revoke":
                rt.consent(chat, granted=False)
            else:
                jobs.shutdown_requested = True
            result = pending.result(timeout=5)["data"]
        finally:
            if not pending.done():
                jobs.cancel_origin(UUID(chat))
                blocked_codex.kill_children()
    if control in {"stop", "revoke"}:
        # Both controls revoke permission before cancelling active job records.
        # The worker can commit that permission failure first; it still stops.
        assert (result["state"], result["error_code"]) in {
            ("cancelled", "stopped" if control == "stop" else "cloud_consent_revoked"),
            ("failed", "cloud_consent_required"),
        }
    else:
        assert result["state"] == ("failed" if control == "shutdown" else "cancelled")
    assert blocked_codex.children[0].poll() is not None
    assert len(blocked_codex.children) == 1
    assert result["last_committed_stage"] == "gather_sources"
    with jobs.repository.transaction(write=False) as tx:
        workflow = tx.load(UUID(chat), UUID(job["workflow_id"]))
        stages = tx.stages(workflow)
        assert stages["resolve_target"].status == stages["gather_sources"].status == "done"
        assert stages["extract_requirements"].status != "done"
    with jobs.worker_lock():
        pass
    jobs.shutdown_requested = False
    assert jobs.run_once()["data"]["idle"]
    assert len(blocked_codex.children) == 1
