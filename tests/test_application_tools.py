import json
from datetime import date
from pathlib import Path
from uuid import uuid4

import pytest

from study_abroad.agent.application_tools import build_application_tools
from study_abroad.application.errors import ApplicationNotFound, ApplicationStorageError
from study_abroad.application.home_journey import update_lifecycle
from study_abroad.application.preparation import preview_preparation, save_application
from study_abroad.application.tool_runtime import WorkspaceApplications, fixture_tools
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"


@pytest.fixture
def database(tmp_path):
    path = tmp_path / "applications.sqlite3"
    initialize_database(path)
    engine = create_sqlite_engine(path)
    try:
        yield path, engine, SQLiteApplicationRepository(engine)
    finally:
        engine.dispose()


def tools_for(repository):
    return {tool.name: tool for tool in build_application_tools(repository=repository)}


def programme_draft(name):
    return preview_preparation(json.loads((FIXTURES / f"{name}.json").read_text()))


def test_get_returns_authoritative_json_serializable_record_after_reopen(database):
    path, engine, repository = database
    draft = programme_draft("manchester")
    application_id = save_application(draft, repository=repository)
    expected = repository.get(application_id).model_dump(mode="json")
    engine.dispose()
    reopened = create_sqlite_engine(path)
    try:
        tools = tools_for(SQLiteApplicationRepository(reopened))
        result = tools["get_application"].invoke({"application_id": str(application_id)})
        assert result == {"ok": True, "data": expected}
        assert json.loads(json.dumps(result)) == result
        assert result["data"]["draft"]["evidence"][0]["mode"] == "fixture"
        assert (
            result["data"]["draft"]["requirements"] == draft.model_dump(mode="json")["requirements"]
        )
    finally:
        reopened.dispose()


def test_list_returns_compact_summaries_and_explicit_page_counts(database):
    _, _, repository = database
    tools = tools_for(repository)
    assert tools["list_applications"].invoke({})["data"] == {
        "applications": [],
        "total_count": 0,
        "returned_count": 0,
        "offset": 0,
        "limit": 20,
        "truncated": False,
        "next_offset": None,
    }
    drafts = [programme_draft(name) for name in ("manchester", "melbourne", "hku")]
    ids = [save_application(draft, repository=repository) for draft in drafts]
    first = tools["list_applications"].invoke({"limit": 2})
    assert json.loads(json.dumps(first)) == first
    page = first["data"]
    assert page["total_count"] == 3
    assert page["returned_count"] == 2
    assert page["truncated"] is True
    assert page["next_offset"] == 2
    assert [item["application_id"] for item in page["applications"]] == list(map(str, ids[:2]))
    summary = page["applications"][1]
    assert set(summary) == {
        "institution_zh",
        "programme_zh",
        "application_id",
        "version",
        "target",
        "application_kind",
        "preparation_state",
        "next_action",
        "source_modes",
        "updated_at",
    }
    assert summary["target"]["intake"] is None
    assert summary["source_modes"] == ["fixture"]
    assert summary["next_action"] == drafts[1].next_action.model_dump(mode="json")
    assert summary["application_kind"] == "admission"
    last = tools["list_applications"].invoke({"limit": 2, "offset": page["next_offset"]})
    assert last["data"]["returned_count"] == 1
    assert last["data"]["applications"][0]["application_id"] == str(ids[2])
    assert last["data"]["truncated"] is False
    assert last["data"]["next_offset"] is None
    beyond = tools["list_applications"].invoke({"offset": 100})["data"]
    assert beyond["applications"] == []
    assert beyond["total_count"] == 3
    assert beyond["truncated"] is False


def test_status_preserves_unknowns_and_fixture_labels_without_claiming_readiness(database):
    _, _, repository = database
    application_id = save_application(programme_draft("melbourne"), repository=repository)
    result = tools_for(repository)["get_application_status"].invoke(
        {"application_id": str(application_id)}
    )
    assert result["ok"] is True
    status = result["data"]
    assert status["application_id"] == str(application_id)
    assert status["version"] == 1
    assert status["source_modes"] == ["fixture"]
    assert status["target"]["intake"] is None
    assert "Target intake is unknown." in status["blockers"]
    assert "Target intake is unknown." in status["unknowns"]
    assert any("Fee needs review" in item for item in status["unknowns"])
    assert "submission readiness are unassessed" in status["progress"]
    assert json.loads(json.dumps(result)) == result


@pytest.mark.parametrize("tool_name", ["get_application", "get_application_status"])
def test_missing_record_is_explicit_error(database, tool_name):
    _, _, repository = database
    result = tools_for(repository)[tool_name].invoke({"application_id": str(uuid4())})
    assert result == {
        "ok": False,
        "error": {
            "code": "application_not_found",
            "message": "The saved application was not found.",
        },
    }


@pytest.mark.parametrize(
    "tool_name", ["get_application", "list_applications", "get_application_status"]
)
def test_uninitialized_database_is_storage_failure_and_not_empty_success(tmp_path, tool_name):
    engine = create_sqlite_engine(tmp_path / "uninitialized.sqlite3")
    try:
        tool = tools_for(SQLiteApplicationRepository(engine))[tool_name]
        arguments = {} if tool_name == "list_applications" else {"application_id": str(uuid4())}
        result = tool.invoke(arguments)
        assert result["ok"] is False
        assert result["error"]["code"] == "application_storage_error"
        assert "sqlite" not in json.dumps(result).lower()
    finally:
        engine.dispose()


@pytest.mark.parametrize("tool_name", ["get_application", "get_application_status"])
@pytest.mark.parametrize(
    "arguments",
    [
        {"application_id": "invalid-private-input"},
        {"application_id": str(uuid4()), "repository": "private-path"},
        {},
    ],
)
def test_read_input_validation_rejects_extra_fields_without_calling_storage(tool_name, arguments):
    class NoReads:
        def get(self, application_id):
            pytest.fail("Invalid input reached storage")

    result = tools_for(NoReads())[tool_name].invoke(arguments)
    if isinstance(result, str):
        result = json.loads(result)
    assert result["ok"] is False
    serialized = json.dumps(result)
    assert "invalid-private-input" not in serialized
    assert "private-path" not in serialized


@pytest.mark.parametrize(
    "arguments",
    [{"limit": 0}, {"limit": 101}, {"offset": -1}, {"limit": "2"}, {"workspace": "private-path"}],
)
def test_list_validates_page_bounds_and_rejects_model_supplied_workspace(arguments):
    class NoReads:
        def list(self):
            pytest.fail("Invalid input reached storage")

    result = tools_for(NoReads())["list_applications"].invoke(arguments)
    if isinstance(result, str):
        result = json.loads(result)
    assert result["ok"] is False
    assert "private-path" not in json.dumps(result)


@pytest.mark.parametrize(
    "error", [ApplicationNotFound("private payload"), ApplicationStorageError("private payload")]
)
def test_known_failure_messages_do_not_expose_repository_details(error):
    class FailingRepository:
        def get(self, application_id):
            raise error

    result = tools_for(FailingRepository())["get_application"].invoke(
        {"application_id": str(uuid4())}
    )
    assert result["ok"] is False
    assert "private payload" not in json.dumps(result)


def test_programming_errors_are_not_masked_as_expected_storage_failures():
    class BrokenRepository:
        def get(self, application_id):
            raise TypeError("Unexpected implementation defect")

    with pytest.raises(TypeError, match="Unexpected implementation defect"):
        tools_for(BrokenRepository())["get_application"].invoke({"application_id": str(uuid4())})


def test_fixture_runtime_reads_lifecycle_for_the_requested_application_only(database, draft):
    path, _, repository = database
    applications = WorkspaceApplications(path)
    waiting = save_application(draft, repository=repository)
    other = save_application(programme_draft("melbourne"), repository=repository)
    tools = {tool.name: tool for tool in fixture_tools(database=path, fixtures=FIXTURES)}
    selected = {"application_id": str(waiting)}
    current_version = 1

    def record(operation, value):
        nonlocal current_version
        with applications._open() as internal:
            service = applications._workflow(internal)
            row = update_lifecycle(
                service, waiting, uuid4(), current_version, operation, value, operation
            )
        current_version = row["version"]

    record("applicant_reported", True)
    status = tools["get_application_status"].invoke(selected)["data"]
    assert status["journey"]["stage"] == "waiting"
    assert status["journey"]["submission"]["provenance"] == "applicant_report"
    assert status["journey"]["submission"]["receipt"] is None
    assert (
        status["next_action"]["description"]
        == "Check the institution application portal for an update."
    )
    assert status["next_action"]["blocker"] is None

    record("institution_acknowledged", "Synthetic admissions receipt")
    record("follow_up", date(2099, 1, 31))
    read = tools["get_application"].invoke(selected)["data"]["status"]
    assert read["journey"]["submission"]["provenance"] == "institution_receipt_entered_by_applicant"
    assert read["journey"]["submission"]["receipt"] == "Synthetic admissions receipt"
    assert read["journey"]["follow_up_at"] == "2099-01-31"
    assert (
        read["next_action"]["description"] == "Follow up with the institution on the recorded date."
    )

    record("result", "Synthetic offer")
    status = tools["get_application_status"].invoke(selected)["data"]
    assert status["journey"]["stage"] == "result"
    assert status["journey"]["result"]["text"] == "Synthetic offer"
    assert status["next_action"]["description"] == "Review the recorded application result."

    other_status = tools["get_application_status"].invoke({"application_id": str(other)})["data"]
    assert other_status["journey"]["submission"] is None
    assert other_status["journey"]["result"] is None
    summary = tools["list_applications"].invoke({})["data"]["applications"][0]
    assert summary["stage"] == "result"
    assert "Synthetic admissions receipt" not in json.dumps(summary)
    assert "Synthetic offer" not in json.dumps(summary)
