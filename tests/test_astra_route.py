"""The explicitly selected Astra route stays exact across offline orchestration."""

import argparse
import json
import subprocess
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError
from test_ai_settings import SOL, client, create, grant_consent, live, send
from test_preparation_graph import REQUEST

from study_abroad.agent.chat import ChatError
from study_abroad.application.ai_settings import RuntimeSettings
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.preparation_runtime import open_preparation_workflow
from study_abroad.application.research_jobs import ResearchConfiguration, ResearchJobs
from study_abroad.clients.terminal.chat import add_chat_commands
from study_abroad.clients.terminal.research_jobs import add_research_job_commands
from study_abroad.infrastructure.providers.codex_subscription import (
    CodexSubscriptionClient,
    SubscriptionError,
)

PROVIDER = "codex-subscription-astra"
MODEL = "gpt-6.3-astra"
ROUTE = f"codex-subscription:{MODEL}:high"
FIXTURES = Path(__file__).parent / "fixtures/programmes"


@pytest.fixture(autouse=True)
def no_provider_calls(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("A provider call escaped offline Astra coverage")

    monkeypatch.setattr(CodexSubscriptionClient, "_complete", forbidden)
    monkeypatch.setattr(CodexSubscriptionClient, "_run", forbidden)


def test_browser_settings_persist_exact_astra_and_keep_original_chats(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "study_abroad.application.ai_settings.shutil.which", lambda _: "/fake/codex"
    )
    sol = live(tmp_path)
    settings = RuntimeSettings(sol, runtime_factory=lambda provider: live(tmp_path, provider))
    with client(sol, settings) as c:
        old = create(c)
        choices = c.get("/api/settings/ai").json()["data"]["choices"]
        assert [choice["route"] for choice in choices[:3]] == [
            "codex-subscription:gpt-6-luna:high",
            SOL,
            ROUTE,
        ]
        astra = next(choice for choice in choices if choice["route"] == ROUTE)
        assert astra["model_label"] == "GPT-6.3 Astra"
        assert astra["reasoning"] == "high" and astra["selectable"]
        settings.save(ROUTE, 0)
        new = create(c)
        assert c.get(f"/api/chats/{new}").json()["data"]["route"] == ROUTE
        assert send(c, new, "Wait for consent").json()["error"]["code"] == "cloud_consent_required"
        grant_consent(c, new)
        assert send(c, new, "Use the selected model").status_code == 200
        assert c.get(f"/api/chats/{new}").json()["data"]["messages"][-1]["text"] == ROUTE
        assert settings.for_chat(old).route == SOL
        assert not settings.for_chat(old).store.get(old)["cloud_consent"]
    restarted = RuntimeSettings(live(tmp_path))
    assert restarted.get()["route"] == ROUTE
    assert restarted.for_chat(new).route == ROUTE
    assert restarted.for_chat(new).store.get(new)["cloud_consent"]
    assert restarted.for_chat(old).route == SOL


def test_astra_transition_requires_consent_and_preserves_history(tmp_path):
    sol, astra = live(tmp_path), live(tmp_path, PROVIDER)
    chat = sol.create(cloud_consent=True)["session_id"]
    sol.send(chat, "Retain this history")
    before = sol.view(chat)["messages"]
    with pytest.raises(ChatError, match="Confirm sending"):
        astra.transition_route(chat, expected_route=SOL)
    assert sol.store.get(chat)["route"] == SOL
    result = astra.transition_route(chat, expected_route=SOL, cloud_consent=True)
    assert result["route"] == ROUTE and result["cloud_consent"]
    assert result["messages"] == before
    returned = sol.transition_route(chat, expected_route=ROUTE, cloud_consent=True)
    assert returned["route"] == SOL and returned["messages"] == before


@pytest.mark.parametrize("code", ["subscription_quota_exceeded", "subscription_model_unavailable"])
def test_astra_provider_errors_never_fall_back(tmp_path, monkeypatch, code):
    selected = []

    def unavailable(self, **kwargs):
        selected.append(self.model)
        raise SubscriptionError(code, "Synthetic selected-model failure")

    monkeypatch.setattr(CodexSubscriptionClient, "_complete", unavailable)
    rt = create_chat_runtime(workspace=tmp_path, provider=PROVIDER, source_hosts=["example.edu"])
    chat = rt.create(cloud_consent=True)["session_id"]
    with pytest.raises(ChatError) as error:
        rt.send(chat, "Retain this request")
    assert error.value.code == code
    assert selected == [MODEL]
    assert rt.view(chat)["pending"] == ["model"]
    assert rt.store.get(chat)["route"] == ROUTE


def test_research_and_preparation_capture_astra_without_dispatch(tmp_path):
    rt = create_chat_runtime(workspace=tmp_path, provider=PROVIDER, source_hosts=["example.edu"])
    chat = rt.create(cloud_consent=True)["session_id"]
    configuration = ResearchConfiguration.capture(
        tmp_path, provider=PROVIDER, source_hosts=["example.edu"]
    )
    jobs = ResearchJobs(tmp_path, configuration)
    result = jobs.perform("enqueue", chat_id=chat, request=REQUEST, action_id="astra-job")
    assert result["ok"], result
    assert result["data"]["session_route"] == ROUTE
    assert result["data"]["configuration"]["provider"] == PROVIDER
    assert (
        ResearchConfiguration.model_validate_json(configuration.model_dump_json()) == configuration
    )
    tasks = jobs.tasks_factory(tmp_path, configuration)
    assert tasks.inspection_service.backend.client.model == MODEL
    assert tasks.inspection_service.backend.client.route == ROUTE
    assert tasks.inspection_service.backend.search is None
    with open_preparation_workflow(
        tmp_path, provider=PROVIDER, source_hosts=["example.edu"]
    ) as workflow:
        assert workflow.inspection_service.backend.client.route == ROUTE
    sol = live(tmp_path)
    other = sol.create(cloud_consent=True)["session_id"]
    mismatch = jobs.perform("enqueue", chat_id=other, request=REQUEST, action_id="mismatched-job")
    assert not mismatch["ok"] and mismatch["error"]["code"] == "session_mode_mismatch"


def test_fixture_settings_and_composition_cannot_enable_astra(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "study_abroad.application.ai_settings.shutil.which", lambda _: "/fake/codex"
    )
    rt = create_chat_runtime(workspace=tmp_path, provider="fixture", fixtures=FIXTURES)
    settings = RuntimeSettings(rt)
    assert not next(c for c in settings.choices() if c["route"] == ROUTE)["selectable"]
    with pytest.raises(ChatError) as error:
        settings.save(ROUTE, 0)
    assert error.value.code == "route_unavailable"
    with pytest.raises(ChatError) as error:
        settings.for_route(ROUTE)
    assert error.value.code == "session_mode_mismatch"
    with pytest.raises(ChatError) as error:
        create_chat_runtime(workspace=tmp_path, provider=PROVIDER, fixtures=FIXTURES)
    assert error.value.code == "invalid_source_mode"
    with pytest.raises(ValidationError):
        ResearchConfiguration.capture(tmp_path, provider=PROVIDER, fixtures=FIXTURES)
    with pytest.raises(ValueError, match="without fixtures"):
        with open_preparation_workflow(tmp_path, provider=PROVIDER, fixtures=FIXTURES):
            pytest.fail("Fixture input must not open live preparation")
    assert settings.new_chat("Offline")["route"] == "fixture"


@pytest.mark.parametrize("command", ["chat", "research-job", "research-worker"])
def test_terminal_parsers_accept_exact_astra(command, tmp_path):
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    add_chat_commands(commands)
    add_research_job_commands(commands)
    extra = ["list"] if command == "research-job" else []
    args = parser.parse_args(
        [command, *extra, "--workspace", str(tmp_path), "--provider", PROVIDER]
    )
    assert args.provider == PROVIDER


def test_terminal_history_resumes_astra_without_consent_or_provider_call(tmp_path):
    rt = create_chat_runtime(workspace=tmp_path, provider=PROVIDER, source_hosts=["example.edu"])
    chat = rt.create()["session_id"]
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from study_abroad.clients.terminal.cli import main; main()",
            "chat",
            "--workspace",
            str(tmp_path),
            "--provider",
            PROVIDER,
            "--source-host",
            "example.edu",
            "--session",
            chat,
            "--history",
            "--json",
        ],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    data = json.loads(result.stdout)
    assert data["route"] == ROUTE and not data["cloud_consent"]


def test_local_launcher_parser_preserves_astra(tmp_path, monkeypatch):
    from study_abroad.clients import local

    selected = []
    monkeypatch.setattr(local, "run", lambda root, args, **kwargs: selected.append(args.provider))
    assert local.main(["run", "--workspace", str(tmp_path), "--provider", PROVIDER]) == 0
    assert selected == [PROVIDER]


def test_browser_launcher_parser_preserves_astra_and_default(tmp_path, monkeypatch):
    from study_abroad.clients.web import __main__ as web

    selected = []

    def runtime(**kwargs):
        selected.append(kwargs["provider"])
        return create_chat_runtime(**kwargs)

    class OfflineServer:
        def __init__(self, config):
            pass

        def run(self):
            pass

    monkeypatch.setattr(web, "create_chat_runtime", runtime)
    monkeypatch.setattr(web, "LocalServer", OfflineServer)
    for extra in (["--provider", PROVIDER], []):
        monkeypatch.setattr(
            sys,
            "argv",
            ["browser", "--workspace", str(tmp_path), "--source-host", "example.edu", *extra],
        )
        web.main()
    assert selected == [PROVIDER, "codex-subscription-sol"]
