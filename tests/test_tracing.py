import argparse
import copy
import json
from concurrent.futures import ThreadPoolExecutor
from email import policy
from email.parser import BytesParser
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.infrastructure.providers.deepseek import DeepSeekClient
from study_abroad.infrastructure.sources.public_web import PublicWebFetcher
from study_abroad.infrastructure.tracing import LangSmithTracing, trace_step

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
URL = "https://www.comp.nus.edu.sg/programmes/ug/cs/"
PRIVATE = "private-applicant-identity-do-not-export"


class RecordingClient:
    def __init__(self):
        self.created = []
        self.updated = []
        self.flushed = 0

    def create_run(self, **kwargs):
        self.created.append(copy.deepcopy(kwargs))

    def update_run(self, identifier, **kwargs):
        self.updated.append(copy.deepcopy({"id": identifier, **kwargs}))

    def flush(self, **kwargs):
        self.flushed += 1


def runtime(path, client):
    return create_chat_runtime(
        workspace=path,
        provider="fixture",
        fixtures=FIXTURES,
        tracing=LangSmithTracing(client, "synthetic-tests"),
    )


def test_real_chat_trace_groups_turns_and_tools_without_exporting_content(tmp_path, monkeypatch):
    monkeypatch.setenv("LANGSMITH_TRACING", "true")
    monkeypatch.setenv("LANGCHAIN_TRACING_V2", "true")
    client = RecordingClient()
    service = runtime(tmp_path, client)
    identifier = service.create(PRIVATE)["session_id"]
    service.send(identifier, PRIVATE)
    service.send(identifier, f"inspect {URL}")
    saved = service.send(identifier, "save")
    assert saved["selected_application_id"]
    names = [run["name"] for run in client.created]
    assert names.count("chat.turn") == 3
    assert (
        "agent.decision" in names and "inspect_programme" in names and "save_application" in names
    )
    roots = {run["id"] for run in client.created if run["parent_run_id"] is None}
    assert len(roots) == 3
    assert all(run["trace_id"] in roots for run in client.created)
    assert all(run["extra"]["metadata"]["thread_id"] == identifier for run in client.created)
    assert all(run["inputs"] == {} for run in client.created)
    exported = json.dumps([client.created, client.updated], default=str)
    for private in (PRIVATE, URL, "National University", saved["selected_application_id"]):
        assert private not in exported
    assert client.flushed == 3


def test_nested_provider_and_fetch_traces_include_reported_usage_only(tmp_path, monkeypatch):
    client = RecordingClient()
    tracing = LangSmithTracing(client, "synthetic-tests")
    provider = DeepSeekClient(ledger_path=tmp_path / "budget.sqlite3")
    monkeypatch.setattr(
        "study_abroad.infrastructure.providers.deepseek.shutil.which", lambda _: "/fake/omp"
    )
    monkeypatch.setattr(
        provider,
        "_dispatch",
        lambda *args: {
            "provider": "deepseek",
            "model": "deepseek-flash",
            "stop_reason": "stop",
            "content": json.dumps({"answer": PRIVATE}),
            "usage": {"input": 10, "output": 5, "cacheRead": 4, "cacheWrite": 0},
        },
    )
    fetcher = PublicWebFetcher(allowed_hosts=frozenset({"example.edu"}))
    monkeypatch.setattr(
        fetcher,
        "_request",
        lambda *args: (
            200,
            {"content-type": "text/html"},
            f"<p>{PRIVATE}</p>".encode(),
        ),
    )
    with tracing.turn(str(uuid4())):
        with trace_step("inspect_programme", "tool"):
            fetcher.fetch("https://example.edu/?applicant=" + PRIVATE)
            assert provider.complete(
                system_prompt=PRIVATE, payload={"private": PRIVATE}, schema={}
            ) == {"answer": PRIVATE}
    llm = next(run for run in client.created if run["run_type"] == "llm")
    assert llm["extra"]["metadata"]["ls_model_name"] == "deepseek-flash"
    usage = next(run for run in client.updated if run["id"] == llm["id"])["extra"]["metadata"][
        "usage_metadata"
    ]
    assert usage["input_tokens"] == 14 and usage["total_tokens"] == 19
    assert "source.fetch" in {run["name"] for run in client.created}
    assert PRIVATE not in json.dumps([client.created, client.updated], default=str)


def test_tool_failure_and_exception_are_visible_without_raw_details(tmp_path):
    client = RecordingClient()
    service = runtime(tmp_path, client)
    identifier = service.create()["session_id"]
    service.send(identifier, "inspect https://example.edu/" + PRIVATE)
    tool = next(run for run in client.created if run["name"] == "inspect_programme")
    assert (
        next(run for run in client.updated if run["id"] == tool["id"])["error"]
        == "operation_failed"
    )
    with pytest.raises(RuntimeError, match=PRIVATE), service.tracing.turn(identifier):
        raise RuntimeError(PRIVATE)
    assert PRIVATE not in json.dumps(client.updated, default=str)


def test_trace_outage_does_not_repeat_or_discard_saved_application(tmp_path, caplog):
    class Broken(RecordingClient):
        def create_run(self, **kwargs):
            raise RuntimeError(PRIVATE)

    service = runtime(tmp_path, Broken())
    identifier = service.create()["session_id"]
    service.send(identifier, f"inspect {URL}")
    saved = service.send(identifier, "save")
    assert len(service.applications.list()) == 1
    assert service.applications.get(UUID(saved["selected_application_id"])).application_id
    assert "LangSmith export failed" in caplog.text
    assert PRIVATE not in caplog.text


def test_parallel_chats_keep_separate_trace_parents(tmp_path):
    clients = [RecordingClient(), RecordingClient()]
    services = [runtime(tmp_path / str(i), client) for i, client in enumerate(clients)]
    identifiers = [service.create()["session_id"] for service in services]
    with ThreadPoolExecutor(max_workers=2) as executor:
        list(
            executor.map(
                lambda pair: pair[0].send(pair[1], "hello"), zip(services, identifiers, strict=True)
            )
        )
    for client, identifier in zip(clients, identifiers, strict=True):
        assert {run["extra"]["metadata"]["thread_id"] for run in client.created} == {identifier}
        assert len({run["trace_id"] for run in client.created}) == 1


def test_configuration_requires_key_and_explicit_destination(monkeypatch):
    monkeypatch.delenv("LANGSMITH_API_KEY", raising=False)
    with pytest.raises(ValueError, match="Set LANGSMITH_API_KEY"):
        LangSmithTracing.configured(project="test", region="us")
    with pytest.raises(ValueError, match="region"):
        LangSmithTracing.configured(project="test", region="invalid")
    monkeypatch.setenv("LANGSMITH_API_KEY", "synthetic-test-value")
    captured = {}
    monkeypatch.setattr(
        "study_abroad.infrastructure.tracing.Client", lambda **kwargs: captured.update(kwargs)
    )
    LangSmithTracing.configured(project="test", region="eu")
    assert captured["api_url"] == "https://eu.api.smith.langchain.com"
    assert captured["profile_config_path"] == "/dev/null"
    assert captured["omit_traced_runtime_info"] and captured["hide_inputs"]
    assert "api_key" not in captured


def test_verification_requires_completed_remote_trace_and_child():
    client = RecordingClient()
    tracing = LangSmithTracing(client, "test")
    tracing.last_run_id = uuid4()
    client.read_run = lambda *args, **kwargs: SimpleNamespace(end_time=None, child_runs=[])
    with pytest.raises(ValueError, match="read-back failed"):
        tracing.verify()
    client.read_run = lambda *args, **kwargs: SimpleNamespace(end_time=True, child_runs=[object()])
    client.get_run_url = lambda **kwargs: "https://smith.langchain.com/synthetic-test"
    assert tracing.verify().endswith("synthetic-test")


def test_actual_sdk_background_failure_never_logs_raw_error(monkeypatch, caplog):
    from langsmith import Client
    from langsmith.schemas import LangSmithInfo

    monkeypatch.setenv("LANGSMITH_API_KEY", "synthetic-test-value")
    monkeypatch.setattr(Client, "info", property(lambda self: LangSmithInfo()))

    def failed_request(*args, **kwargs):
        raise RuntimeError(PRIVATE)

    monkeypatch.setattr(Client, "request_with_retries", failed_request)
    tracing = LangSmithTracing.configured(project="synthetic-tests", region="us")
    with tracing.turn(str(uuid4())):
        with trace_step("synthetic.connection_check", "tool"):
            pass
    assert tracing.failed
    assert "LangSmith" in caplog.text
    assert PRIVATE not in caplog.text


def test_template_environment_defaults_choose_project_and_region(monkeypatch):
    from study_abroad.clients.terminal.tracing import add_tracing_commands, run_tracing_check

    monkeypatch.setenv("LANGSMITH_API_KEY", "synthetic-test-value")
    monkeypatch.setenv("LANGSMITH_PROJECT", "configured-project")
    monkeypatch.setenv("LANGSMITH_ENDPOINT", "https://eu.api.smith.langchain.com")
    options = {}
    monkeypatch.setattr(
        "study_abroad.infrastructure.tracing.Client", lambda **kwargs: options.update(kwargs)
    )
    tracing = LangSmithTracing.configured()
    assert tracing.project == "configured-project"
    assert options["api_url"] == "https://eu.api.smith.langchain.com"
    assert options["hide_metadata"] is False and options["hide_outputs"] is False
    parser = argparse.ArgumentParser()
    add_tracing_commands(parser.add_subparsers(dest="command"))
    arguments = parser.parse_args(["tracing-check"])
    client = RecordingClient()
    monkeypatch.setattr(
        "study_abroad.infrastructure.tracing.Client",
        lambda **kwargs: options.update(kwargs) or client,
    )
    monkeypatch.setattr(LangSmithTracing, "verify", lambda self: "synthetic-test")
    run_tracing_check(arguments)
    assert options["api_url"] == "https://eu.api.smith.langchain.com"
    assert client.created[0]["project_name"] == "configured-project"


def test_actual_sdk_wire_payload_omits_ambient_and_private_content(monkeypatch):
    from langsmith import Client
    from langsmith.schemas import LangSmithInfo

    monkeypatch.setenv("LANGSMITH_API_KEY", "synthetic-test-value")
    monkeypatch.setenv("LANGSMITH_DISABLE_RUN_COMPRESSION", "true")
    monkeypatch.setenv("LANGCHAIN_REVISION_ID", PRIVATE)
    monkeypatch.setattr(Client, "info", property(lambda self: LangSmithInfo()))
    requests = []

    def capture(self, method, endpoint, **kwargs):
        requests.append(kwargs)

    monkeypatch.setattr(Client, "request_with_retries", capture)
    tracing = LangSmithTracing.configured(project="synthetic-tests", region="us")
    with tracing.turn(str(uuid4())):
        with trace_step(
            "deepseek.complete", "llm", provider="deepseek", model="deepseek-flash"
        ) as step:
            step.usage({"input": 10, "output": 5, "cacheRead": 4, "cacheWrite": 0})
    parts = []
    for request in requests:
        payload = request["request_kwargs"]
        data = payload["data"]
        data = data if isinstance(data, bytes) else data.to_bytes()
        headers = ("Content-Type: " + payload["headers"]["Content-Type"] + "\r\n\r\n").encode()
        message = BytesParser(policy=policy.default).parsebytes(headers + data)
        parts.extend(json.loads(part.get_payload(decode=True)) for part in message.iter_parts())
    serialized = json.dumps(parts)
    assert parts and "deepseek.complete" in serialized and "usage_metadata" in serialized
    assert PRIVATE not in serialized and "synthetic-test-value" not in serialized
    assert not any(
        isinstance(part, dict) and part.get("extra", {}).get("runtime") for part in parts
    )
