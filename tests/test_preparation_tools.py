import json
from pathlib import Path

import pytest

from study_abroad.agent.preparation_tools import build_preparation_tools
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"


@pytest.fixture
def tools(tmp_path):
    path = tmp_path / "applications.sqlite3"
    initialize_database(path)
    engine = create_sqlite_engine(path)
    repository = SQLiteApplicationRepository(engine)
    result = build_preparation_tools(
        repository=repository, source_adapter=FixtureProgrammeSource(FIXTURES)
    )
    try:
        yield {tool.name: tool for tool in result}, repository, engine
    finally:
        engine.dispose()


def test_invoke_inspect_preview_save_retries_preserve_ids_without_research(tools):
    registry, repository, _ = tools
    data = json.loads((FIXTURES / "manchester.json").read_text())
    inspected = registry["inspect_programme"].invoke(
        {"source_url": data["target"]["candidate_url"], "refresh": True, "allow_provisional": True}
    )
    assert inspected["ok"] is True
    assert inspected["data"]["provenance"]["mode"] == "fixture"
    assert inspected["data"]["saved"] is False
    draft = inspected["data"]["draft"]
    previewed = registry["preview_preparation"].invoke({"draft": draft})
    assert previewed["ok"]
    assert previewed["data"]["draft"] == draft
    assert previewed["data"]["saved"] is False
    assert previewed["data"]["coverage"]["scope"] == "draft_validation_only"
    assert previewed["data"]["coverage"]["funding"] == "not_assessed"
    assert repository.list() == []
    saved = registry["save_application"].invoke({"draft": draft})
    assert saved["ok"] is True
    assert saved["data"]["draft_id"] == draft["draft_id"]
    assert registry["save_application"].invoke({"draft": draft}) == saved
    assert len(repository.list()) == 1
    draft["next_action"]["description"] = "Changed draft"
    conflict = registry["save_application"].invoke({"draft": draft})
    assert conflict["error"]["code"] == "draft_conflict"


def test_failed_commit_does_not_claim_saved(tools, draft):
    registry, repository, engine = tools
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE commit_failure (application_id CHAR(32) REFERENCES "
            "applications(application_id) DEFERRABLE INITIALLY DEFERRED)"
        )
        connection.exec_driver_sql(
            "CREATE TRIGGER fail_at_commit AFTER INSERT ON applications BEGIN "
            "INSERT INTO commit_failure VALUES ('00000000000040008000000000000000'); END"
        )
    result = registry["save_application"].invoke({"draft": draft.model_dump(mode="json")})
    assert result == {
        "ok": False,
        "error": {
            "code": "application_storage_error",
            "message": "Application could not be saved.",
        },
    }
    assert repository.list() == []


@pytest.mark.parametrize(
    ("name", "arguments"),
    [
        ("inspect_programme", {"source_url": "file:///secret"}),
        ("inspect_programme", {"source_url": "https://example.invalid", "intake": "  "}),
        ("inspect_programme", {"source_url": "https://example.invalid", "refresh": "yes"}),
        (
            "inspect_programme",
            {"source_url": "https://example.invalid", "allow_provisional": "yes"},
        ),
        ("inspect_programme", {"source_url": "https://example.invalid", "provider": "live"}),
        (
            "inspect_programme",
            {"source_url": "https://example.invalid", "selected_application_id": "private"},
        ),
        ("inspect_programme", {"source_url": "https://example.invalid", "repository": "private"}),
        ("preview_preparation", {"draft": {"private": "secret-marker"}}),
        ("save_application", {"draft": {"private": "secret-marker"}}),
    ],
)
def test_invalid_inputs_are_sanitized_and_do_not_write(tools, name, arguments):
    registry, repository, _ = tools
    result = registry[name].invoke(arguments)
    assert result["error"]["code"] == "invalid_arguments"
    assert "secret-marker" not in json.dumps(result)
    assert repository.list() == []


def test_unknown_fixture_and_wrong_intake_return_domain_failures(tools):
    registry, _, _ = tools
    unknown = registry["inspect_programme"].invoke(
        {"source_url": "https://example.invalid", "allow_provisional": True}
    )
    assert unknown["error"]["code"] == "source_not_found"
    data = json.loads((FIXTURES / "manchester.json").read_text())
    mismatch = registry["inspect_programme"].invoke(
        {"source_url": data["target"]["candidate_url"], "intake": "September 2028"}
    )
    assert mismatch["error"]["code"] == "source_intake_mismatch"


def test_tool_schemas_only_expose_domain_arguments(tools):
    registry, _, _ = tools
    assert set(registry) == {"inspect_programme", "preview_preparation", "save_application"}
    for tool in registry.values():
        schema = tool.args_schema.model_json_schema()
        assert schema["additionalProperties"] is False
        assert (
            not {"repository", "source_adapter", "inspection_service"} & schema["properties"].keys()
        )


def test_save_requires_explicit_draft_identity_before_repository_write(tools, draft):
    registry, repository, _ = tools
    payload = draft.model_dump(mode="json", exclude={"draft_id"})
    error = registry["save_application"].invoke({"draft": payload})
    assert error["error"]["code"] == "invalid_arguments"
    assert repository.list() == []
    schema = registry["save_application"].args_schema.model_json_schema()
    assert "draft_id" in schema["$defs"]["SaveApplicationDraft"]["required"]
    assert registry["save_application"].invoke({"draft": draft})["data"]["draft_id"] == str(
        draft.draft_id
    )
