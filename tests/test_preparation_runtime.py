import json
import subprocess
import sys
from pathlib import Path

import pytest

from study_abroad.application.preparation_runtime import open_preparation_workflow

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
ENTRY = "from study_abroad.clients.terminal.cli import main; main()"


def test_chat_preparation_controls_survive_process_restart(tmp_path):
    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        draft = service.inspect_programme("https://www.comp.nus.edu.sg/programmes/ug/cs/")
        identifier = str(service.save_application(draft))
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            ENTRY,
            "chat",
            "--workspace",
            str(tmp_path),
            "--provider",
            "fixture",
            "--fixtures-dir",
            str(FIXTURES),
        ],
        input=f"/select {identifier}\n/clarify\n/pause\n/application-status\n/quit\n",
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    assert '"paused":true' in result.stdout
    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        assert service.get_application_status(identifier).paused
        assert service.get_application(identifier).draft == draft
    # A separate workflow command reads the same stored application, without a model.
    arguments = tmp_path / "input.json"
    arguments.write_text(json.dumps({"application_id": identifier}))
    reopened = subprocess.run(
        [
            sys.executable,
            "-c",
            ENTRY,
            "workflow",
            "get_application_status",
            "--workspace",
            str(tmp_path),
            "--fixtures",
            str(FIXTURES),
            "--input-file",
            str(arguments),
        ],
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert reopened.returncode == 0, reopened.stderr
    assert json.loads(reopened.stdout)["paused"] is True


@pytest.mark.parametrize(
    "provider,fixtures,hosts",
    [
        ("fixture", None, None),
        ("fixture", FIXTURES, ["example.edu"]),
        ("deepseek", FIXTURES, ["example.edu"]),
        ("deepseek", None, None),
        ("unselected", None, None),
    ],
)
def test_preparation_rejects_ambiguous_source_mode_before_storage(
    tmp_path, provider, fixtures, hosts
):
    with (
        pytest.raises(ValueError),
        open_preparation_workflow(
            tmp_path, provider=provider, fixtures=fixtures, source_hosts=hosts
        ),
    ):
        pytest.fail("An invalid source policy opened a workflow")
    assert not (tmp_path / "applications.sqlite3").exists()


def test_deepseek_routes_share_budget_and_disable_unconfigured_search(tmp_path):
    from study_abroad.application.chat_runtime import create_chat_runtime
    from study_abroad.application.tool_runtime import (
        DEFAULT_DEVELOPMENT_LEDGER,
        live_inspection_service,
    )

    chats = [
        create_chat_runtime(
            workspace=tmp_path / name, provider="deepseek", source_hosts=["example.edu"]
        )
        for name in ("first", "second")
    ]
    inspection = live_inspection_service(
        provider="deepseek", cache=tmp_path / "cache", source_hosts=["example.edu"]
    )
    assert all(chat.route == "deepseek:deepseek-flash:high" for chat in chats)
    assert all(chat.model.client.budget.path == DEFAULT_DEVELOPMENT_LEDGER for chat in chats)
    assert inspection.backend.client.budget.path == DEFAULT_DEVELOPMENT_LEDGER
    assert inspection.backend.allow_search is False
    assert not (tmp_path / "cache").exists()


def test_deepseek_requires_consent_and_retains_sanitized_provider_error(tmp_path, monkeypatch):
    from study_abroad.agent.chat import ChatError
    from study_abroad.application.chat_runtime import create_chat_runtime
    from study_abroad.infrastructure.providers.deepseek import DeepSeekClient
    from study_abroad.infrastructure.providers.errors import ProviderError

    calls = []

    def fail(self, **kwargs):
        calls.append(kwargs)
        raise ProviderError("provider_timeout", "Synthetic timeout.")

    monkeypatch.setattr(DeepSeekClient, "complete", fail)
    runtime = create_chat_runtime(
        workspace=tmp_path,
        provider="deepseek",
        source_hosts=["example.edu"],
        budget_ledger=tmp_path / "test-costs.sqlite3",
    )
    identifier = runtime.create()["session_id"]
    with pytest.raises(ChatError, match="deepseek:deepseek-flash:high"):
        runtime.send(identifier, "Synthetic message")
    assert not calls
    runtime.consent(identifier, granted=True)
    with pytest.raises(ChatError, match="Synthetic timeout"):
        runtime.send(identifier, "Synthetic message")
    assert len(calls) == 1
    reopened = create_chat_runtime(
        workspace=tmp_path,
        provider="deepseek",
        source_hosts=["example.edu"],
        budget_ledger=tmp_path / "test-costs.sqlite3",
    ).view(identifier)
    assert reopened["error_code"] == "provider_timeout"
    assert reopened["pending"] == ["model"]
    assert reopened["messages"][0]["data"]["content"] == "Synthetic message"


def test_chat_explicit_target_choice_resumes_without_duplicate(tmp_path):
    from uuid import uuid4

    from study_abroad.application.tool_runtime import fixture_tools

    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        draft = service.inspect_programme("https://www.comp.nus.edu.sg/programmes/ug/cs/")
        identifier = str(service.save_application(draft))
    fresh_inspection = draft.model_copy(deep=True, update={"draft_id": uuid4()})
    tools = {
        t.name: t
        for t in fixture_tools(database=tmp_path / "applications.sqlite3", fixtures=FIXTURES)
    }
    result = tools["save_application"].invoke({"draft": fresh_inspection.model_dump(mode="json")})
    assert result["ok"] is False and result["data"]["saved"] is False
    assert result["error"]["code"] == "target_choice_required"
    resolution = result["error"]["resolution_id"]
    chosen = subprocess.run(
        [
            sys.executable,
            "-c",
            ENTRY,
            "chat",
            "--workspace",
            str(tmp_path),
            "--provider",
            "fixture",
            "--fixtures-dir",
            str(FIXTURES),
        ],
        input=f"/choose {resolution} resume {identifier}\n/application-status\n/quit\n",
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert chosen.returncode == 0, chosen.stderr
    assert '"state":"resolved"' in chosen.stdout
    assert '"paused":false' in chosen.stdout
    with open_preparation_workflow(tmp_path, fixtures=FIXTURES) as service:
        assert [str(app.application_id) for app in service.list_applications()] == [identifier]
        assert service.list_target_choices()[0].state == "resolved"
