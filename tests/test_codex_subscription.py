import json
import signal
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from types import SimpleNamespace

import pytest

from study_abroad.infrastructure.local_activity import observe_activity
from study_abroad.infrastructure.providers import codex_subscription as provider
from study_abroad.infrastructure.providers.codex_subscription import (
    CodexSubscriptionClient,
    SubscriptionError,
)

SCHEMA = {
    "type": "object",
    "properties": {"institution": {"type": "string"}},
    "required": ["institution"],
    "additionalProperties": False,
}
URL_SCHEMA = {
    "type": "object",
    "properties": {"urls": {"type": "array", "items": {"type": "string"}}},
    "required": ["urls"],
    "additionalProperties": False,
}


@pytest.fixture
def fake_cli(monkeypatch):
    calls = []
    killed = []
    settings = {
        "login": b"Logged in using ChatGPT\n",
        "login_status": 0,
        "status": 0,
        "diagnostic": b"",
        "events": b"",
        "human_prompt_echo": False,
        "after_wait": {},
        "content": b'{"institution":"Example University"}',
        "wait_error": None,
        "spawn_error": None,
    }
    monkeypatch.setattr(provider.shutil, "which", lambda name: "/usr/bin/codex")
    monkeypatch.setattr(provider.os, "killpg", lambda pid, sig: killed.append((pid, sig)))

    def popen(argv, **kwargs):
        if settings["spawn_error"]:
            raise settings["spawn_error"]
        is_login = "login" in argv
        call = {"argv": argv, **kwargs, "prompt": kwargs["stdin"].read()}
        calls.append(call)
        if is_login:
            kwargs["stdout"].write(settings["login"])
        else:
            kwargs["stderr"].write(settings["diagnostic"])
            kwargs["stdout"].write(settings["events"])
            if settings["human_prompt_echo"] and "--json" not in argv:
                kwargs["stderr"].write(call["prompt"])
            if settings["content"] is not None:
                output = Path(argv[argv.index("--output-last-message") + 1])
                output.write_bytes(settings["content"])
            call["schema"] = json.loads(Path(argv[argv.index("--output-schema") + 1]).read_text())
        kwargs["stdout"].flush()
        kwargs["stderr"].flush()

        class Process:
            pid = 424242

            def wait(self, timeout):
                if not is_login and settings["wait_error"] is not None:
                    raise settings["wait_error"]
                if not is_login:
                    late = settings["after_wait"]
                    settings["after_wait"] = {}
                    for stream, content in late.items():
                        if stream == "content":
                            Path(argv[argv.index("--output-last-message") + 1]).write_bytes(content)
                        else:
                            kwargs["stdout" if stream == "events" else "stderr"].write(content)
                    kwargs["stdout"].flush()
                    kwargs["stderr"].flush()
                return settings["login_status"] if is_login else settings["status"]

        return Process()

    monkeypatch.setattr(provider.subprocess, "Popen", popen)
    return settings, calls, killed


@pytest.fixture
def cli_clock(fake_cli, monkeypatch):
    clock = SimpleNamespace(now=0.0, model_delay=0.0, login_delay=0.0)
    monkeypatch.setattr(provider, "time", SimpleNamespace(monotonic=lambda: clock.now))
    original = provider.subprocess.Popen

    def spawn(argv, **kwargs):
        process = original(argv, **kwargs)
        wait = process.wait
        elapsed = 0.0
        delay = clock.login_delay if "login" in argv else clock.model_delay

        def delayed_wait(timeout):
            nonlocal elapsed
            advance = min(timeout, max(0, delay - elapsed))
            clock.now += advance
            elapsed += advance
            if elapsed < delay:
                raise subprocess.TimeoutExpired(argv, timeout)
            return wait(timeout)

        process.wait = delayed_wait
        return process

    monkeypatch.setattr(provider.subprocess, "Popen", spawn)
    return clock


def complete(client=None, **kwargs):
    return (client or CodexSubscriptionClient()).complete(
        system_prompt="Extract institution from supplied public excerpt.",
        payload={"excerpt": "Example University"},
        schema=SCHEMA,
        **kwargs,
    )


@pytest.mark.parametrize("model", ["gpt-6-luna", "gpt-6.1-sol", "gpt-6.3-astra"])
def test_default_response_wait_completes_past_both_old_deadlines(fake_cli, cli_clock, model):
    _, calls, killed = fake_cli
    cli_clock.model_delay = 601
    client = CodexSubscriptionClient(model=model)
    assert client.timeout_seconds is None
    assert complete(client) == {"institution": "Example University"}
    assert cli_clock.now == 601
    assert len(calls) == 2
    assert killed == []


@pytest.mark.parametrize("field", ["timeout_seconds", "login_timeout_seconds"])
@pytest.mark.parametrize(
    "value", [0, -1, float("nan"), float("inf"), -float("inf"), True, False, "120", []]
)
def test_timeouts_reject_invalid_numeric_values(field, value):
    with pytest.raises(ValueError):
        CodexSubscriptionClient(**{field: value})


def test_only_model_timeout_accepts_none():
    assert CodexSubscriptionClient(timeout_seconds=None).timeout_seconds is None
    with pytest.raises(ValueError):
        CodexSubscriptionClient(login_timeout_seconds=None)


@pytest.mark.parametrize("timeout", [1, 0.5])
def test_deliberate_positive_deadline_overrides_complete(fake_cli, cli_clock, timeout):
    cli_clock.model_delay = 0.1
    assert complete(CodexSubscriptionClient(timeout_seconds=timeout)) == {
        "institution": "Example University"
    }


def test_login_remains_bounded_with_unlimited_model_wait(fake_cli, cli_clock):
    _, calls, killed = fake_cli
    cli_clock.login_delay = 11
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == "provider_timeout"
    assert len(calls) == 1
    assert "login" in calls[0]["argv"]
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]
    assert cli_clock.now == 11


@pytest.mark.parametrize("selected_model", ["gpt-6-luna", "gpt-6.1-sol", "gpt-6.3-astra"])
def test_subscription_uses_exact_model_auth_and_disabled_tools_without_shell(
    fake_cli, monkeypatch, selected_model
):
    _, calls, _ = fake_cli
    monkeypatch.setenv("OPENAI_API_KEY", "must-not-forward")
    monkeypatch.setenv("CODEX_API_KEY", "must-not-forward")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://must-not-forward.invalid")
    monkeypatch.setenv("HOME", "/example/home")
    monkeypatch.setenv("CODEX_HOME", "/example/codex")
    result = complete(CodexSubscriptionClient(model=selected_model))
    assert result == {"institution": "Example University"}
    assert len(calls) == 2
    login, execution = calls
    assert login["argv"] == [
        "/usr/bin/codex",
        "-c",
        'forced_login_method="chatgpt"',
        "login",
        "status",
    ]
    assert "--ignore-user-config" not in login["argv"]
    argv = execution["argv"]
    assert argv[argv.index("-m") + 1] == selected_model
    assert 'model_reasoning_effort="high"' in argv
    assert 'model_provider="openai"' in argv
    assert 'forced_login_method="chatgpt"' in argv
    assert 'web_search="disabled"' in argv
    assert "project_doc_max_bytes=0" in argv
    assert argv[argv.index("-s") + 1] == "read-only"
    assert argv[1:3] == ["--no-daemon", "exec"]
    assert "--ignore-user-config" in argv
    assert "--ignore-rules" not in argv
    assert "--ephemeral" in argv
    assert "--json" in argv
    assert "--skip-git-repo-check" in argv
    disabled = {argv[i + 1] for i, argument in enumerate(argv) if argument == "--disable"}
    assert {
        "shell_tool",
        "unified_exec",
        "apps",
        "plugins",
        "hooks",
        "memories",
        "multi_agent",
        "computer_use",
        "browser_use",
        "code_mode_host",
        "image_generation",
        "view_image",
    } <= disabled
    assert execution["schema"] == SCHEMA
    for call in calls:
        assert call["shell"] is False
        assert call["start_new_session"] is True
        assert call["env"]["HOME"] == "/example/home"
        assert call["env"]["CODEX_HOME"] == "/example/codex"
        assert not {"OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"} & call["env"].keys()
        assert not call["cwd"].exists()  # ephemeral workspace cleaned up on return
    assert execution["prompt"].startswith(provider._PREFIX.encode())
    assert execution["prompt"].index(b"TASK INSTRUCTIONS") < execution["prompt"].index(b"TASK DATA")
    assert b"Example University" in execution["prompt"]


def test_missing_cli_stops_before_dispatch(fake_cli, monkeypatch):
    _, calls, _ = fake_cli
    monkeypatch.setattr(provider.shutil, "which", lambda name: None)
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == "subscription_unavailable"
    assert calls == []


def test_existing_proxy_settings_are_forwarded_only_to_native_cli(fake_cli, monkeypatch):
    _, calls, _ = fake_cli
    proxy_names = (
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
    )
    for name in proxy_names:
        monkeypatch.setenv(name, f"synthetic-private-route-{name}")
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-private-key")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://synthetic-private-endpoint.invalid")
    complete()
    for call in calls:
        for name in proxy_names:
            assert call["env"][name] == f"synthetic-private-route-{name}"
        assert "OPENAI_API_KEY" not in call["env"]
        assert "OPENAI_BASE_URL" not in call["env"]
        assert all("respect_system_proxy" not in argument for argument in call["argv"])


@pytest.mark.parametrize(
    "login,status", [(b"Not logged in", 1), (b"Logged in using API key: secret", 0)]
)
def test_missing_chatgpt_login_never_attempts_model_or_api_fallback(fake_cli, login, status):
    settings, calls, _ = fake_cli
    settings.update(login=login, login_status=status)
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == "subscription_unavailable"
    assert "secret" not in str(error.value)
    assert len(calls) == 1


@pytest.mark.parametrize(
    "diagnostic,code",
    [
        (b"private provider failure", "provider_failure"),
        (b"private payload: usage limit reached", "subscription_quota_exceeded"),
        (b"private payload: insufficient_quota", "subscription_quota_exceeded"),
        (b"private payload: error sending request", "provider_network_error"),
        (b"private payload: proxy authentication required", "provider_network_error"),
        (b"private payload: model_not_found", "subscription_model_unavailable"),
        (
            b"private: model is not supported when using Codex with a ChatGPT account",
            "subscription_model_unavailable",
        ),
        (b"private payload: unexpected argument --invalid", "provider_configuration_error"),
        (b"private payload: error loading config", "provider_configuration_error"),
    ],
)
def test_failure_is_sanitized_and_has_no_fallback(fake_cli, diagnostic, code):
    settings, calls, _ = fake_cli
    settings.update(status=1, diagnostic=diagnostic)
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == code
    assert "private" not in str(error.value)
    assert "fallback" in str(error.value)
    assert len(calls) == 2


@pytest.mark.parametrize(
    "content", [b"not json private payload", b"[]", b"null", b'{"x":NaN}', None]
)
def test_invalid_or_missing_json_output_is_safe_failure(fake_cli, content):
    settings, _, _ = fake_cli
    settings["content"] = content
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == "invalid_provider_output"
    assert "private payload" not in str(error.value)


def test_adapter_leaves_domain_validation_to_caller(fake_cli):
    settings, _, _ = fake_cli
    settings["content"] = b'{"unexpected":"field"}'
    assert complete() == {"unexpected": "field"}


def test_oversize_output_stops_owned_process_tree(fake_cli):
    settings, _, killed = fake_cli
    settings["content"] = b" " * (provider.MAX_OUTPUT_BYTES + 1)
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == "invalid_provider_output"
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


def test_oversize_diagnostics_stops_without_reading_unbounded_logs(fake_cli):
    settings, _, killed = fake_cli
    settings["diagnostic"] = b"private" * provider.MAX_DIAGNOSTIC_BYTES
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == "provider_failure"
    assert "private" not in str(error.value)
    assert killed


def test_long_allowed_chat_uses_machine_mode_without_human_prompt_echo(fake_cli):
    settings, calls, killed = fake_cli
    settings["human_prompt_echo"] = True
    result = CodexSubscriptionClient(model="gpt-6.1-sol", context_scope="chat").complete(
        system_prompt="Interpret only this synthetic chat.",
        payload={"messages": [{"role": "human", "content": "synthetic " * 20_000}]},
        schema=SCHEMA,
    )
    assert result == {"institution": "Example University"}
    assert provider.MAX_DIAGNOSTIC_BYTES < len(calls[-1]["prompt"]) < provider.MAX_INPUT_BYTES
    assert "--json" in calls[-1]["argv"]
    assert killed == []


def test_allowed_response_event_can_exceed_stderr_diagnostic_limit(fake_cli):
    settings, _, killed = fake_cli
    # Machine events wrap the same final JSON as a string: encoded events may
    # exceed both the diagnostic limit and the raw final-file byte count.
    result = {"institution": 'quoted \\"\\n' * 14_000}
    settings["content"] = json.dumps(result).encode()
    settings["events"] = (
        json.dumps(
            {
                "type": "item.completed",
                "item": {"type": "agent_message", "text": settings["content"].decode()},
            }
        ).encode()
        + b"\n"
    )
    assert provider.MAX_DIAGNOSTIC_BYTES < len(settings["content"]) <= provider.MAX_OUTPUT_BYTES
    assert len(settings["events"]) > len(settings["content"])
    assert complete() == result
    assert killed == []


@pytest.mark.parametrize(
    "marker,code",
    [
        ("usage_limit", "subscription_quota_exceeded"),
        ("model_not_found", "subscription_model_unavailable"),
        ("error sending request", "provider_network_error"),
        ("unexpected argument", "provider_configuration_error"),
    ],
)
def test_stdout_only_machine_errors_keep_safe_failure_classification(fake_cli, marker, code):
    settings, calls, _ = fake_cli
    settings["status"] = 1
    settings["events"] = (
        json.dumps({"type": "error", "message": "private diagnostic " + marker}).encode() + b"\n"
    )
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == code
    assert "private" not in str(error.value)
    assert len(calls) == 2


def test_machine_event_stream_is_bounded_and_terminates_owned_tree(fake_cli):
    settings, _, killed = fake_cli
    settings["events"] = b"x" * (provider.MAX_EVENT_BYTES + 1)
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == "provider_failure"
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


@pytest.mark.parametrize(
    "stream,limit,code",
    [
        ("diagnostic", provider.MAX_DIAGNOSTIC_BYTES, "provider_failure"),
        ("events", provider.MAX_EVENT_BYTES, "provider_failure"),
        ("content", provider.MAX_OUTPUT_BYTES, "invalid_provider_output"),
    ],
)
def test_fast_exit_rechecks_every_output_limit_and_cleans_owned_tree(fake_cli, stream, limit, code):
    settings, _, killed = fake_cli
    settings["after_wait"] = {stream: b"x" * (limit + 1)}
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == code
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


@pytest.mark.parametrize(
    "marker,code",
    [
        ("error sending request", "provider_network_error"),
        ("usage_limit", "subscription_quota_exceeded"),
    ],
)
def test_stdout_only_machine_failure_classified_at_timeout(fake_cli, marker, code):
    settings, _, killed = fake_cli
    settings["events"] = json.dumps({"type": "error", "message": marker}).encode() + b"\n"
    settings["wait_error"] = subprocess.TimeoutExpired("codex", 0.01)
    with pytest.raises(SubscriptionError) as error:
        complete(CodexSubscriptionClient(timeout_seconds=0.01))
    assert error.value.code == code
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


@pytest.mark.parametrize("stream", ["events", "diagnostic"])
@pytest.mark.parametrize(
    "marker,code",
    [
        ("usage_limit", "subscription_quota_exceeded"),
        ("model_not_found", "subscription_model_unavailable"),
        ("invalid config", "provider_configuration_error"),
        ("error sending request", "provider_network_error"),
    ],
)
def test_terminal_failure_ends_unlimited_wait_without_retry(fake_cli, stream, marker, code):
    settings, calls, killed = fake_cli
    settings[stream] = (
        json.dumps({"type": "turn.failed", "error": {"message": "private " + marker}}).encode()
        if stream == "events"
        else ("error: private " + marker + "\n").encode()
    )
    settings["wait_error"] = subprocess.TimeoutExpired("synthetic", 0.05)
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == code
    assert "private" not in str(error.value)
    assert len(calls) == 2
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


@pytest.mark.parametrize("kind", ["agent_message", "reasoning", "command_execution"])
def test_error_words_in_ordinary_output_do_not_end_unlimited_wait(fake_cli, cli_clock, kind):
    settings, calls, killed = fake_cli
    text = "usage limit; model_not_found; invalid config; error sending request"
    settings["events"] = json.dumps({
        "type": "item.completed", "item": {"type": kind, "text": text, "output": text},
    }).encode() + b"\n"
    settings["diagnostic"] = ("user prompt: " + text + "\ntool output: " + text + "\n").encode()
    cli_clock.model_delay = 601
    assert complete() == {"institution": "Example University"}
    assert cli_clock.now == 601
    assert len(calls) == 2 and killed == []


def test_recoverable_reconnect_is_not_a_terminal_failure(fake_cli, cli_clock):
    settings, _, killed = fake_cli
    settings["events"] = json.dumps({
        "type": "error", "message": "Reconnecting... 1/5 (stream disconnected before completion)",
    }).encode() + b"\n"
    settings["diagnostic"] = b"error: error sending request; reconnecting 1/5\n"
    cli_clock.model_delay = 601
    assert complete() == {"institution": "Example University"}
    assert killed == []


def test_fragmented_terminal_event_after_a_poll_is_detected(fake_cli, monkeypatch):
    settings, calls, killed = fake_cli
    settings["events"] = b'{"type":"error","message":"usage_'
    original = provider.subprocess.Popen

    def spawn(argv, **kwargs):
        child = original(argv, **kwargs)
        if "login" in argv:
            return child
        waits = 0

        def wait(timeout):
            nonlocal waits
            waits += 1
            if waits == 1:
                kwargs["stdout"].write(b'limit"}')
                kwargs["stdout"].flush()
            raise subprocess.TimeoutExpired("synthetic", timeout)

        child.wait = wait
        return child

    monkeypatch.setattr(provider.subprocess, "Popen", spawn)
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == "subscription_quota_exceeded"
    assert len(calls) == 2
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


def test_timeout_terminates_the_owned_process_group(fake_cli, cli_clock):
    _, calls, killed = fake_cli
    cli_clock.model_delay = 121
    with pytest.raises(SubscriptionError) as error:
        complete(CodexSubscriptionClient(timeout_seconds=120))
    assert error.value.code == "provider_timeout"
    assert len(calls) == 2
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


def test_repeated_network_failures_classified_when_cli_hangs_until_timeout(fake_cli):
    settings, _, killed = fake_cli
    settings["wait_error"] = subprocess.TimeoutExpired("codex", 0.01)
    settings["diagnostic"] = b"private endpoint: error sending request; reconnecting"
    with pytest.raises(SubscriptionError) as error:
        complete(CodexSubscriptionClient(timeout_seconds=0.01))
    assert error.value.code == "provider_network_error"
    assert "private" not in str(error.value)
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


def test_cancellation_terminates_owned_tree_and_propagates(fake_cli, cli_clock):
    settings, _, killed = fake_cli
    cli_clock.model_delay = 601
    settings["wait_error"] = KeyboardInterrupt()
    # Reaping must not be interrupted again by the test double.
    original_terminate = provider._terminate

    def terminate(process):
        settings["wait_error"] = None
        original_terminate(process)

    with pytest.MonkeyPatch.context() as monkeypatch:
        monkeypatch.setattr(provider, "_terminate", terminate)
        with pytest.raises(KeyboardInterrupt):
            complete()
    assert killed == [(424242, signal.SIGTERM), (424242, signal.SIGKILL)]


def test_spawn_error_is_sanitized(fake_cli):
    settings, _, _ = fake_cli
    settings["spawn_error"] = OSError("private local path")
    with pytest.raises(SubscriptionError) as error:
        complete()
    assert error.value.code == "subscription_unavailable"
    assert "private" not in str(error.value)


def test_search_is_explicit_url_discovery_only(fake_cli):
    settings, calls, _ = fake_cli
    with pytest.raises(SubscriptionError, match="URL-only"):
        complete(web_search=True)
    assert calls == []
    settings["content"] = b'{"urls":["https://example.edu/programme"]}'
    result = CodexSubscriptionClient().complete(
        system_prompt="Find public official programme URLs only.",
        payload={"query": "example"},
        schema=URL_SCHEMA,
        web_search=True,
    )
    assert result == {"urls": ["https://example.edu/programme"]}
    assert 'web_search="live"' in calls[-1]["argv"]


@pytest.mark.parametrize("urls", [["file:///private"], ["https://user:secret@example.edu"], [None]])
def test_search_rejects_non_public_url_artifacts(fake_cli, urls):
    settings, _, _ = fake_cli
    settings["content"] = json.dumps({"urls": urls}).encode()
    with pytest.raises(SubscriptionError) as error:
        CodexSubscriptionClient().complete(
            system_prompt="Find URLs.",
            payload={},
            schema=URL_SCHEMA,
            web_search=True,
        )
    assert error.value.code == "invalid_provider_output"


def test_oversize_and_non_json_input_do_not_dispatch(fake_cli):
    _, calls, _ = fake_cli
    for payload in (
        {"bad": object()},
        {"bad": float("nan")},
        {"huge": "x" * provider.MAX_INPUT_BYTES},
    ):
        with pytest.raises(SubscriptionError) as error:
            CodexSubscriptionClient().complete(
                system_prompt="Extract.", payload=payload, schema=SCHEMA
            )
        assert error.value.code == "invalid_provider_request"
    assert calls == []


def test_only_recognized_summaries_arrive_before_provider_exits(fake_cli, monkeypatch):
    settings, calls, _ = fake_cli
    events = [
        {"type": "diagnostic", "text": "NATIVE-SECRET"},
        {"type": "item.updated", "item": {"type": "reasoning", "text": "UNSUPPORTED"}},
        {"type": "item.completed", "item": {"type": "command_execution", "text": "TOOL-SECRET"}},
        {
            "type": "item.completed",
            "item": {
                "id": "summary-1",
                "type": "reasoning",
                "text": "Provider summary\npassword=synthetic-secret\nsafe\x1b[2J",
                "content": "RAW-REASONING",
            },
        },
    ]
    settings["events"] = b"\n".join(json.dumps(e).encode() for e in events) + b"\n"
    arrived, release = Event(), Event()
    observed = []
    original = provider.subprocess.Popen

    def spawn(argv, **kwargs):
        process = original(argv, **kwargs)
        if "login" not in argv:
            wait = process.wait

            def blocked_wait(timeout):
                if not release.wait(timeout):
                    raise subprocess.TimeoutExpired(argv, timeout)
                return wait(timeout)

            process.wait = blocked_wait
        return process

    def receive(event):
        if event.get("kind") == "reasoning":
            observed.append(event)
            arrived.set()

    def run():
        with observe_activity(receive, summaries=True):
            return complete()

    monkeypatch.setattr(provider.subprocess, "Popen", spawn)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(run)
        try:
            assert arrived.wait(3)
            assert not pending.done()
            assert observed[0]["text"].startswith("Provider summary")
            assert "\\u001b" in observed[0]["text"]
            assert "[REDACTED]" in observed[0]["text"]
            assert all(
                secret not in json.dumps(observed)
                for secret in (
                    "NATIVE-SECRET",
                    "UNSUPPORTED",
                    "TOOL-SECRET",
                    "RAW-REASONING",
                    "synthetic-secret",
                )
            )
        finally:
            release.set()
        assert pending.result(timeout=3) == {"institution": "Example University"}
    assert 'model_reasoning_summary="concise"' in calls[-1]["argv"]


def test_summary_observation_disabled_keeps_normal_request_and_return(fake_cli):
    settings, calls, _ = fake_cli
    settings["events"] = (
        b'{"type":"item.completed","item":{"type":"reasoning","id":"r","text":"hidden"}}\n'
    )
    observed = []
    with observe_activity(observed.append):
        assert complete() == {"institution": "Example University"}
    assert not any(event["kind"] == "reasoning" for event in observed)
    assert not any("model_reasoning_summary" in arg for arg in calls[-1]["argv"])


def test_absent_summary_is_explicit_and_never_reflects_native_errors(fake_cli):
    settings, _, _ = fake_cli
    settings["events"] = b'{"type":"error","message":"private diagnostic"}\n'
    observed = []
    with observe_activity(observed.append, summaries=True):
        with pytest.raises(SubscriptionError) as error:
            complete()
    assert error.value.code == "provider_failure"
    assert "private diagnostic" not in str(error.value)
    observed = [event for event in observed if event["kind"] == "reasoning"]
    assert len(observed) == 1
    assert observed[0]["phase"] == "unavailable"
    assert "private diagnostic" not in json.dumps(observed)
