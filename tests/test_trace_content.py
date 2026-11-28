import copy
import json
from uuid import uuid4

import pytest
from langsmith.utils import LangSmithConnectionError
from test_tracing import URL, RecordingClient, runtime

from study_abroad.agent.chat import ChatError
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.trace_content import redact
from study_abroad.infrastructure.tracing import LangSmithTracing, trace_step


def test_content_workflow_has_questions_final_answers_and_all_six_tool_payloads(tmp_path):
    client = RecordingClient()
    service = runtime(tmp_path, client, capture_content=True)
    identifier = service.create()["session_id"]
    selected = None
    commands = [f"inspect {URL} --intake AY2027/28", "preview", "save", "list", "get", "status"]
    for command in commands:
        command = f"get {selected}" if command == "get" else command
        view = service.send(identifier, command)
        selected = view["selected_application_id"] or selected
        root = client.batches[-1][0]
        assert root["inputs"]["messages"] == [{"role": "user", "content": command}]
        assert root["outputs"]["messages"] == [
            {"role": "assistant", "content": view["messages"][-1]["data"]["content"]}
        ]
    tools = {run["name"]: run for run in client.created if run["run_type"] == "tool"}
    assert set(tools) == {
        "inspect_programme",
        "preview_preparation",
        "save_application",
        "list_applications",
        "get_application",
        "get_application_status",
    }
    assert tools["inspect_programme"]["inputs"]["source_url"] == URL
    assert tools["inspect_programme"]["outputs"]["data"]["draft"]["requirements"]
    assert tools["save_application"]["inputs"] == {}
    # Trusted code resolves the retained artifact; the model never recopies it.
    assert tools["save_application"]["outputs"]["data"]["application"]["draft"]
    assert tools["save_application"]["outputs"]["data"]["application_id"] == selected
    assert tools["get_application"]["inputs"]["application_id"] == selected
    assert tools["list_applications"]["inputs"] == {}  # It has no arguments.
    decisions = [run for run in client.created if run["name"] == "agent.decision"]
    assert any(run["outputs"]["messages"][0].get("tool_calls") for run in decisions)
    assert all(run["end_time"] and run["outputs"]["success"] for run in client.created)
    assert all(run["extra"]["metadata"]["thread_id"] == identifier for run in client.created)
    assert len(service.applications.list()) == 1


def test_provider_failure_exports_completed_error_tree_and_retains_checkpoint(
    tmp_path, monkeypatch
):
    client = RecordingClient()
    service = runtime(tmp_path, client, capture_content=True)
    identifier = service.create()["session_id"]

    def fail(*args, **kwargs):
        with trace_step("deepseek.complete", "llm"):
            raise ProviderError("invalid_provider_output", "raw-private-error-secret")

    monkeypatch.setattr(type(service.model), "_generate", fail)
    with pytest.raises(ChatError, match="raw-private-error-secret"):
        service.send(identifier, "Synthetic failed question")
    assert len(client.batches) == 1
    assert {run["name"] for run in client.created} == {
        "chat.turn",
        "model",
        "agent.decision",
        "deepseek.complete",
    }
    assert all(
        run["end_time"]
        and run["error"] == "invalid_provider_output"
        and run["outputs"]["success"] is False
        for run in client.created
    )
    root = client.batches[0][0]
    assert root["inputs"]["messages"][0]["content"] == "Synthetic failed question"
    assert "raw-private-error-secret" not in json.dumps(client.created, default=str)
    assert service.view(identifier)["status"] == "error"
    assert service.view(identifier)["pending"] == ["model"]


def test_no_incomplete_start_is_uploaded_even_when_interrupted():
    client = RecordingClient()
    tracing = LangSmithTracing(client, "synthetic-tests", capture_content=True)
    with pytest.raises(KeyboardInterrupt), tracing.turn(str(uuid4())):
        with trace_step("tool", "tool"):
            assert not client.batches
            raise KeyboardInterrupt
    assert len(client.batches) == 1
    assert all(run["end_time"] and run["error"] for run in client.created)


def test_retry_uses_identical_completed_records_and_never_repeats_save(tmp_path, monkeypatch):
    monkeypatch.setattr("study_abroad.infrastructure.tracing.time.sleep", lambda _: None)

    class Flaky(RecordingClient):
        attempts = []

        def batch_ingest_runs(self, *, create):
            self.attempts.append(copy.deepcopy(create))
            if len(self.attempts) == 1:
                create[0]["inputs"].clear()  # Like SDK serialization, mutate only its copy.
                raise LangSmithConnectionError("private-transport-error")
            return super().batch_ingest_runs(create=create)

    client = Flaky()
    service = runtime(tmp_path, client, capture_content=True)
    identifier = service.create()["session_id"]
    service.send(identifier, f"inspect {URL} --intake AY2027/28")
    assert client.attempts[0] == client.attempts[1]
    service.send(identifier, "save")
    assert len(service.applications.list()) == 1
    assert len([run for run in client.created if run["name"] == "save_application"]) == 1


def test_export_retries_are_bounded_without_replacing_application_exception(monkeypatch, caplog):
    attempts = []
    sleeps = []

    class Broken:
        def batch_ingest_runs(self, **kwargs):
            attempts.append(kwargs)
            raise LangSmithConnectionError("raw-private-error-secret")

    monkeypatch.setattr("study_abroad.infrastructure.tracing.time.sleep", sleeps.append)
    tracing = LangSmithTracing(Broken(), "synthetic-tests")
    with pytest.raises(RuntimeError, match="original failure"), tracing.turn(str(uuid4())):
        raise RuntimeError("original failure")
    assert len(attempts) == 3 and sleeps == [0.5, 1.0]
    assert tracing.failed and "raw-private-error-secret" not in caplog.text


@pytest.mark.parametrize(
    "value",
    [
        {
            "api_key": "synthetic-private-value",
            "nested": {"Authorization": "synthetic-private-value"},
        },
        {"messages": [{"content": '{"password": "synthetic-private-value"}'}]},
        {"content": "Bearer synthetic-private-value"},
        {"content": "sk-synthetic-private-value"},
        {"content": "lsv2_synthetic-private-value"},
        {"content": "api_key=synthetic-private-value"},
        {"content": 'My config: {"api_key": "synthetic-private-value"}'},
        {"content": '```json\n{"password": "synthetic-private-value"}\n```'},
        {"content": 'password: "synthetic-private-value with spaces"'},
        {"content": "authorization: 'synthetic-private-value with spaces'"},
        {"content": "Authorization: Bearer synthetic-private-value"},
        {"content": "Authorization: Basic synthetic-private-value"},
        {"content": "Cookie: first=synthetic-private-value; second=synthetic-private-value"},
        {
            "content": "\n".join(
                [
                    "-----BEGIN PRIVATE KEY-----",
                    "synthetic-private-value",
                    "-----END PRIVATE KEY-----",
                ]
            )
        },
    ],
)
def test_credentials_are_redacted_without_loading_secret_values(value):
    result = redact(value)
    assert "synthetic-private-value" not in json.dumps(result)
    assert "[REDACTED]" in json.dumps(result)


def test_sdk_wire_contains_completed_messages_and_tools_but_no_credentials(monkeypatch, tmp_path):
    from langsmith import Client
    from langsmith.schemas import LangSmithInfo

    monkeypatch.setenv("LANGSMITH_API_KEY", "synthetic-not-a-real-key")
    monkeypatch.setenv("LANGSMITH_HIDE_INPUTS", "true")
    monkeypatch.setenv("LANGSMITH_HIDE_OUTPUTS", "true")
    monkeypatch.setattr(Client, "info", property(lambda self: LangSmithInfo()))
    requests = []
    monkeypatch.setattr(Client, "request_with_retries", lambda *a, **k: requests.append(k))
    tracing = LangSmithTracing.configured(project="synthetic-tests", capture_content=True)
    service = runtime(tmp_path, RecordingClient())
    service.tracing = tracing
    identifier = service.create()["session_id"]
    service.send(
        identifier,
        "Synthetic question api_key=synthetic-private-value "
        'My config: {"api_key": "synthetic-private-value with spaces"} '
        '```json\n{"password": "synthetic-private-value"}\n```\n'
        "Authorization: Bearer synthetic-private-value\n"
        "Authorization: Basic synthetic-private-value\n"
        "Cookie: first=synthetic-private-value; second=synthetic-private-value",
    )
    service.send(identifier, f"inspect {URL} --intake AY2027/28")
    runs = [
        run for request in requests for run in json.loads(request["request_kwargs"]["data"])["post"]
    ]
    assert all(run["end_time"] for run in runs)
    assert any(run["inputs"].get("messages") for run in runs)
    assert any(run["outputs"].get("messages") for run in runs)
    assert any(
        run["name"] == "inspect_programme"
        and run["inputs"]["source_url"] == URL
        and run["outputs"]["data"]["draft"]
        for run in runs
    )
    serialized = json.dumps(runs)
    assert "Synthetic question" in serialized
    assert "synthetic-private-value" not in serialized
    assert "synthetic-not-a-real-key" not in serialized
    assert not any(run.get("extra", {}).get("runtime") for run in runs)
