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
    term = terminal("bad", "3", "1", "2", "4", "0", "6", "0", "5", "0", "7")
    assert term.run() == 0
    output = capsys.readouterr().out
    assert "Choose a displayed number" in output
    assert "Selected ChatGPT subscription · GPT-6 Luna" in output
    assert "/new or /resume" in output and "/start-workflow" not in output
    assert SOL not in output and LUNA not in output and str(term.store.path) not in output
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
    assert "DeepSeek Flash · High (current)" in capsys.readouterr().out


def test_first_send_new_chat_and_resume_restore_recorded_route_policy(capsys):
    PreferenceStore().save(Preferences())
    term = terminal("1", "2")
    term.handle("Hello, not approved")
    old = term.identifier
    assert term.runtime.view(old)["messages"] == []
    term.handle("Hello, approved")
    assert term.runtime.view(old)["messages"] == []
    assert term.draft == "Hello, approved"
    term.handle("/send-draft")
    before = term.runtime.view(old)
    assert before["cloud_consent"]
    term.handle("/sources example.edu")
    term.read = reader("2", "2")
    term.handle("/model")
    switched = term.runtime.view(old)
    assert switched["route"] == LUNA and switched["messages"] == before["messages"]
    assert term.runtime.policy["source_hosts"] == ["www.manchester.ac.uk"]
    term.read = reader("1")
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
    assert "Allow AI for this chat?" in output and SOL not in output and LUNA not in output
    assert "Not sent" in output


def test_route_selection_cancel_and_busy_guard_leave_identity_and_prefs_unchanged():
    PreferenceStore().save(Preferences())
    term = terminal("1")
    term.handle("/new")
    original = term.runtime
    term.read = reader("2", "1")
    term.handle("/model")
    assert term.runtime is original and term.prefs.provider == "codex-subscription-sol"
    term.read = reader("2", "2")
    with original.store.claim(term.identifier), pytest.raises(ChatError) as error:
        term.handle("/model")
    assert error.value.code == "session_busy"
    assert term.runtime is original
    assert terminal().prefs.provider == "codex-subscription-sol"


def test_workspace_switch_detaches_approval_and_does_not_copy_chat(tmp_path):
    PreferenceStore().save(Preferences())
    term = terminal("2", "1")
    term.handle("Synthetic request")
    term.handle("/send-draft")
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
    term = terminal("7")
    term.run()
    term.handle(f"/workspace {tmp_path / 'reconnect'}")
    assert "malformed" in capsys.readouterr().out
    assert store.path.read_text() == damaged
    term.handle("/settings reset")
    restored, first = PreferenceStore().load()
    assert not first and restored.workspace == str(tmp_path / "reconnect")


def test_fixture_tool_loop_activity_and_inspection_survive_restart(capsys):
    fixture_prefs()
    term = terminal("1", f"inspect {URL} --provisional", "/tools", "/history", "/activity", "/quit")
    term.run()
    identifier = term.identifier
    view = term.runtime.view(identifier)
    assert any(m["type"] == "tool" for m in view["messages"])
    assert view["workflow_summary"]["phase"] == "preview_ready"
    output = capsys.readouterr().out
    assert "<model-status>" in output and "<tool-call> inspect_programme" in output
    assert "<tool-message> inspect_programme · completed" in output
    assert "Tool:" in output and "args:" in output and URL in output
    assert "Result:" in output and "source_mode" in output
    restored = terminal("2", "1", "/activity", "/tools", "/quit")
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
            assert "<model-status>" in stream.getvalue()
            assert not pending.done()
            model_finish.set()
            assert tool_entered.wait(3)
            output = stream.getvalue()
            assert "<tool-call> lookup" in output and "synthetic public source" not in output
            assert "<tool-message>" not in output
        finally:
            model_finish.set()
            tool_finish.set()
        view = pending.result(timeout=3)
    assert view["messages"][-1]["data"]["content"] == "Finished synthetic lookup"
    assert "<tool-message> lookup · completed" in stream.getvalue()
    assert "synthetic result" not in stream.getvalue()  # Details belong in /tools.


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
    term = terminal("1", "/does-not-exist", KeyboardInterrupt(), "/history", EOFError())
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
        input="5\n0\n7\n",
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert result.returncode == 0, result.stderr
    assert "GPT-6.1 Sol" in result.stdout and "/new or /resume" in result.stdout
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
    term = terminal("1")
    term.handle("/new")
    identifier = term.identifier
    term.prefs = replace(term.prefs, provider="deepseek")
    term.store.save(term.prefs)
    resumed = terminal("1", "0")
    resumed.handle(f"/resume {identifier}")
    resumed.handle("/model")
    output = capsys.readouterr().out
    assert SOL not in output and "deepseek:deepseek-flash:high" not in output
    assert "GPT-6.1 Sol · High (current)" in output and "GPT-6 Luna · High" in output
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
    assert "Allow AI for this chat?" not in capsys.readouterr().out
    live.read = reader("1")
    live.handle("Synthetic cloud operation")
    assert not live.runtime.view(live.identifier)["cloud_consent"]
    assert "Allow AI for this chat?" in capsys.readouterr().out


def test_reasoning_history_is_local_opt_in_and_not_future_model_input(capsys):
    from study_abroad.infrastructure.local_activity import SummaryObserver

    fixture_prefs()
    term = terminal(
        "1",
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
    assert "LOCAL-ONLY-SUMMARY" in capsys.readouterr().out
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


def test_returning_menu_and_settings_preserve_old_preferences_and_workspace(tmp_path, capsys):
    prefs = replace(
        Preferences(),
        workspace=str(tmp_path / "shared-web"),
        provider="deepseek",
        source_hosts=["example.edu"],
        activity=False,
    )
    store = PreferenceStore()
    store.save(prefs)
    original = store.path.read_bytes()
    term = terminal("3", "0", "4", "0", "6", "0", "7", "0")
    term.run()
    term.handle("/settings")
    assert term.identifier is None and term.runtime is None
    assert term.prefs == prefs and store.path.read_bytes() == original
    assert not prefs.active_workspace.exists()
    output = capsys.readouterr().out
    assert "DeepSeek (current)" in output
    assert "Connected" not in output and str(prefs.active_workspace) not in output
    assert '"workspace"' not in output and "telemetry" not in output


def test_new_menu_collects_consent_before_composer_and_first_hi_needs_no_prompt(capsys):
    PreferenceStore().save(Preferences())
    term = terminal("1", "2", "hi", "/quit")
    term.run()
    view = term.runtime.view(term.identifier)
    assert [m["data"]["content"] for m in view["messages"]] == ["hi", "Synthetic reply"]
    assert view["cloud_consent"] and term.draft is None
    output = capsys.readouterr().out
    assert output.count("Allow AI for this chat?") == 1
    assert "<human-message>" in output and "<ai-message>" in output
    assert "hi" in output and "Synthetic reply" in output
    assert "Type yes" not in output and SOL not in output


def test_decline_revoke_and_cancel_menus_keep_draft_until_explicit_send():
    PreferenceStore().save(Preferences())
    term = terminal("1")
    term.handle("Retain this message")
    identifier = term.identifier
    term.read = reader("0", "0", "0")
    term.handle("/settings")
    term.handle("/provider")
    term.handle("/menu")
    assert term.draft == "Retain this message"
    assert term.runtime.view(identifier)["messages"] == []
    term.read = reader("2")
    term.handle("/send-draft")  # Approval is NOT an implicit send.
    assert term.runtime.view(identifier)["messages"] == []
    term.handle("/send-draft")
    assert term.draft is None
    term.handle("/local-only")
    term.read = reader("2")
    term.handle("New retained message")
    assert term.draft == "New retained message"
    assert len(term.runtime.view(identifier)["messages"]) == 2
    term.read = reader("1")
    term.handle("/new")
    assert term.identifier != identifier and term.draft is None
    term.handle(f"/resume {identifier}")
    assert term.draft == "New retained message"


def test_model_back_returns_to_provider_and_enter_keeps_current_choices(capsys):
    prefs = replace(Preferences(), provider="codex-subscription")
    PreferenceStore().save(prefs)
    term = terminal("", "0", "", "")
    term.handle("/provider")
    assert term.prefs == prefs and term.identifier is None
    output = capsys.readouterr().out
    assert output.count("Access checked when you send") == 2
    assert "GPT-6 Luna · High (current)" in output


def test_short_help_all_commands_and_readable_sanitized_activity(capsys):
    fixture_prefs()
    term = terminal()
    term.handle("/help")
    short = capsys.readouterr().out
    assert len(short.splitlines()) <= 12 and "/help all" in short
    assert max(map(len, short.splitlines())) <= 58
    assert "/start-workflow" not in short
    term.handle("/help all")
    assert "/start-workflow" in capsys.readouterr().out
    stream = io.StringIO()
    with redirect_stdout(SafeOutput(stream)):
        term.show_activity({"kind": "tool", "phase": "start", "name": "list_applications"})
        term.show_activity(
            {
                "kind": "reasoning",
                "phase": "finish",
                "name": SOL,
                "label": "Thinking summary",
                "text": "Public summary\x1b[2J\npassword=private",
            }
        )
    output = stream.getvalue()
    assert "list_applications" in output and "Public summary" in output
    assert "\x1b" not in output and "password=private" not in output
    assert '"kind"' not in output and SOL not in output


def test_concise_consent_still_rejects_stale_revision(monkeypatch):
    PreferenceStore().save(Preferences())
    term = terminal()
    rt = term.ensure_chat()

    def changed_permission(_route):
        rt.consent(term.identifier, granted=False)
        return True

    monkeypatch.setattr(term, "disclose", changed_permission)
    with pytest.raises(ChatError) as error:
        term.approve()
    assert error.value.code == "consent_conflict"
    assert not rt.view(term.identifier)["cloud_consent"]


def test_resume_unapproved_pending_chat_never_replays_work(capsys):
    PreferenceStore().save(Preferences())
    term = terminal("2")
    term.handle("/new")
    rt = term.runtime
    rt.model = FixtureChatModel()
    rt.interrupt_after = ["model"]
    pending = rt.send(term.identifier, f"inspect {URL} --provisional")
    assert pending["pending"] == ["tools"]
    rt.consent(term.identifier, granted=False)
    resumed = terminal("1")
    resumed.handle(f"/resume {term.identifier}")
    view = resumed.runtime.view(term.identifier)
    assert view["messages"] == pending["messages"] and view["pending"] == ["tools"]
    assert not view["cloud_consent"]
    resumed.read = reader("2")
    resumed.handle(f"/resume {term.identifier}")
    view = resumed.runtime.view(term.identifier)
    assert view["cloud_consent"] and view["messages"] == pending["messages"]
    assert view["pending"] == ["tools"]
    assert "no automatic replay" in capsys.readouterr().out


def test_checkpointed_failure_is_recovered_without_resending_a_draft():
    from study_abroad.infrastructure.providers.errors import ProviderError

    fixture_prefs()
    term = terminal()
    term.handle("/new")

    class FailingModel(FixtureChatModel):
        def _generate(self, messages, **kwargs):
            raise ProviderError("provider_network_error", "Synthetic failure")

    term.runtime.model = FailingModel()
    with pytest.raises(ChatError):
        term.handle("A single request")
    assert term.draft is None
    assert term.runtime.view(term.identifier)["pending"] == ["model"]
    term.runtime.model = SyntheticLive()
    term.handle("/continue")
    before = term.runtime.view(term.identifier)["messages"]
    term.handle("/send-draft")
    assert term.runtime.view(term.identifier)["messages"] == before
    assert [m["data"]["content"] for m in before if m["type"] == "human"] == ["A single request"]


def test_pending_turn_rejection_keeps_genuinely_unsent_draft():
    fixture_prefs()
    term = terminal()
    term.handle("/new")
    term.runtime.interrupt_after = ["model"]
    term.runtime.send(term.identifier, f"inspect {URL} --provisional")
    before = term.runtime.view(term.identifier)["messages"]
    with pytest.raises(ChatError) as error:
        term.handle("A later request")
    assert error.value.code == "pending_turn"
    assert term.draft == "A later request"
    assert term.runtime.view(term.identifier)["messages"] == before


def test_unknown_send_status_blocks_resend_until_checkpoint_can_be_read(monkeypatch):
    from study_abroad.infrastructure.providers.errors import ProviderError

    fixture_prefs()
    term = terminal()
    term.handle("/new")
    rt = term.runtime
    original_view = rt.view
    attempts = []

    class FailingModel(FixtureChatModel):
        def _generate(self, messages, **kwargs):
            attempts.append(True)
            raise ProviderError("provider_network_error", "Synthetic failure")

    def unavailable_after_dispatch(identifier):
        if attempts:
            raise ChatError("session_storage_error", "Synthetic unavailable checkpoint")
        return original_view(identifier)

    monkeypatch.setattr(rt, "view", unavailable_after_dispatch)
    rt.model = FailingModel()
    with pytest.raises(ChatError):
        term.handle("Accepted once")
    assert term.draft == "Accepted once"
    term.handle("/send-draft")
    assert len(attempts) == 1
    monkeypatch.setattr(rt, "view", original_view)
    rt.model = SyntheticLive()
    term.handle("/continue")
    before = rt.view(term.identifier)["messages"]
    term.handle("/send-draft")
    assert term.draft is None
    assert rt.view(term.identifier)["messages"] == before


def test_duplicate_resume_labels_are_distinct_and_selected_context_is_visible(monkeypatch, capsys):
    fixture_prefs()
    term = terminal()
    identifiers = []
    for text in ("First context", "Second context"):
        term.handle("/new Same title")
        identifiers.append(term.identifier)
        term.runtime.model = SyntheticLive()
        term.runtime.send(term.identifier, text)
    labels = []

    def select(title, choices, **kwargs):
        assert title == "Saved chats"
        labels.extend(label for label, _ in choices)
        return identifiers[0]

    monkeypatch.setattr(term, "menu", select)
    capsys.readouterr()
    term.handle("/resume")
    output = capsys.readouterr().out
    assert len(set(labels)) == 2
    assert all(
        any(label.startswith(identifier[:8]) for label in labels) for identifier in identifiers
    )
    assert f"Resumed [{identifiers[0][:8]}]: Same title" in output
    assert "First context" in output and "Second context" not in output


def test_competing_identical_message_does_not_clear_rejected_draft(monkeypatch):
    fixture_prefs()
    term = terminal()
    term.handle("/new")
    rt = term.runtime
    rt.model = SyntheticLive()
    original_send = rt.send

    def competing_writer(identifier, message, **kwargs):
        original_send(identifier, message)  # Another client wins after our snapshot.
        return original_send(identifier, message, **kwargs)

    monkeypatch.setattr(rt, "send", competing_writer)
    with pytest.raises(ChatError) as error:
        term.handle("yes")
    assert error.value.code == "context_conflict"
    assert term.draft == "yes"
    assert [
        m["data"]["content"] for m in rt.view(term.identifier)["messages"] if m["type"] == "human"
    ] == ["yes"]
    monkeypatch.setattr(rt, "send", original_send)
    term.handle("/send-draft")
    assert term.draft is None
    messages = [m for m in rt.view(term.identifier)["messages"] if m["type"] == "human"]
    assert [m["data"]["content"] for m in messages] == ["yes", "yes"]
    assert messages[0]["data"]["id"] != messages[1]["data"]["id"]
