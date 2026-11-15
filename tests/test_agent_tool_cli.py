import json
import subprocess
import sys
from pathlib import Path

import pytest

from study_abroad.agent.tools import TOOL_NAMES
from study_abroad.application.tool_runtime import fixture_tools

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"


def run_tool(tmp_path, name, arguments, *, expected=0):
    input_path = tmp_path / "input.json"
    input_path.write_text(json.dumps(arguments))
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from study_abroad.clients.terminal.cli import main; main()",
            "agent-tool",
            name,
            "--fixtures-dir",
            str(FIXTURES),
            "--database",
            str(tmp_path / "applications.sqlite3"),
            "--input-file",
            str(input_path),
        ],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == expected, result.stderr
    return json.loads(result.stdout)


def test_all_six_tool_names_and_hidden_runtime_dependencies(tmp_path):
    tools = fixture_tools(database=tmp_path / "db.sqlite", fixtures=FIXTURES)
    assert tuple(tool.name for tool in tools) == TOOL_NAMES
    for tool in tools:
        props = tool.get_input_schema().model_json_schema().get("properties", {})
        assert (
            not {"repository", "source_adapter", "provider", "database", "api_key"} & props.keys()
        )
    assert not (tmp_path / "db.sqlite").exists()


def test_actual_tool_boundary_survives_independent_cli_processes(tmp_path):
    fixture = json.loads((FIXTURES / "manchester.json").read_text())
    inspect = run_tool(
        tmp_path,
        "inspect_programme",
        {"source_url": fixture["target"]["candidate_url"], "allow_provisional": True},
    )
    assert inspect["ok"] and inspect["data"]["saved"] is False
    assert not (tmp_path / "applications.sqlite3").exists()
    draft = inspect["data"]["draft"]
    preview = run_tool(tmp_path, "preview_preparation", {"draft": draft})
    assert preview["data"]["draft"] == draft
    saved = run_tool(tmp_path, "save_application", {"draft": draft})
    identifier = saved["data"]["application_id"]
    assert (
        run_tool(tmp_path, "save_application", {"draft": draft})["data"]["application_id"]
        == identifier
    )
    loaded = run_tool(tmp_path, "get_application", {"application_id": identifier})
    assert loaded["data"]["draft"] == draft
    listing = run_tool(tmp_path, "list_applications", {})
    assert listing["data"]["total_count"] == 1
    status = run_tool(tmp_path, "get_application_status", {"application_id": identifier})
    assert status["data"]["next_action"]["action_id"] == draft["next_action"]["action_id"]
    assert status["data"]["next_action"]["blocker"] in status["data"]["blockers"]
    assert status["data"]["sources"] == draft["evidence"]
    assert status["data"]["source_modes"] == ["fixture"]
    assert run_tool(tmp_path, "get_application_status", {"application_id": identifier}) == status


def test_read_and_validation_failures_do_not_create_database(tmp_path):
    result = run_tool(tmp_path, "get_application", {"application_id": "not-an-id"}, expected=1)
    assert result["error"]["code"] == "invalid_arguments"
    result = run_tool(tmp_path, "list_applications", {})
    assert result["ok"]
    assert result["data"]["applications"] == []
    assert result["data"]["total_count"] == 0
    assert not (tmp_path / "applications.sqlite3").exists()


@pytest.mark.parametrize("failure", [OSError("sensitive path"), ValueError("sensitive path")])
def test_save_storage_setup_failure_is_sanitized(tmp_path, draft, monkeypatch, failure):
    from study_abroad.application import tool_runtime

    def broken(_path, *, require_existing=False):
        raise failure

    monkeypatch.setattr(tool_runtime, "initialize_database", broken)
    tools = fixture_tools(database=tmp_path / "db.sqlite", fixtures=FIXTURES)
    save = next(tool for tool in tools if tool.name == "save_application")
    result = save.invoke({"draft": draft.model_dump(mode="json")})
    assert result["error"]["code"] == "application_storage_error"
    assert "sensitive" not in json.dumps(result)
