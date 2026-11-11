import json
import signal
import subprocess
from pathlib import Path

import pytest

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
            kwargs["stdout"].write(settings["diagnostic"])
            if settings["content"] is not None:
                output = Path(argv[argv.index("--output-last-message") + 1])
                output.write_bytes(settings["content"])
            call["schema"] = json.loads(Path(argv[argv.index("--output-schema") + 1]).read_text())

        class Process:
            pid = 424242

            def wait(self, timeout):
                if not is_login and settings["wait_error"] is not None:
                    raise settings["wait_error"]
                return settings["login_status"] if is_login else settings["status"]

        return Process()

    monkeypatch.setattr(provider.subprocess, "Popen", popen)
    return settings, calls, killed


def complete(client=None, **kwargs):
    return (client or CodexSubscriptionClient()).complete(
        system_prompt="Extract institution from supplied public excerpt.",
        payload={"excerpt": "Example University"},
        schema=SCHEMA,
        **kwargs,
    )


def test_subscription_uses_exact_model_auth_and_disabled_tools_without_shell(fake_cli, monkeypatch):
    _, calls, _ = fake_cli
    monkeypatch.setenv("OPENAI_API_KEY", "must-not-forward")
    monkeypatch.setenv("CODEX_API_KEY", "must-not-forward")
    monkeypatch.setenv("OPENAI_BASE_URL", "https://must-not-forward.invalid")
    monkeypatch.setenv("HOME", "/example/home")
    monkeypatch.setenv("CODEX_HOME", "/example/codex")
    result = complete()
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
    assert argv[argv.index("-m") + 1] == "gpt-6-luna"
    assert 'model_reasoning_effort="high"' in argv
    assert 'model_provider="openai"' in argv
    assert 'forced_login_method="chatgpt"' in argv
    assert 'web_search="disabled"' in argv
    assert "project_doc_max_bytes=0" in argv
    assert argv[argv.index("-s") + 1] == "read-only"
    assert "--ignore-user-config" in argv
    assert "--ignore-rules" not in argv
    assert "--ephemeral" in argv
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


def test_timeout_terminates_the_owned_process_group(fake_cli):
    settings, _, killed = fake_cli
    settings["wait_error"] = subprocess.TimeoutExpired("codex", 0.01)
    with pytest.raises(SubscriptionError) as error:
        complete(CodexSubscriptionClient(timeout_seconds=0.01))
    assert error.value.code == "provider_timeout"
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


def test_cancellation_terminates_owned_tree_and_propagates(fake_cli):
    settings, _, killed = fake_cli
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
