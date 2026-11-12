"""Exercise the real v2 SDK over a synthetic transport, without account credentials."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from langsmith import DefaultHttpxClient, Langsmith
from langsmith._httpx import httpx
from langsmith.utils import LangSmithNotFoundError

from study_abroad.infrastructure.tracing import LangSmithTracing, trace_step

PRIVATE = "private-diagnostic-and-secret-marker"
PROJECT = str(uuid4())
CHILD = str(uuid4())
URL = "https://smith.langchain.com/synthetic-test"


@pytest.fixture
def check(monkeypatch):
    monkeypatch.setenv("LANGSMITH_API_KEY", "synthetic-test-value")
    monkeypatch.setenv("LANGSMITH_WORKSPACE_ID", str(uuid4()))
    requests, sleeps, clients = [], [], []
    root = str(uuid4())
    start = datetime.now(UTC)
    state = SimpleNamespace(
        root={"id": root, "end_time": start.isoformat(), "status": "SUCCESS"},
        children=[
            {
                "id": CHILD,
                "end_time": start.isoformat(),
                "status": "SUCCESS",
                "parent_run_ids": [root],
            }
        ],
        respond=None,
    )

    def handler(request):
        requests.append(request)
        if state.respond:
            response = state.respond(request)
            if response is not None:
                return response
        if request.url.path == f"/api/v2/runs/{root}":
            return httpx.Response(200, json=state.root)
        if request.url.path == f"/api/v2/traces/{root}/runs":
            return httpx.Response(200, json={"items": state.children})
        if request.url.path == f"/api/v2/runs/{root}/url":
            return httpx.Response(200, json={"url": URL})
        pytest.fail(f"Unexpected SDK path: {request.url.path}")

    options = []

    def api(**kwargs):
        options.append(kwargs)
        client = Langsmith(
            **kwargs,
            http_client=DefaultHttpxClient(transport=httpx.MockTransport(handler), trust_env=False),
        )
        clients.append(client)
        return client

    monkeypatch.setattr("study_abroad.infrastructure.tracing_check.Langsmith", api)
    monkeypatch.setattr("study_abroad.infrastructure.tracing_check.time.sleep", sleeps.append)
    projects = []

    def read_project(**kwargs):
        projects.append(kwargs)
        return SimpleNamespace(id=PROJECT)

    client = SimpleNamespace(
        api_url="https://eu.api.smith.langchain.com", read_project=read_project
    )
    tracing = LangSmithTracing(client, "synthetic-tests")
    tracing.last_run_id, tracing.last_run_start = root, start
    return SimpleNamespace(
        tracing=tracing,
        state=state,
        requests=requests,
        sleeps=sleeps,
        clients=clients,
        options=options,
        projects=projects,
    )


def test_current_sdk_reads_completed_root_and_child_and_closes_transport(check):
    assert check.tracing.verify() == URL
    assert check.projects == [{"project_name": "synthetic-tests"}]
    assert check.options[0]["max_retries"] == 0
    assert check.options[0]["timeout"] == 2
    assert check.options[0]["tenant_id"]
    assert all(client.is_closed() for client in check.clients)
    assert len(check.requests) == 3
    root, children, url = check.requests
    for request in check.requests:
        assert request.url.host == "eu.api.smith.langchain.com"
        assert request.url.params["project_id"] == PROJECT
        assert request.headers["x-api-key"] == "synthetic-test-value"
        assert request.headers["x-tenant-id"] == check.options[0]["tenant_id"]
    assert root.url.params.get_list("selects") == ["ID", "END_TIME", "STATUS"]
    assert "PARENT_RUN_IDS" in children.url.params.get_list("selects")
    assert root.url.params["start_time"] == check.tracing.last_run_start.isoformat()
    assert url.url.params["trace_id"] == str(check.tracing.last_run_id)
    assert not check.sleeps


def test_delayed_root_and_child_visibility_retries_without_reupload(check):
    root_reads = []

    def respond(request):
        if request.url.path.endswith(str(check.tracing.last_run_id)):
            root_reads.append(request)
            if len(root_reads) == 1:
                return httpx.Response(404, json={"detail": PRIVATE})
        if "/traces/" in request.url.path and len(root_reads) == 2:
            return httpx.Response(200, json={"items": []})

    check.state.respond = respond
    assert check.tracing.verify() == URL
    assert len(root_reads) == 3
    assert check.sleeps == [1, 2]
    assert len(check.projects) == 1
    assert all(request.method == "GET" for request in check.requests)


def test_lowercase_success_status_is_accepted(check):
    check.state.root["status"] = "success"
    check.state.children[0]["status"] = "success"
    assert check.tracing.verify() == URL


@pytest.mark.parametrize(
    "change",
    [
        {"end_time": None},
        {"status": "PENDING"},
        {"status": "ERROR"},
        {"status": "error"},
        {"status": None},
        {"id": None},
        {"parent_run_ids": [str(uuid4())]},
        {"parent_run_ids": []},
        {"parent_run_ids": None},
    ],
)
def test_incomplete_failed_or_unrelated_child_never_confirms_success(check, change, caplog):
    check.state.children[0].update(change)
    with pytest.raises(ValueError, match="not yet complete and successful") as error:
        check.tracing.verify()
    assert check.sleeps == [1, 2, 4, 8]
    assert len(check.requests) == 10
    assert PRIVATE not in str(error.value) + caplog.text
    assert all(client.is_closed() for client in check.clients)


@pytest.mark.parametrize("status", [401, 403, 400])
def test_permanent_http_failure_is_safe_and_does_not_retry(check, status, caplog):
    check.state.respond = lambda _: httpx.Response(status, json={"detail": PRIVATE})
    message = "Access denied" if status in (401, 403) else "unsupported response"
    with pytest.raises(ValueError, match=message) as error:
        check.tracing.verify()
    assert not check.sleeps
    assert len(check.requests) == 1
    assert PRIVATE not in str(error.value) + caplog.text
    assert "synthetic-test-value" not in str(error.value) + caplog.text


@pytest.mark.parametrize("status", [404, 429, 503])
def test_transient_http_failure_exhausts_bounded_attempts(check, status, caplog):
    check.state.respond = lambda _: httpx.Response(status, json={"detail": PRIVATE})
    with pytest.raises(ValueError, match="read-back failed") as error:
        check.tracing.verify()
    assert len(check.requests) == 5
    assert check.sleeps == [1, 2, 4, 8]
    assert PRIVATE not in str(error.value) + caplog.text


def test_missing_project_can_become_visible(check):
    def read_project(**kwargs):
        if not check.sleeps:
            raise LangSmithNotFoundError(PRIVATE)
        return SimpleNamespace(id=PROJECT)

    check.tracing.client.read_project = read_project
    assert check.tracing.verify() == URL
    assert check.sleeps == [1]


def test_transport_failure_reports_safe_network_category(check, caplog):
    def fail(request):
        raise httpx.ConnectError(PRIVATE, request=request)

    check.state.respond = fail
    with pytest.raises(ValueError, match="Network or proxy") as error:
        check.tracing.verify()
    assert len(check.requests) == 5
    assert PRIVATE not in str(error.value) + caplog.text


def test_raw_constructor_errors_are_redacted(check, monkeypatch):
    def fail(**kwargs):
        raise ValueError(PRIVATE)

    monkeypatch.setattr("study_abroad.infrastructure.tracing_check.Langsmith", fail)
    with pytest.raises(ValueError, match="unsupported response") as error:
        check.tracing.verify()
    assert PRIVATE not in str(error.value)


def test_root_must_be_the_completed_successful_requested_run(check):
    check.state.root.update(status="PENDING")
    with pytest.raises(ValueError, match="not yet complete"):
        check.tracing.verify()


def test_completion_details_report_safe_counts_and_hide_unknown_statuses(check, caplog):
    check.state.root.update(status=PRIVATE, end_time=None)
    check.state.children[0]["status"] = PRIVATE
    with pytest.raises(ValueError) as error:
        check.tracing.verify()
    message = str(error.value)
    assert "root_status=unknown, root_finished=False, root_matches=True" in message
    assert "direct_children=1, finished_children=1, child_statuses=unknown" in message
    assert PRIVATE not in message + caplog.text


def test_unrelated_root_is_never_accepted_and_is_identified_safely(check):
    check.state.root["id"] = str(uuid4())
    with pytest.raises(ValueError, match="root_matches=False"):
        check.tracing.verify()


def test_missing_trace_url_is_identified_safely(check):
    def respond(request):
        if request.url.path.endswith("/url"):
            return httpx.Response(200, json={"url": None})

    check.state.respond = respond
    with pytest.raises(ValueError, match="trace URL is not yet available"):
        check.tracing.verify()


def test_verification_without_a_synthetic_turn_is_rejected(check):
    check.tracing.last_run_id = None
    with pytest.raises(ValueError, match="Create a synthetic trace"):
        check.tracing.verify()
    assert not check.requests


def test_socks_proxy_dependency_supports_sdk_initialization(monkeypatch):
    monkeypatch.setenv("ALL_PROXY", "socks5://127.0.0.1:9999")
    with Langsmith(api_key="synthetic-test-value", max_retries=0):
        pass  # Initialization only; no network request or proxy configuration disclosure.


def test_turn_captures_exact_start_time_for_readback():
    created = []
    client = SimpleNamespace(
        create_run=lambda **kwargs: created.append(kwargs),
        update_run=lambda *args, **kwargs: None,
        flush=lambda **kwargs: None,
    )
    tracing = LangSmithTracing(client, "synthetic-tests")
    with tracing.turn(str(uuid4())):
        with trace_step("synthetic.connection_check", "tool"):
            pass
    assert tracing.last_run_start == created[0]["start_time"]
    assert tracing.last_run_id == created[0]["id"]
    assert PRIVATE not in json.dumps(created, default=str)
