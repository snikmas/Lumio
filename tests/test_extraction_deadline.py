"""Virtual-clock provider bounds and durable extraction recovery; no paid calls."""

import hashlib
import io
import json
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
from test_deepseek import rows
from test_live_programme_backend import TEXT, URL, extraction
from test_preparation_graph import REQUEST, counts, identity, live_runtime

from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.tool_runtime import live_inspection_service
from study_abroad.infrastructure.providers import deepseek
from study_abroad.infrastructure.providers.deepseek import DeepSeekClient
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.sources.live_programme import SourceManifest


@pytest.fixture
def native_clock(tmp_path, monkeypatch):
    class Clock:
        now = 0.0
        processes = []
        stopped = []
        requests = []
        delay = 100

        def monotonic(self):
            return self.now

        def sleep(self, seconds):
            self.now += seconds

    clock = Clock()

    def spawn(argv, **kwargs):
        directory = Path(kwargs["cwd"])
        clock.requests.append(json.loads((directory / "request.json").read_text()))
        assert argv[argv.index("--model") + 1] == "deepseek/deepseek-flash"
        assert argv[argv.index("--thinking") + 1] == "high"
        overlay = json.loads((directory / "overlay.json").read_text())
        assert overlay["retry"]["enabled"] is False
        assert overlay["retry"]["maxRetries"] == 0
        assert overlay["retry"]["modelFallback"] is False
        started = clock.now

        class Input(io.BytesIO):
            def write(self, value):
                assert json.loads(value)["type"] == "prompt"
                assert (directory / "armed").exists()
                (directory / "dispatched").write_text("1")
                return super().write(value)

        class Process:
            stdin = Input()

            def poll(self):
                if clock.now - started >= clock.delay and (directory / "dispatched").exists():
                    (directory / "response.json").write_text(
                        json.dumps(
                            {
                                "provider": "deepseek",
                                "model": "deepseek-flash",
                                "stop_reason": "stop",
                                "content": json.dumps(extraction()),
                                "usage": {
                                    "input": 100,
                                    "output": 20,
                                    "cacheRead": 50,
                                    "cacheWrite": 0,
                                },
                            }
                        )
                    )
                return None

        (directory / "ready").write_text("1")
        process = Process()
        clock.processes.append(process)
        return process

    monkeypatch.setattr(deepseek.shutil, "which", lambda _: "/synthetic/omp")
    monkeypatch.setattr(deepseek.subprocess, "Popen", spawn)
    monkeypatch.setattr(deepseek, "_terminate", lambda process: clock.stopped.append(process))
    monkeypatch.setattr(deepseek.time, "monotonic", clock.monotonic)
    monkeypatch.setattr(deepseek.time, "sleep", clock.sleep)
    return clock


def public_service(path):
    return live_inspection_service(
        provider="deepseek",
        cache=path / "cache",
        source_hosts=["example.edu"],
        budget_ledger=path / "costs.sqlite3",
    )


def test_composed_public_extraction_completes_after_chat_deadline_without_wire_or_budget_change(
    tmp_path, native_clock
):
    # The ordinary chat deadline really expires before this same 100s response.
    chat = DeepSeekClient(ledger_path=tmp_path / "chat-costs", context_scope="chat")
    with pytest.raises(ProviderError) as error:
        chat.complete(system_prompt="Return JSON.", payload={}, schema={})
    assert error.value.code == "provider_timeout"
    assert 90 <= native_clock.now < 90.1
    assert rows(tmp_path / "chat-costs")[0][1:] == (None, "reserved")
    service = public_service(tmp_path)
    manifest = SourceManifest(
        source_url=URL,
        intake="September 2027",
        pages=[{"url": URL, "text": TEXT, "checked_at": datetime.now(UTC)}],
        hashes=[hashlib.sha256(TEXT.encode()).hexdigest()],
        warnings=[],
    )
    result = service.backend.extract_requirements(manifest)
    assert result.result.draft.target.programme == "Data Science MSc"
    assert 190 <= native_clock.now < 190.2
    assert len(native_clock.processes) == 2  # no hidden retry or fallback
    assert native_clock.stopped == native_clock.processes
    assert all(process.stdin.closed for process in native_clock.processes)
    assert rows(tmp_path / "costs.sqlite3")[0][1:] == (460, "reported")
    for request in native_clock.requests:
        assert request["max_tokens"] == 32768
        assert request["thinking"] == {"type": "enabled"}
        assert request["reasoning_effort"] == "high"
        assert request["model"] == "deepseek-flash"
    assert deepseek.DAILY_LIMIT_MICROCNY == 5_000_000


def test_public_extraction_still_times_out_once_and_retains_unknown_charge(tmp_path, native_clock):
    native_clock.delay = 181
    client = public_service(tmp_path).backend.client
    with pytest.raises(ProviderError) as error:
        client.complete(system_prompt="Return JSON.", payload={}, schema={})
    assert error.value.code == "provider_timeout"
    assert 180 <= native_clock.now < 180.1
    assert len(native_clock.processes) == 1
    assert native_clock.stopped == native_clock.processes
    assert native_clock.processes[0].stdin.closed
    assert len(rows(tmp_path / "costs.sqlite3")) == 1
    assert rows(tmp_path / "costs.sqlite3")[0][1:] == (None, "reserved")


def test_runtime_separates_public_extraction_chat_and_search_deadlines(tmp_path):
    rt = create_chat_runtime(
        workspace=tmp_path,
        provider="deepseek",
        source_hosts=["example.edu"],
        search_provider="deepseek",
        budget_ledger=tmp_path / "costs",
    )
    assert rt.model.client.timeout_seconds == 90
    assert rt.model.client.context_scope == "chat"
    backend = rt.preparation_tasks.inspection_service.backend
    assert backend.client.timeout_seconds == 180
    assert backend.client.context_scope == "public_sources"
    assert backend.search.timeout_seconds == 30
    assert not (tmp_path / "costs").exists()


def test_explicit_retry_reuses_committed_sources_after_deadline_adjustment(tmp_path, native_clock):
    rt = live_runtime(tmp_path)
    old = rt.preparation_tasks.inspection_service.backend
    old.fetcher.links = (
        (URL + "/language", "English language requirements"),
        (URL + "/entry", "Entry requirements"),
    )
    ledger = tmp_path / "costs.sqlite3"
    old.client = DeepSeekClient(ledger_path=ledger, timeout_seconds=90)
    chat = rt.create()["session_id"]
    failed = rt.preparation_control(chat, "start", REQUEST)
    assert failed["error"]["code"] == "provider_timeout"
    assert failed["error"]["failed_stage"] == "extract_requirements"
    workflow = failed["data"]["workflow"]
    assert workflow["retry_count"] == 0
    assert workflow["progress"]["source_pages"] == 3
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        before = tx.stages(tx.load(UUID(chat), UUID(workflow["workflow_id"])))
        committed = {
            name: stage.model_dump(mode="json")
            for name, stage in before.items()
            if stage.status == "done"
        }
    policy_before = old.policy_identity()
    rt = live_runtime(tmp_path)  # same durable chat/task, a new runtime composition
    backend = rt.preparation_tasks.inspection_service.backend
    backend.client = public_service(tmp_path).backend.client

    def forbid_fetch(_url):
        pytest.fail("Explicit extraction retry refetched committed sources")

    backend.fetcher.fetch = forbid_fetch
    assert backend.policy_identity() == policy_before
    assert counts(tmp_path)[0] == 3
    retried = rt.preparation_control(chat, "retry", identity(failed))
    assert retried["ok"], retried
    assert retried["data"]["workflow"]["workflow_id"] == workflow["workflow_id"]
    assert retried["data"]["workflow"]["retry_count"] == 1
    assert retried["data"]["workflow"]["retries_remaining"] == 1
    assert len(native_clock.processes) == 2  # initial90s + one explicit180s attempt
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        after = tx.stages(tx.load(UUID(chat), UUID(workflow["workflow_id"])))
        assert {name: after[name].model_dump(mode="json") for name in committed} == committed
    assert counts(tmp_path)[0] == 3
    assert rt.applications.list() == []
    assert [row[2] for row in rows(ledger)] == ["reserved", "reported"]
