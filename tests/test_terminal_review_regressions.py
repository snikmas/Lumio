"""Synthetic regressions from the independent terminal review."""

import pytest

from study_abroad.agent.chat import ChatError
from study_abroad.application import tool_runtime
from study_abroad.clients.terminal.preparation_tasks import control, run_task_control
from study_abroad.infrastructure.providers.deepseek import DevelopmentBudget
from study_abroad.infrastructure.providers.errors import ProviderError


@pytest.mark.parametrize("request_json", ["42", "[]", "null", '"text"', "false"])
@pytest.mark.parametrize("command", ["/start-workflow", "/revise-workflow"])
def test_malformed_workflow_shape_fails_before_runtime_access(request_json, command):
    with pytest.raises(ChatError, match="JSON object") as error:
        run_task_control(command, request_json, runtime=None, session_id="unused")
    assert error.value.code == "invalid_arguments"


def test_direct_workflow_control_rejects_non_object():
    with pytest.raises(ChatError, match="JSON object"):
        control(None, "unused", "start", 42)


def test_packaged_budget_is_writable_and_shared_across_workspaces(tmp_path, monkeypatch):
    installed = (
        tmp_path / "readonly/lib/python3.12/site-packages/study_abroad/application/tool_runtime.py"
    )
    monkeypatch.setattr(tool_runtime, "__file__", str(installed))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "user-data"))
    first = tool_runtime.default_development_ledger()
    DevelopmentBudget(first).reserve(5_000_000)
    other_workspace = tmp_path / "other-workspace"
    other_workspace.mkdir()
    monkeypatch.chdir(other_workspace)
    assert tool_runtime.default_development_ledger() == first
    assert first == tmp_path / "user-data/lumio/development-costs.sqlite3"
    assert not (tmp_path / "readonly").exists()
    with pytest.raises(ProviderError) as error:
        DevelopmentBudget(tool_runtime.default_development_ledger()).reserve(1)
    assert error.value.code == "development_budget_exceeded"


def test_source_budget_remains_shared_with_existing_web(tmp_path, monkeypatch):
    root = tmp_path / "checkout"
    module = root / "src/study_abroad/application/tool_runtime.py"
    module.parent.mkdir(parents=True)
    (root / "pyproject.toml").write_text("[project]\nname='study-abroad-cn'\n")
    monkeypatch.setattr(tool_runtime, "__file__", str(module))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "new-user-data"))
    assert tool_runtime.default_development_ledger() == root / "data/development-costs.sqlite3"


def test_long_synthetic_private_key_is_redacted_before_activity_storage():
    from study_abroad.infrastructure.local_activity import emit, observe_activity, safe_text

    body = "SYNTHETIC_PRIVATE_BODY_" * 1000
    value = "Public\n-----BEGIN PRIVATE KEY-----\n" + body + "\n-----END PRIVATE KEY-----"
    events = []
    with observe_activity(events.append):
        emit({"kind": "tool", "phase": "finish", "name": "synthetic", "result": value})
    assert "SYNTHETIC_PRIVATE_BODY" not in str(events)
    assert "[REDACTED]" in str(events)
    displayed = safe_text(value)
    assert "SYNTHETIC_PRIVATE_BODY" not in displayed
    assert "[REDACTED]" in displayed


def test_provider_tail_yields_control_when_the_file_keeps_growing(monkeypatch):
    import json
    import os
    import tempfile

    from study_abroad.infrastructure.local_activity import (
        JsonlSummaryReader,
        SummaryObserver,
        observe_activity,
    )

    observed = []
    with tempfile.TemporaryFile() as stream, observe_activity(observed.append, summaries=True):
        event = {
            "type": "item.completed",
            "item": {
                "id": "one",
                "type": "reasoning",
                "text": "Public summary",
            },
        }
        stream.write(json.dumps(event).encode() + b"\n")
        stream.flush()
        initial_size = os.fstat(stream.fileno()).st_size
        original = os.pread
        calls = []

        def growing_read(fd, size, offset):
            calls.append(offset)
            assert len(calls) <= 3, "tail must return to provider timeout checks"
            chunk = original(fd, size, offset)
            os.pwrite(fd, b"\n", os.fstat(fd).st_size)
            return chunk

        monkeypatch.setattr(os, "pread", growing_read)
        reader = JsonlSummaryReader(SummaryObserver("synthetic", "Provider summary"))
        reader.drain(stream)
        assert reader.offset == initial_size
        assert len(calls) == 1
        assert observed[0]["text"] == "Public summary"
