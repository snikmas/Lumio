"""Synthetic terminal journeys only: no sign-ins, servers, paid calls or real records."""

import io
import json
import os
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.tools import StructuredTool

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import FixtureChatModel
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.clients.lumio import install_terminal
from study_abroad.clients.terminal.activity import ActivityHistory
from study_abroad.clients.terminal.interactive import SafeOutput, Terminal
from study_abroad.clients.terminal.preferences import Preferences, PreferenceStore
from study_abroad.infrastructure.local_activity import observe_activity

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests/fixtures/programmes"
URL = "https://www.comp.nus.edu.sg/programmes/ug/cs/"
SOL = "codex-subscription:gpt-6.1-sol:high"
LUNA = "codex-subscription:gpt-6-luna:high"


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))


def reader(*answers):
    items = iter(answers)

    def read(_):
        value = next(items, EOFError())
        if isinstance(value, BaseException):
            raise value
        return value

    return read


class SyntheticLive(FixtureChatModel):
    def _generate(self, messages, **kwargs):
        return ChatResult(
            generations=[ChatGeneration(message=AIMessage(content="Synthetic reply"))]
        )


def synthetic_runtime(**kwargs):
    rt = create_chat_runtime(**kwargs)
    if kwargs["provider"] != "fixture":
        rt.model = SyntheticLive()
    return rt


def terminal(*answers):
    return Terminal(read=reader(*answers), runtime_factory=synthetic_runtime)


def fixture_prefs():
    prefs = replace(Preferences(), provider="fixture", fixtures=str(FIXTURES))
    PreferenceStore().save(prefs)
    return prefs


def test_first_run_remembers_route_and_menu_never_submits(capsys):
    term = terminal("bad", "1", "2", "/help", "/settings", "/typo", "/quit")
    assert term.run() == 0
    output = capsys.readouterr().out
    assert "Choose a displayed number" in output
    assert "Selected " + LUNA in output
    assert "Chat and navigation" in output and "/start-workflow" in output
    assert "Unknown command. Use /help" in output
    assert term.identifier is None
    restored = terminal("/quit")
    assert not restored.first_run and restored.prefs.provider == "codex-subscription"
    assert restored.store.path.stat().st_mode & 0o777 == 0o600
    assert restored.store.path.parent.stat().st_mode & 0o777 == 0o700
    assert not restored.prefs.active_workspace.exists()


def test_provider_and_model_menus_remember_deepseek_without_initial_deepseek(capsys):
    PreferenceStore().save(Preferences())
    term = terminal("2", "1")
    term.handle("/provider")
    assert term.prefs.provider == "deepseek" and term.identifier is None
    term.read = reader("1")
    term.handle("/model")
    assert terminal().prefs.provider == "deepseek"
    assert "deepseek:deepseek-flash:high" in capsys.readouterr().out


def test_first_send_new_chat_and_resume_restore_recorded_route_policy(capsys):
    PreferenceStore().save(Preferences())
    term = terminal("no", "yes")
    term.handle("Hello, not approved")
    old = term.identifier
    assert term.runtime.view(old)["messages"] == []
    term.handle("Hello, approved")
    before = term.runtime.view(old)
    assert before["cloud_consent"]
    term.handle("/sources example.edu")
    term.read = reader("2", "yes")
    term.handle("/model")
    switched = term.runtime.view(old)
    assert switched["route"] == LUNA and switched["messages"] == before["messages"]
    assert term.runtime.policy["source_hosts"] == ["www.manchester.ac.uk"]
    term.handle("/new Fresh")
    new = term.identifier
    assert new != old and not term.runtime.view(new)["cloud_consent"]
    assert term.runtime.policy["source_hosts"] == ["example.edu"]
    # Today's default and allowlist differ from the recorded chat.
    term.prefs = replace(term.prefs, provider="deepseek", source_hosts=["different.edu"])
    term.store.save(term.prefs)
    resumed = terminal()
    resumed.handle(f"/resume {old}")
    assert resumed.runtime.route == LUNA
    assert resumed.runtime.policy["source_hosts"] == ["www.manchester.ac.uk"]
    assert resumed.runtime.view(old)["messages"] == before["messages"]
    resumed.handle("/local-only")
    assert not resumed.runtime.view(old)["cloud_consent"]
    output = capsys.readouterr().out
    assert "Cloud route: " + SOL in output and "Cloud route: " + LUNA in output
    assert "Not sent" in output


def test_route_selection_cancel_and_busy_guard_leave_identity_and_prefs_unchanged():
    PreferenceStore().save(Preferences())
    term = terminal()
    term.handle("/new")
    original = term.runtime
    term.read = reader("2", "no")
    term.handle("/model")
    assert term.runtime is original and term.prefs.provider == "codex-subscription-sol"
    term.read = reader("2", "yes")
    with original.store.claim(term.identifier), pytest.raises(ChatError) as error:
        term.handle("/model")
    assert error.value.code == "session_busy"
    assert term.runtime is original
    assert terminal().prefs.provider == "codex-subscription-sol"


def test_workspace_switch_detaches_approval_and_does_not_copy_chat(tmp_path):
    PreferenceStore().save(Preferences())
    term = terminal("yes")
    term.handle("Synthetic request")
    old, rt = term.identifier, term.runtime
    term.handle(f"/workspace {tmp_path / 'other'}")
    assert term.identifier is None and term.runtime is None
    term.handle("/new")
    assert not term.runtime.view(term.identifier)["cloud_consent"]
    assert [row["session_id"] for row in term.runtime.list()] == [term.identifier]
    assert rt.view(old)["cloud_consent"]
    term.read = reader("3", "1", str(FIXTURES))
    term.handle("/provider")
    assert term.identifier is None
    term.handle("/new")
    assert term.runtime.policy["mode"] == "fixture"
    assert term.runtime.applications.path.parent != rt.applications.path.parent


def test_malformed_preferences_remain_recoverable_and_explicit_reset(tmp_path, capsys):
    store = PreferenceStore()
    store.path.parent.mkdir(parents=True)
    damaged = '{"provider": "broken"'
    store.path.write_text(damaged)
    term = terminal(f"/workspace {tmp_path / 'reconnect'}", "/help", "/quit")
    term.run()
    assert "malformed" in capsys.readouterr().out
    assert store.path.read_text() == damaged
    term.handle("/settings reset")
    restored, first = PreferenceStore().load()
    assert not first and restored.workspace == str(tmp_path / "reconnect")


def test_fixture_tool_loop_activity_and_inspection_survive_restart(capsys):
    fixture_prefs()
    term = terminal(f"inspect {URL} --provisional", "/tools", "/history", "/activity", "/quit")
    term.run()
    identifier = term.identifier
    view = term.runtime.view(identifier)
    assert any(m["type"] == "tool" for m in view["messages"])
    assert view["workflow_summary"]["phase"] == "preview_ready"
    output = capsys.readouterr().out
    assert "[model-start] agent.model" in output
    assert "[tool-start] inspect_programme" in output
    assert "[tool-finish] inspect_programme" in output
    assert "tool-call" in output and "args:" in output and URL in output
    assert "tool-result" in output and "source_mode" in output
    restored = terminal(f"/resume {identifier}", "/activity", "/tools", "/quit")
    restored.run()
    assert restored.runtime.view(identifier)["messages"] == view["messages"]
    events = ActivityHistory(restored.runtime).read(identifier)
    assert any(e["kind"] == "tool" and e["phase"] == "finish" for e in events)
    assert "inspect_programme" in capsys.readouterr().out
    assert "research_job" not in {tool.name for tool in restored.runtime.tools}


def test_live_activity_is_flushed_before_blocking_model_and_tool_finish():
    fixture_prefs()
    term = terminal()
    term.handle("/new")
    model_entered, model_finish = threading.Event(), threading.Event()
    tool_entered, tool_finish = threading.Event(), threading.Event()

    class BlockingModel(FixtureChatModel):
        entered: Any
        finish: Any

        def _generate(self, messages, **kwargs):
            if isinstance(messages[-1], ToolMessage):
                reply = AIMessage(content="Finished synthetic lookup")
            else:
                self.entered.set()
                assert self.finish.wait(3)
                reply = AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "name": "lookup",
                            "args": {"query": "synthetic public source"},
                            "id": "lookup1",
                        }
                    ],
                )
            return ChatResult(generations=[ChatGeneration(message=reply)])

    def lookup(query: str):
        tool_entered.set()
        assert tool_finish.wait(3)
        return {"ok": True, "data": {"answer": "synthetic result", "query": query}}

    term.runtime.model = BlockingModel(entered=model_entered, finish=model_finish)
    term.runtime.tools = [StructuredTool.from_function(lookup, description="Synthetic lookup")]
    stream = io.StringIO()

    def send():
        with observe_activity(term.activity):
            return term.runtime.send(term.identifier, "Lookup synthetic source")

    with redirect_stdout(SafeOutput(stream)), ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(send)
        try:
            assert model_entered.wait(3)
            assert "[model-start]" in stream.getvalue()
            assert not pending.done()
            model_finish.set()
            assert tool_entered.wait(3)
            output = stream.getvalue()
            assert "[tool-start] lookup" in output and "synthetic public source" in output
            assert "[tool-finish] lookup" not in output
        finally:
            model_finish.set()
            tool_finish.set()
        view = pending.result(timeout=3)
    assert view["messages"][-1]["data"]["content"] == "Finished synthetic lookup"
    assert "[tool-finish] lookup" in stream.getvalue()
    assert "synthetic result" in stream.getvalue()


def test_external_output_escapes_controls_bounds_results_and_redacts_secrets():
    fixture_prefs()
    term = terminal()
    stream = io.StringIO()
    with redirect_stdout(SafeOutput(stream)):
        term.show(
            {
                "session_id": "synthetic",
                "route": "fixture",
                "pending": [],
                "messages": [
                    {
                        "type": "ai",
                        "data": {"content": "untrusted\x1b[2J\r\u202eevil\x07" + "x" * 30000},
                    }
                ],
            }
        )
        print(json.dumps({"password": "synthetic-secret", "api_key": "synthetic-key"}))
    output = stream.getvalue()
    assert "\x1b" not in output and "\r" not in output and "\u202e" not in output
    assert "\\u001b" in output and "\\u202e" in output and "[truncated]" in output
    assert "synthetic-secret" not in output and "synthetic-key" not in output
    assert len(output) < 13000


def test_eof_interrupt_and_unknown_commands_never_submit(capsys):
    fixture_prefs()
    term = terminal("/new", "/does-not-exist", KeyboardInterrupt(), "/history", EOFError())
    term.run()
    assert term.runtime.view(term.identifier)["messages"] == []
    assert "Checkpoint retained" in capsys.readouterr().out


def test_installed_launcher_runs_from_arbitrary_cwd_without_overwrite(tmp_path):
    # Use the real checkout interpreter and source, but only a temporary installation target.
    bin_dir = tmp_path / "bin with spaces"
    target = install_terminal(ROOT, bin_dir)
    with pytest.raises(FileExistsError):
        install_terminal(ROOT, bin_dir)
    work = tmp_path / "unrelated"
    work.mkdir()
    env = {
        **os.environ,
        "XDG_CONFIG_HOME": str(tmp_path / "installed-config"),
        "XDG_DATA_HOME": str(tmp_path / "installed-data"),
    }
    result = subprocess.run(
        [str(target), "--term"],
        cwd=work,
        env=env,
        input="1\n1\n/help\n/quit\n",
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert result.returncode == 0, result.stderr
    assert "GPT-6.1 Sol" in result.stdout and "Chat and navigation" in result.stdout
    assert "No active chat" in result.stdout
    assert target.stat().st_mode & 0o777 == 0o700
    legacy = subprocess.run(
        [str(target), "backup", "--help"],
        cwd=work,
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert legacy.returncode == 0 and "--stopped" in legacy.stdout


def test_sources_reject_wildcards_and_urls_without_changing_saved_scope():
    PreferenceStore().save(Preferences())
    term = terminal()
    for value in ("https://example.edu/path", "*.example.edu", "example.edu:443"):
        with pytest.raises(ValueError):
            term.handle("/sources " + value)
        assert term.prefs.source_hosts == ["www.manchester.ac.uk"]
    term.handle("/sources Example.edu www.example.edu")
    assert terminal().prefs.source_hosts == ["example.edu", "www.example.edu"]


def test_provider_error_activity_never_contains_raw_diagnostics():
    from study_abroad.infrastructure.providers.errors import ProviderError

    fixture_prefs()
    term = terminal()
    term.handle("/new")

    class FailingModel(FixtureChatModel):
        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            raise ProviderError("provider_network_error", "raw-private-diagnostic")

    term.runtime.model = FailingModel()
    events = []
    with observe_activity(events.append), pytest.raises(ChatError):
        term.runtime.send(term.identifier, "Synthetic failure")
    assert any(event["phase"] == "error" for event in events)
    assert "raw-private-diagnostic" not in json.dumps(events)
    view = term.runtime.view(term.identifier)
    assert view["pending"] == ["model"]
    assert view["messages"][0]["data"]["content"] == "Synthetic failure"


def test_shared_synchronous_preparation_controls_inspect_then_explicitly_save():
    fixture_prefs()
    term = terminal()
    request = json.dumps({"source_url": URL, "allow_provisional": True})
    term.handle("/start-workflow " + request)
    view = term.runtime.view(term.identifier)
    assert view["workflow_summary"]["phase"] == "preview_ready"
    assert view["selected_application_id"] is None
    term.handle("/save-workflow")
    saved = term.runtime.view(term.identifier)
    assert saved["selected_application_id"]
    assert saved["workflow_summary"]["phase"] == "completed"
    term.handle("/status")
    # Direct preparation controls do not turn the read into a model conversation.
    assert term.runtime.view(term.identifier)["messages"] == []


def test_resume_model_menu_uses_active_route_not_saved_default(capsys):
    PreferenceStore().save(Preferences())
    term = terminal()
    term.handle("/new")
    identifier = term.identifier
    term.prefs = replace(term.prefs, provider="deepseek")
    term.store.save(term.prefs)
    resumed = terminal("")
    resumed.handle(f"/resume {identifier}")
    resumed.handle("/model")
    output = capsys.readouterr().out
    assert "Active chat route: " + SOL in output
    assert "New-chat default: deepseek:deepseek-flash:high" in output
    assert "GPT-6.1 Sol / high" in output and "GPT-6 Luna / high" in output
    assert resumed.runtime.route == SOL and resumed.prefs.provider == "deepseek"
    assert not resumed.runtime.view(identifier)["cloud_consent"]


def test_local_select_does_not_disclose_or_grant_cloud_consent(capsys):
    from study_abroad.application.preparation import preview_preparation, save_application

    PreferenceStore().save(Preferences())
    live = terminal()
    live.ensure_chat()
    draft = preview_preparation(json.loads((FIXTURES / "manchester.json").read_text()))
    application_id = save_application(draft, repository=live.runtime.applications)
    live.handle(f"/select {application_id}")
    view = live.runtime.view(live.identifier)
    assert view["selected_application_id"] == str(application_id)
    assert not view["cloud_consent"] and view["messages"] == []
    assert "Send this chat" not in capsys.readouterr().out
    live.read = reader("no")
    live.handle("Synthetic cloud operation")
    assert not live.runtime.view(live.identifier)["cloud_consent"]
    assert "Send this chat" in capsys.readouterr().out


def test_reasoning_history_is_local_opt_in_and_not_future_model_input(capsys):
    from study_abroad.infrastructure.local_activity import SummaryObserver

    fixture_prefs()
    term = terminal(
        "/thinking on",
        "first synthetic",
        "second synthetic",
        "/thinking off",
        "third synthetic",
        "/thinking",
        "/quit",
    )

    class ReasoningModel(FixtureChatModel):
        def _generate(self, messages, **kwargs):
            assert "LOCAL-ONLY-SUMMARY" not in str(messages)
            summary = SummaryObserver("fixture", "Synthetic public summary")
            summary.publish("block", "LOCAL-ONLY-SUMMARY\npassword=synthetic-secret")
            summary.finish()
            return ChatResult(
                generations=[ChatGeneration(message=AIMessage(content="Synthetic OK"))]
            )

    original = term.factory

    def runtime(**kwargs):
        result = original(**kwargs)
        result.model = ReasoningModel()
        return result

    term.factory = runtime
    assert not term.thinking
    term.run()
    events = ActivityHistory(term.runtime).read(term.identifier)
    summaries = [e for e in events if e["kind"] == "reasoning"]
    assert len(summaries) == 2
    assert all("LOCAL-ONLY-SUMMARY" in e["text"] for e in summaries)
    assert "synthetic-secret" not in json.dumps(events)
    assert "LOCAL-ONLY-SUMMARY" not in json.dumps(term.runtime.view(term.identifier)["messages"])
    assert "[reasoning-finish]" in capsys.readouterr().out
    restored = terminal()
    restored.handle(f"/resume {term.identifier}")
    assert not restored.thinking
    assert [
        e
        for e in ActivityHistory(restored.runtime).read(term.identifier)
        if e["kind"] == "reasoning"
    ] == summaries


def test_top_level_help_advertises_terminal_and_legacy_commands(capsys):
    from study_abroad.clients.lumio import main

    with pytest.raises(SystemExit) as stopped:
        main(["--help"])
    assert stopped.value.code == 0
    output = capsys.readouterr().out
    assert "--term" in output and "install-terminal" in output and "backup" in output
