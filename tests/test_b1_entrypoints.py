"""Direct operations and tool callers agree on preparation scope and outcomes."""

import json
import subprocess
import sys
from pathlib import Path

import pytest
from pydantic import TypeAdapter

from study_abroad.agent.preparation_tools import build_preparation_tools
from study_abroad.application.preparation_contracts import PreparationResult
from study_abroad.application.runtime import open_workflow

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
URL = "https://www.comp.nus.edu.sg/programmes/ug/cs/"
INTAKE = "AY2027/28"


@pytest.mark.parametrize(
    "arguments",
    [
        {"source_url": URL},
        {"source_url": URL, "intake": INTAKE},
        {"source_url": URL, "allow_provisional": True},
        {"source_url": "https://example.invalid/missing", "intake": INTAKE},
        {"source_url": URL, "intake": "Contradictory intake"},
        {"source_url": URL, "refresh": "yes"},
        {"source_url": "file:///invalid"},
    ],
)
def test_workflow_and_tool_share_validated_result(tmp_path, arguments):
    with open_workflow(tmp_path, FIXTURES) as service:
        tool = build_preparation_tools(
            repository=service.applications, source_adapter=service.source_adapter
        )[0]
        direct = service.inspect_programme(**arguments)
        via_tool = TypeAdapter(PreparationResult).validate_python(tool.invoke(arguments))
        assert direct == via_tool
        assert not service.list_applications()


def test_existing_scope_recheck_is_unsaved_and_preserves_record(tmp_path):
    with open_workflow(tmp_path, FIXTURES) as service:
        preview = service.inspect_programme(URL, INTAKE)
        identifier = service.save_application(preview.data.draft)
        before = service.get_application(identifier)
        checked = service.inspect_programme(application_id=identifier)
        assert checked.ok and not checked.data.saved
        assert checked.data.context.requested_intake == INTAKE
        conflict = service.inspect_programme(
            "https://example.invalid/possibly-alternate", application_id=identifier
        )
        assert conflict.kind == "clarification"
        assert "unverified" in conflict.data.question
        assert service.get_application(identifier) == before
        assert len(service.list_applications()) == 1


def test_invalid_selection_is_rejected_before_source_read(tmp_path):
    with open_workflow(tmp_path, FIXTURES) as service:

        class NoRead:
            def read(self, url):
                pytest.fail("Invalid context must not trigger source research")

        service.source_adapter = NoRead()
        outcome = service.inspect_programme(URL, INTAKE, selected_application_id="invalid")
        assert outcome.kind == "failure"
        assert outcome.error.code == "invalid_arguments"
        tool = build_preparation_tools(
            repository=service.applications, source_adapter=service.source_adapter
        )[0]
        via_tool = tool.invoke(
            {"source_url": URL, "intake": INTAKE},
            config={"configurable": {"selected_application_id": "invalid"}},
        )
        assert via_tool == outcome.model_dump(mode="json")


def test_cli_missing_intake_returns_clarification_without_creating_application(tmp_path):
    database = tmp_path / "workspace" / "applications.sqlite3"
    completed = subprocess.run(
        [
            sys.executable,
            "-c",
            "from study_abroad.clients.terminal.cli import main; main()",
            "inspect",
            URL,
            "--fixtures-dir",
            str(FIXTURES),
            "--database",
            str(database),
            "--json",
            "--save",
        ],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert completed.returncode == 1
    result = TypeAdapter(PreparationResult).validate_json(completed.stdout)
    assert result.kind == "clarification"
    assert result.data.fields == ["intake"]
    assert not database.exists()


def test_workflow_cli_returns_shared_result(tmp_path):
    request = tmp_path / "request.json"
    request.write_text(json.dumps({"source_url": URL, "intake": INTAKE}))
    completed = subprocess.run(
        [
            sys.executable,
            "-c",
            "from study_abroad.clients.terminal.cli import main; main()",
            "workflow",
            "inspect_programme",
            "--workspace",
            str(tmp_path / "workspace"),
            "--fixtures",
            str(FIXTURES),
            "--input-file",
            str(request),
        ],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert completed.returncode == 0, completed.stderr
    result = TypeAdapter(PreparationResult).validate_json(completed.stdout)
    assert result.kind == "preview" and not result.data.saved
    assert result.data.provenance.mode == "fixture"
    assert result.data.context.requested_intake == INTAKE
