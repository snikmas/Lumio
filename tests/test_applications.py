import json
from datetime import UTC
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from pydantic import ValidationError
from sqlalchemy import MetaData, Table, func, select
from sqlalchemy.orm import Session

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    DraftConflict,
    SourceIntakeMismatch,
    SourceNotFound,
)
from study_abroad.application.preparation import (
    get_application,
    get_application_status,
    inspect_programme,
    list_applications,
    preview_preparation,
    save_application,
)
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.persistence.mapping import row_to_draft
from study_abroad.infrastructure.persistence.models import ApplicationDraftRow, ApplicationRow
from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"


def fixture_data(name):
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


@pytest.fixture
def database(tmp_path):
    path = tmp_path / "workspace" / "applications.sqlite3"
    initialize_database(path)
    engine = create_sqlite_engine(path)
    try:
        yield path, engine, SQLiteApplicationRepository(engine)
    finally:
        engine.dispose()


@pytest.mark.parametrize("name", ["hku", "manchester", "melbourne", "nus"])
def test_public_save_load_list_and_status_survive_engine_reopen(database, name):
    path, engine, repository = database
    draft = preview_preparation(fixture_data(name))
    application_id = save_application(draft, repository=repository)
    before = get_application(application_id, repository=repository)
    assert before.draft == draft
    assert before.version == 1
    assert before.created_at == before.updated_at
    assert before.created_at.utcoffset().total_seconds() == 0
    engine.dispose()
    reopened = create_sqlite_engine(path)
    try:
        repository = SQLiteApplicationRepository(reopened)
        assert get_application(str(application_id), repository=repository) == before
        assert list_applications(repository=repository) == [before]
        status = get_application_status(application_id, repository=repository)
        assert status.next_action == draft.next_action
        assert status.source_modes == ["fixture"]
        assert "fulfilment and submission readiness are unassessed" in status.progress
        if name == "melbourne":
            assert status.target.intake is None
            assert "Target intake is unknown." in status.blockers
            assert any("Fee needs review" in item for item in status.unknowns)
        if name == "hku":
            assert any("conflicting" in item for item in status.unknowns)
    finally:
        reopened.dispose()


def test_repeated_save_returns_same_record_and_changed_draft_is_rejected(database, draft):
    _, _, repository = database
    application_id = save_application(draft, repository=repository)
    original = get_application(application_id, repository=repository)
    assert save_application(draft, repository=repository) == application_id
    draft.next_action.description = "Changed content under the same draft ID."
    with pytest.raises(DraftConflict):
        save_application(draft, repository=repository)
    assert get_application(application_id, repository=repository) == original
    assert list_applications(repository=repository) == [original]


def test_list_retains_distinct_application_identities_and_unknowns(database):
    _, _, repository = database
    assert list_applications(repository=repository) == []
    drafts = [preview_preparation(fixture_data(name)) for name in ("manchester", "melbourne")]
    ids = [save_application(draft, repository=repository) for draft in drafts]
    applications = list_applications(repository=repository)
    assert [item.application_id for item in applications] == ids
    assert [item.draft for item in applications] == drafts
    with pytest.raises(ApplicationNotFound):
        get_application(uuid4(), repository=repository)
    with pytest.raises(ApplicationNotFound):
        get_application_status(uuid4(), repository=repository)


def test_failed_commit_returns_no_id_and_rolls_back_entire_application(database, draft):
    _, engine, repository = database
    # The trigger inserts an invalid deferred FK. Flush succeeds; COMMIT must fail.
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE commit_failure (application_id CHAR(32) REFERENCES "
            "applications(application_id) DEFERRABLE INITIALLY DEFERRED)"
        )
        connection.exec_driver_sql(
            "CREATE TRIGGER fail_at_commit AFTER INSERT ON applications BEGIN "
            "INSERT INTO commit_failure VALUES ('00000000000040008000000000000000'); END"
        )
    with pytest.raises(ApplicationStorageError, match="was not saved"):
        save_application(draft, repository=repository)
    with Session(engine) as session:
        assert session.scalar(select(func.count()).select_from(ApplicationRow)) == 0
        assert session.scalar(select(func.count()).select_from(ApplicationDraftRow)) == 0
    assert list_applications(repository=repository) == []


def test_invalid_draft_is_rejected_before_repository_is_called(draft):
    class NoWrites:
        def save(self, draft):
            pytest.fail("Invalid input reached storage")

    draft.requirements[0].evidence_ids.append(uuid4())
    with pytest.raises(ValidationError):
        save_application(draft, repository=NoWrites())


def test_uninitialized_database_has_clear_storage_failure(tmp_path, draft):
    engine = create_sqlite_engine(tmp_path / "uninitialized.sqlite3")
    repository = SQLiteApplicationRepository(engine)
    try:
        with pytest.raises(ApplicationStorageError, match="not saved"):
            save_application(draft, repository=repository)
        with pytest.raises(ApplicationStorageError, match="Could not load"):
            get_application(uuid4(), repository=repository)
        with pytest.raises(ApplicationStorageError, match="Could not list"):
            list_applications(repository=repository)
    finally:
        engine.dispose()


def test_upgrade_preserves_previous_schema_draft_and_can_save_it_as_application(tmp_path, draft):
    path = tmp_path / "legacy.sqlite3"
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    command.upgrade(config, "0002")
    engine = create_sqlite_engine(path)
    try:
        # Seed the old schema through its reflected tables. Current ORM mappings
        # can gain columns later; they must not define a historical test record.
        data = draft.model_dump()
        data.update(requirements=[], evidence=[], preparation_state="needs_evidence_review")
        legacy = preview_preparation(data)
        with engine.begin() as connection:
            metadata = MetaData()
            drafts = Table("application_drafts", metadata, autoload_with=connection)
            targets = Table("programme_targets", metadata, autoload_with=connection)
            actions = Table("next_actions", metadata, autoload_with=connection)
            connection.execute(
                drafts.insert().values(
                    draft_id=legacy.draft_id.hex,
                    created_at=legacy.created_at.astimezone(UTC).replace(tzinfo=None),
                    preparation_state=legacy.preparation_state,
                    fees=[],
                    scholarships=[],
                )
            )
            target = legacy.target.model_dump(mode="json")
            target.update(target_id=legacy.target.target_id.hex, draft_id=legacy.draft_id.hex)
            connection.execute(targets.insert().values(**target))
            action = legacy.next_action.model_dump(mode="json")
            action.update(action_id=legacy.next_action.action_id.hex, draft_id=legacy.draft_id.hex)
            connection.execute(actions.insert().values(**action))
        initialize_database(path)
        command.check(config)
        with Session(engine) as session:
            assert row_to_draft(session.get(ApplicationDraftRow, legacy.draft_id)) == legacy
        repository = SQLiteApplicationRepository(engine)
        assert list_applications(repository=repository) == []
        application_id = save_application(legacy, repository=repository)
        assert get_application(application_id, repository=repository).draft == legacy
    finally:
        engine.dispose()


@pytest.mark.parametrize("name", ["hku", "manchester", "melbourne", "nus"])
def test_inspect_uses_known_fixture_url_and_preserves_source_scope(name, tmp_path):
    source = FixtureProgrammeSource(FIXTURES)
    data = fixture_data(name)
    draft = inspect_programme(data["target"]["candidate_url"], source_adapter=source)
    assert draft == preview_preparation(data)
    if draft.target.intake is not None:
        assert (
            inspect_programme(
                str(draft.target.candidate_url), draft.target.intake, source_adapter=source
            )
            == draft
        )
    with pytest.raises(SourceIntakeMismatch):
        inspect_programme(
            str(draft.target.candidate_url), "different intake", source_adapter=source
        )
    assert list(tmp_path.iterdir()) == []
    draft.next_action.description = "Caller changed a preview."
    assert inspect_programme(
        data["target"]["candidate_url"], source_adapter=source
    ).next_action != (draft.next_action)


def test_source_rejects_unknown_url_invalid_url_and_empty_directory(tmp_path):
    source = FixtureProgrammeSource(FIXTURES)
    with pytest.raises(SourceNotFound, match="no live fetch"):
        inspect_programme("https://example.invalid/unknown", source_adapter=source)
    with pytest.raises(ValidationError):
        inspect_programme("file:///tmp/example", source_adapter=source)
    with pytest.raises(SourceNotFound, match="No programme fixtures"):
        FixtureProgrammeSource(tmp_path)


def test_inspection_rejects_adapter_returning_a_different_target(draft):
    class WrongSource:
        def read(self, source_url):
            return draft.model_dump()

    with pytest.raises(SourceNotFound, match="different programme"):
        inspect_programme("https://example.invalid/different", source_adapter=WrongSource())


def test_fixture_source_rejects_live_evidence(tmp_path):
    data = fixture_data("manchester")
    data["evidence"][0]["mode"] = "live"
    (tmp_path / "fixture.json").write_text(json.dumps(data))
    with pytest.raises(ValueError, match="live-labelled"):
        FixtureProgrammeSource(tmp_path)
