"""Synthetic native adapter → local spans → terminal/checkpoint journeys; no paid calls."""

import json
import os
import re
from dataclasses import replace
from itertools import count

import pytest
from langchain_core.tools import StructuredTool
from rich.cells import cell_len
from test_codex_subscription import complete
from test_codex_subscription import fake_cli as fake_cli
from test_lumio_terminal import SyntheticLive, fixture_prefs, terminal
from test_terminal_menu import read_until, spawn_pty

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import FixtureChatModel, SubscriptionChatModel
from study_abroad.clients.terminal import interactive
from study_abroad.clients.terminal.activity import ActivityHistory
from study_abroad.clients.terminal.preferences import Preferences, PreferenceStore
from study_abroad.clients.terminal.timeline import TurnTimeline, usage_lines
from study_abroad.infrastructure.local_activity import observe_activity
from study_abroad.infrastructure.providers.codex_subscription import CodexSubscriptionClient
from study_abroad.infrastructure.providers.deepseek import DeepSeekClient
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.tracing import trace_step


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("NO_COLOR", "1")


def native_frame(usage):
    return json.dumps({"type": "turn.completed", "usage": usage}).encode() + b"\n"


def summaries(term):
    return [
        e
        for e in ActivityHistory(term.runtime).read(term.identifier)
        if e["kind"] == "turn" and e["phase"] == "finish"
    ]


def test_native_usage_is_projected_without_thinking_and_without_double_counting(fake_cli):
    settings, calls, _ = fake_cli
    usage = {
        "input_tokens": 10,
        "cached_input_tokens": 8,
        "output_tokens": 0,
        "reasoning_output_tokens": 0,
    }
    settings["events"] = (
        b'{"type":"diagnostic","text":"NATIVE-PRIVATE"}\n'
        b'{"type":"item.completed","item":{"type":"reasoning",'
        b'"id":"r","text":"PRIVATE-THINKING"}}\n'
        + native_frame({**usage, "unknown": "PRIVATE-PAYLOAD"})
        + native_frame({"input_tokens": 999})
    )
    observed = []
    client = CodexSubscriptionClient()
    with observe_activity(observed.append), trace_step("agent.model", "llm"):
        complete(client)
    finished = [e for e in observed if e["kind"] == "model" and e["phase"] == "finish"]
    assert [e["leaf"] for e in finished] == [True, False]
    assert finished[0]["usage"] == usage and finished[1]["usage"] is None
    assert finished[0]["parent"] == finished[1]["span"]
    assert client.last_usage == usage
    assert not any(e["kind"] == "reasoning" for e in observed)
    assert not any("model_reasoning_summary" in arg for arg in calls[-1]["argv"])
    assert "PRIVATE" not in json.dumps(observed)


@pytest.mark.parametrize(
    "usage,expected",
    [
        (None, {}),
        ({}, {}),
        ({"output_tokens": 0}, {"output_tokens": 0}),
        ({"input_tokens": 4}, {"input_tokens": 4}),
        ({"cached_input_tokens": 3}, {}),
        ({"input_tokens": True}, {}),
        ({"output_tokens": "4"}, {}),
        ({"input_tokens": -1}, {}),
        ({"output_tokens": 1.5}, {}),
        ({"output_tokens": float("inf")}, {}),
        ({"input_tokens": float("nan")}, {}),
        ({"input_tokens": 2**53}, {}),
        ({"input_tokens": 2, "cached_input_tokens": 3}, {}),
        ({"output_tokens": 2, "reasoning_output_tokens": 3}, {}),
        ({"output_tokens": 5, "reasoning_output_tokens": False}, {}),
    ],
)
def test_native_counter_validation_reaches_local_events(fake_cli, usage, expected):
    settings, _, _ = fake_cli
    # Final JSONL frame without a newline is also bounded and recognized.
    settings["events"] = native_frame(usage).rstrip(b"\n")
    observed = []
    with observe_activity(observed.append):
        complete()
    assert observed[-1]["usage"] == expected


def test_native_usage_survives_failed_output_but_never_leaks_into_next_request(fake_cli):
    settings, _, _ = fake_cli
    settings["events"] = native_frame({"input_tokens": 12, "output_tokens": 0})
    settings["content"] = b"invalid JSON"
    client = CodexSubscriptionClient()
    observed = []
    with observe_activity(observed.append), pytest.raises(ProviderError):
        complete(client)
    assert observed[-1]["phase"] == "error"
    assert observed[-1]["usage"] == {"input_tokens": 12, "output_tokens": 0}
    settings["login_status"] = 1
    settings["login"] = b"Not logged in"
    with observe_activity(observed.append), pytest.raises(ProviderError):
        complete(client)
    assert observed[-1]["usage"] == {} and client.last_usage is None


@pytest.mark.parametrize(
    "usage,expected",
    [
        (
            {"input": 5, "cacheRead": 3, "cacheWrite": 2, "output": 0},
            {"input_tokens": 10, "cached_input_tokens": 3, "output_tokens": 0},
        ),
        ({"output": 0}, {"output_tokens": 0}),
        ({"input": 5, "cacheRead": 3, "output": 2}, {"output_tokens": 2}),
        ({"input": True, "cacheRead": 0, "cacheWrite": 0, "output": 2}, {}),
        ({"input": 1, "cacheRead": -1, "cacheWrite": 0, "output": 2}, {}),
        ({"input": 2**53 - 1, "cacheRead": 1, "cacheWrite": 0, "output": 2}, {}),
        ({"output": 2, "reasoning_output_tokens": 1}, {"output_tokens": 2}),
    ],
)
def test_omp_usage_is_disjoint_and_reasoning_is_not_inferred(
    tmp_path, monkeypatch, usage, expected
):
    client = DeepSeekClient(ledger_path=tmp_path / "ledger")
    monkeypatch.setattr(
        client,
        "_invoke_request",
        lambda *args: {
            "provider": "deepseek",
            "model": "deepseek-flash",
            "stop_reason": "stop",
            "content": '{"ok":true}',
            "usage": usage,
        },
    )
    events = []
    with observe_activity(events.append):
        client.complete(system_prompt="Synthetic", payload={}, schema={})
    assert events[-1]["usage"] == expected


def test_deepseek_usage_on_length_failure_and_reset_before_next_failure(tmp_path, monkeypatch):
    client = DeepSeekClient(ledger_path=tmp_path / "ledger")
    monkeypatch.setattr(
        client,
        "_invoke_request",
        lambda *args: {
            "provider": "deepseek",
            "model": "deepseek-flash",
            "stop_reason": "length",
            "content": "private truncated response",
            "usage": {"output": 9},
        },
    )
    events = []
    with observe_activity(events.append), pytest.raises(ProviderError):
        client.complete(system_prompt="Synthetic", payload={}, schema={})
    assert events[-1]["usage"] == {"output_tokens": 9}
    with observe_activity(events.append), pytest.raises(ProviderError):
        client.complete(system_prompt="Synthetic", payload={}, schema={}, web_search=True)
    assert client.last_usage is None and events[-1]["usage"] == {}
    assert "private truncated response" not in json.dumps(events)


def native_terminal(fake_cli, tmp_path, monkeypatch, *, tool_ok=True, tool_commentary=""):
    settings, _, _ = fake_cli
    fixture_prefs()
    term = terminal()
    term.handle("/new")
    client = CodexSubscriptionClient(context_scope="chat", model="gpt-6.1-sol")
    original = client._complete
    native_calls = []

    def request(**kwargs):
        after_tool = kwargs["payload"]["messages"][-1]["role"] == "tool"
        native_calls.append(after_tool)
        decision = {
            "message": "**Synthetic answer**" if after_tool else tool_commentary,
            "tool_call": None if after_tool else {"name": "lookup", "arguments_json": "{}"},
            "conversation_title": None,
        }
        usage = (
            {
                "input_tokens": 20,
                "cached_input_tokens": 10,
                "output_tokens": 8,
                "reasoning_output_tokens": 3,
            }
            if after_tool
            else {
                "input_tokens": 10,
                "cached_input_tokens": 4,
                "output_tokens": 0,
                "reasoning_output_tokens": 0,
            }
        )
        settings["content"] = json.dumps(decision).encode()
        settings["events"] = native_frame(usage)
        return original(**kwargs)

    monkeypatch.setattr(client, "_complete", request)
    nested = DeepSeekClient(ledger_path=tmp_path / "ledger")
    monkeypatch.setattr(
        nested,
        "_invoke_request",
        lambda *args: {
            "provider": "deepseek",
            "model": "deepseek-flash",
            "stop_reason": "stop",
            "content": '{"answer":"PRIVATE-TOOL-DETAIL"}',
            "usage": {"input": 5, "cacheRead": 3, "cacheWrite": 0, "output": 2},
        },
    )

    def lookup() -> dict:
        """Synthetic lookup containing another provider request."""
        nested.complete(system_prompt="Synthetic", payload={}, schema={})
        return (
            {"ok": True, "data": {"returned_count": 2, "answer": "PRIVATE-TOOL-DETAIL"}}
            if tool_ok
            else {"ok": False, "error": {"code": "source_not_found"}}
        )

    term.runtime.model = SubscriptionChatModel(client=client)
    term.runtime.tools = [StructuredTool.from_function(lookup)]
    return term, native_calls


def test_graph_tool_provider_graph_usage_chronology_reset_and_history(
    fake_cli, tmp_path, monkeypatch, capsys
):
    term, calls = native_terminal(fake_cli, tmp_path, monkeypatch)
    ticks = count(100, 0.1)
    monkeypatch.setattr(
        interactive,
        "TurnTimeline",
        lambda *args, **kwargs: TurnTimeline(*args, **kwargs, clock=lambda: next(ticks)),
    )
    capsys.readouterr()
    term.handle("Literal **synthetic question**")
    output = capsys.readouterr().out
    assert calls == [False, True]
    assert output.count("<model-status>") == 3  # Two graph models; one model inside the tool.
    assert output.index("<human-message>") < output.index("<tool-call>")
    assert output.index("<tool-call>") < output.index("<tool-message>")
    assert (
        output.index("<tool-message>")
        < output.index("<ai-message>")
        < output.index("<turn-status>")
    )
    assert "**synthetic question**" in output and "**Synthetic answer**" not in output
    assert "PRIVATE-TOOL-DETAIL" not in output
    assert "Input: 38" in output and "Output: 10" in output and "Cached input: 17" in output
    assert "Reasoning: 3 (partial: 2/3 calls)" in output
    summary = summaries(term)[-1]
    assert summary["status"] == "completed" and summary["usage"]["calls"] == 3
    events = ActivityHistory(term.runtime).read(term.identifier)
    assert [e["elapsed"] for e in events] == sorted(e["elapsed"] for e in events)
    assert events[0]["elapsed"] < 1 and summary["elapsed"] > events[0]["elapsed"]
    assert "PRIVATE-TOOL-DETAIL" not in json.dumps(events)
    assert all("args" not in e and "result" not in e and "content" not in e for e in events)
    original = term.runtime.view(term.identifier)["messages"]
    for message in original:
        assert message["data"].get("usage_metadata") is None
        assert "elapsed" not in message["data"]
        assert not {"usage", "elapsed", "turn"}.intersection(
            message["data"].get("additional_kwargs", {})
        )
    term.handle("/history")
    history = capsys.readouterr().out
    assert history.count("<human-message>") == history.count("<ai-message>") == 1
    assert history.count("<turn-status>") == 1 and "Input: 38" in history
    term.handle("/activity")
    assert calls == [False, True] and len(summaries(term)) == 1
    capsys.readouterr()
    term.runtime.model = SyntheticLive()
    term.handle("next synthetic request")
    second = summaries(term)[-1]
    assert second["turn"] != summary["turn"] and second["usage"]["calls"] == 1
    assert all(value == 0 for value in second["usage"]["coverage"].values())
    assert "Input: not reported" in capsys.readouterr().out
    assert all(
        e["elapsed"] < summary["elapsed"]
        for e in ActivityHistory(term.runtime).read(term.identifier)
        if e["turn"] == second["turn"]
    )


def test_returned_tool_failure_is_not_completed(fake_cli, tmp_path, monkeypatch, capsys):
    term, _ = native_terminal(fake_cli, tmp_path, monkeypatch, tool_ok=False)
    term.handle("Synthetic lookup")
    output = capsys.readouterr().out
    assert "<tool-message> lookup · failed · source_not_found" in output
    event = next(
        e
        for e in ActivityHistory(term.runtime).read(term.identifier)
        if e["kind"] == "tool" and e["phase"] == "error"
    )
    assert event["code"] == "source_not_found"
    assert summaries(term)[-1]["usage"]["calls"] == 3


def test_pending_rejected_continue_and_stop_are_separate_requests(capsys):
    fixture_prefs()
    term = terminal()
    term.handle("/new")
    term.runtime.interrupt_after = ["model"]
    term.handle("list")
    assert summaries(term)[-1]["status"] == "pending"
    checkpoint = term.runtime.view(term.identifier)["messages"]
    with pytest.raises(ChatError, match="pending work"):
        term.handle("Retained unsent draft")
    rejected = summaries(term)[-1]
    assert rejected["status"] == "rejected" and rejected["usage"]["calls"] == 0
    assert term.draft == "Retained unsent draft"
    assert term.runtime.view(term.identifier)["messages"] == checkpoint
    term.runtime.interrupt_after = None
    capsys.readouterr()
    term.handle("/continue")
    output = capsys.readouterr().out
    recovery = summaries(term)[-1]
    assert recovery["scope"] == "/continue" and recovery["status"] == "completed"
    assert recovery["usage"]["calls"] == 1
    assert "<human-message>" not in output and "<request-status>" in output
    term.handle("/stop")
    assert summaries(term)[-1]["status"] == "stopped"
    assert term.draft == "Retained unsent draft"


@pytest.mark.parametrize(
    "error,status", [(KeyboardInterrupt, "interrupted"), (ProviderError, "failed")]
)
def test_interrupted_and_failed_requests_keep_recovery_and_do_not_reuse_usage(error, status):
    fixture_prefs()
    term = terminal()
    term.handle("/new")

    class Failing(FixtureChatModel):
        def _generate(self, messages, **kwargs):
            if error is KeyboardInterrupt:
                raise KeyboardInterrupt
            raise ProviderError("provider_timeout", "Synthetic timeout")

    term.runtime.model = Failing()
    with pytest.raises((KeyboardInterrupt, ChatError)):
        term.handle("Accepted synthetic request")
    summary = summaries(term)[-1]
    assert summary["status"] == status and summary["pending"]
    assert term.draft is None
    term.runtime.model = SyntheticLive()
    term.handle("/continue")
    assert summaries(term)[-1]["status"] == "completed"
    assert summaries(term)[-1]["usage"]["calls"] == 1


def test_declined_send_has_no_model_invocation_or_human_checkpoint():
    PreferenceStore().save(Preferences())
    term = terminal("0")
    term.handle("Retained draft")
    assert term.draft == "Retained draft"
    assert term.runtime.view(term.identifier)["messages"] == []
    assert summaries(term)[-1]["status"] == "rejected"
    assert summaries(term)[-1]["usage"]["calls"] == 0


def test_activity_off_keeps_messages_summary_and_old_history_without_invented_times(capsys):
    prefs = fixture_prefs()
    term = terminal()
    term.prefs = replace(prefs, activity=False)
    term.handle("/new")
    # A pre-timeline session remains untimed, not included in future usage.
    term.runtime.send(term.identifier, "old synthetic request")
    capsys.readouterr()
    term.handle("/history")
    old = capsys.readouterr().out
    assert "You:" in old and "<turn-status>" not in old and "00.00" not in old
    term.handle("list")
    output = capsys.readouterr().out
    assert "<human-message>" in output and "<ai-message>" in output and "<turn-status>" in output
    assert "<model-status>" not in output and "<tool-call>" not in output
    term.handle("/history")
    history = capsys.readouterr().out
    assert history.count("old synthetic request") == 1
    assert history.count("<turn-status>") == 1
    assert summaries(term)[-1]["usage"]["calls"] == 2


def test_usage_summary_differentiates_zero_missing_and_partial(fake_cli):
    settings, _, _ = fake_cli
    events = []
    timeline = TurnTimeline(lambda event, **_: events.append(event), route="Synthetic")
    with observe_activity(timeline.observe):
        settings["events"] = native_frame({"input_tokens": 0, "output_tokens": 0})
        complete()
        settings["events"] = b""
        complete()
    timeline.finish("completed")
    text = "\n".join(usage_lines(events[-1]["usage"]))
    assert "Input: 0 (partial: 1/2 calls)" in text and "Output: 0 (partial: 1/2 calls)" in text
    assert "Cached input: not reported" in text and "Reasoning: not reported" in text


@pytest.mark.parametrize("rows,columns", [(24, 80), (20, 60)])
@pytest.mark.parametrize("mode", ["color", "no-color", "dumb"])
def test_actual_pty_native_usage_timeline(tmp_path, rows, columns, mode):
    script = r'''
import json, sys
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch
from langchain_core.tools import StructuredTool
from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.clients.terminal.interactive import SafeOutput, Terminal
from study_abroad.infrastructure.providers.codex_subscription import CodexSubscriptionClient
requests = 0

def spawn(argv, **kwargs):
    global requests
    if 'login' in argv:
        kwargs['stdout'].write(b'Logged in using ChatGPT\n')
    else:
        requests += 1
        data = {'message':'**Synthetic reply** &#x202e; safe' if requests == 2 else '',
                'tool_call':None if requests == 2 else {
                    'name':'lookup','arguments_json':'{}'},
                'conversation_title':None}
        Path(argv[argv.index('--output-last-message')+1]).write_text(json.dumps(data))
        kwargs['stdout'].write(json.dumps({'type':'turn.completed','usage':{
            'input_tokens':1000 if requests == 1 else 240,
            'cached_input_tokens':600 if requests == 1 else 200,
            'output_tokens':100 if requests == 1 else 80,
            'reasoning_output_tokens':0}}).encode()+b'\n')
    kwargs['stdout'].flush()
    class Process:
        def wait(self, timeout): return 0
    return Process()

def lookup():
    """Synthetic saved-record lookup."""
    return {'ok':True,'data':{'returned_count':2}}

with (
    patch('study_abroad.infrastructure.providers.codex_subscription.shutil.which',
          return_value='/synthetic/codex'),
    patch('study_abroad.infrastructure.providers.codex_subscription.subprocess.Popen',
          side_effect=spawn),
):
    with redirect_stdout(SafeOutput(sys.stdout)):
        term = Terminal(read=lambda _: '')
        term.ensure_chat()
        term.runtime.model = SubscriptionChatModel(client=CodexSubscriptionClient(
            context_scope='chat', model='gpt-6.1-sol'))
        term.runtime.tools = [StructuredTool.from_function(lookup)]
        term.runtime.consent(term.identifier, granted=True)
        term.handle('Literal **human input**')
print('TIMELINE_COMPLETE', flush=True)
'''
    env = {"NO_COLOR": "1"} if mode == "no-color" else {"TERM": "dumb"} if mode == "dumb" else {}
    process, master, slave = spawn_pty(script, tmp_path, rows, columns, env)
    try:
        output = read_until(master, b"TIMELINE_COMPLETE")
        assert process.wait(timeout=3) == 0 and b"Traceback" not in output
        if mode != "color":
            assert b"\x1b" not in output
        visible = re.sub(rb"\x1b\[[0-9;]*m", b"", output).decode().replace("\r", "")
        assert visible.count("<model-status>") == 2
        assert "<tool-call> lookup" in visible and "<tool-message> lookup" in visible
        assert "Literal **human input**" in visible and "**Synthetic reply**" not in visible
        assert "<ai-message>" in visible and "<turn-status>" in visible
        assert "Input: 1,240" in visible and "Cached input: 800" in visible
        assert "Reasoning: 0" in visible
        assert "\u202e" not in visible and "\\u202e" in visible
        assert b"\x1b]8;" not in output
        assert all(cell_len(line) <= columns - 1 for line in visible.splitlines())
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=3)
        os.close(master)
        os.close(slave)


def test_synchronous_controls_scope_usage_to_request_not_chat_turn(fake_cli, monkeypatch, capsys):
    settings, _, _ = fake_cli
    settings["events"] = native_frame({"input_tokens": 7, "output_tokens": 0})
    fixture_prefs()
    term = terminal()
    term.handle("/new")

    def control(*args, **kwargs):
        complete()
        print('{"ok":false,"error":{"code":"source_not_found"}}')
        return True

    monkeypatch.setattr(interactive, "run_task_control", control)
    capsys.readouterr()
    term.handle('/start-workflow {"source_url":"https://example.edu/synthetic"}')
    output = capsys.readouterr().out
    summary = summaries(term)[-1]
    assert summary["scope"] == "/start-workflow" and summary["status"] == "request finished"
    assert summary["usage"]["totals"]["input_tokens"] == 7
    assert "<request-status>" in output and "<turn-status>" not in output
    assert "<human-message>" not in output
    assert term.runtime.view(term.identifier)["messages"] == []


def test_stop_observed_during_model_is_not_reported_as_completed():
    fixture_prefs()
    term = terminal()
    term.handle("/new")

    class Stopping(FixtureChatModel):
        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            term.runtime.store.request_stop(
                term.identifier, route=term.runtime.route, policy=term.runtime.policy
            )
            return super()._generate(messages, stop=stop, run_manager=run_manager, **kwargs)

    term.runtime.model = Stopping()
    term.handle("Synthetic stop request")
    assert summaries(term)[-1]["status"] == "stopped"


def test_retained_groups_without_messages_follow_older_checkpoint_history(capsys):
    fixture_prefs()
    term = terminal()
    term.handle("/new")
    term.runtime.send(term.identifier, "Old conversation before recovery")
    with pytest.raises(ChatError):
        term.handle("/continue")
    capsys.readouterr()
    term.handle("/history")
    output = capsys.readouterr().out
    assert output.index("Old conversation before recovery") < output.index("<request-status>")
    assert output.count("Old conversation before recovery") == 1


@pytest.mark.parametrize("stream", ["content", "diagnostic", "events"])
def test_completion_usage_after_wait_survives_other_output_bounds(fake_cli, stream):
    from study_abroad.infrastructure.providers import codex_subscription as native

    settings, _, _ = fake_cli
    usage = {"input_tokens": 12, "cached_input_tokens": 8, "output_tokens": 0}
    limit = {
        "content": native.MAX_OUTPUT_BYTES,
        "diagnostic": native.MAX_DIAGNOSTIC_BYTES,
        "events": native.MAX_EVENT_BYTES,
    }[stream]
    settings["after_wait"] = {"events": native_frame(usage), stream: b"x" * (limit + 1)}
    events = []
    with observe_activity(events.append), pytest.raises(ProviderError) as failure:
        complete()
    assert failure.value.code == (
        "invalid_provider_output" if stream == "content" else "provider_failure"
    )
    assert events[-1]["phase"] == "error"
    assert events[-1]["usage"] == ({} if stream == "events" else usage)


def test_rejected_send_follows_existing_shared_transcript(capsys):
    PreferenceStore().save(Preferences())
    term = terminal("0")
    runtime = term.ensure_chat()
    runtime.consent(term.identifier, granted=True)
    runtime.send(term.identifier, "Earlier shared-client message")
    before = runtime.view(term.identifier)["messages"]
    runtime.consent(term.identifier, granted=False)
    term.handle("Retained unsent draft")
    assert term.draft == "Retained unsent draft"
    assert runtime.view(term.identifier)["messages"] == before
    assert summaries(term)[-1]["status"] == "rejected"
    capsys.readouterr()
    term.handle("/history")
    history = capsys.readouterr().out
    assert history.index("Earlier shared-client message") < history.index("<request-status>")
    assert history.index("Synthetic reply") < history.index("<request-status>")


def test_history_omits_unpublished_tool_decision_prose(fake_cli, tmp_path, monkeypatch, capsys):
    commentary = "I will look up the programme now."
    term, _ = native_terminal(fake_cli, tmp_path, monkeypatch, tool_commentary=commentary)
    capsys.readouterr()
    term.handle("Synthetic lookup")
    live = capsys.readouterr().out
    assert commentary not in live
    assert any(
        message["data"]["content"] == commentary
        for message in term.runtime.view(term.identifier)["messages"]
    )
    term.handle("/history")
    history = capsys.readouterr().out
    assert commentary not in history
    assert history.count("Synthetic answer") == 1
    assert (
        history.index("<tool-call>")
        < history.index("<tool-message>")
        < history.index("<ai-message>")
    )

    term.resume(term.identifier)
    resumed = capsys.readouterr().out
    assert commentary not in resumed and "Synthetic answer" in resumed
