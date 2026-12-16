"""Regression tests for submission ordering and snapshot-consistent status reads."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy.orm import Session

from study_abroad.application.runtime import open_workflow
from study_abroad.domain.workflow import Submission
from study_abroad.infrastructure.persistence.database import create_sqlite_engine
from study_abroad.infrastructure.persistence.models import WorkflowRecordRow
from study_abroad.infrastructure.submissions import FixtureSubmissionAdapter

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
NOW = datetime(2026, 11, 10, 12, tzinfo=UTC)
HIGH_ID = UUID("ffffffff-ffff-4fff-8fff-ffffffffffff")
LOW_ID = UUID("00000000-0000-4000-8000-000000000000")


@pytest.fixture
def ready(tmp_path, draft):
    draft.requirements_complete = True
    for requirement in draft.requirements:
        requirement.fulfilment = "fact"
    directory = tmp_path / "complete-fixture"
    directory.mkdir()
    (directory / "synthetic.json").write_text(draft.model_dump_json(), encoding="utf-8")
    workspace = tmp_path / "workspace"
    with open_workflow(workspace, directory, fixture_outcome="success") as service:
        service.clock = lambda: NOW
        application_id = service.save_application(draft)
        service.confirm_applicant_facts(
            application_id,
            {
                "facts": [
                    {
                        "key": "current_qualification",
                        "value": "Synthetic Bachelor",
                        "applicant_confirmed": True,
                    }
                ],
                "requirements": [
                    {
                        "requirement_id": str(requirement.requirement_id),
                        "fact_keys": ["current_qualification"],
                        "applicant_confirmed_suitable": True,
                    }
                    for requirement in draft.requirements
                ],
            },
        )
        service.prepare_administrative_answers(application_id)
        yield service, application_id, workspace, directory


def _dispatch(service, application_id, outcome, at):
    service.clock = lambda: at
    service.submissions = FixtureSubmissionAdapter(outcome)
    package = service.prepare_submission_review(application_id)
    approval = service.approve_submission(package.package_id, package.package_version)
    return service.submit_application(package.package_id, approval.approval_id)


def test_equal_timestamps_use_persisted_attempt_order_not_identifiers(ready):
    service, application_id, _, _ = ready
    first = _dispatch(service, application_id, "rejection", NOW)
    second = _dispatch(service, application_id, "timeout", NOW)
    assert first.created_at == second.created_at

    # Make the earlier attempt sort last under the old UUID tie-break.
    with service.records.transaction() as tx:
        for original, replacement in ((first, HIGH_ID), (second, LOW_ID)):
            stored = tx.get("submission", original.submission_id, Submission)
            stored.submission_id = replacement
            tx.remove_record("submission", original.submission_id)
            tx.put("submission", replacement, stored, application_id)

    status = service.get_submission_status(application_id)
    assert [item.attempt for item in status.submissions] == [1, 2]
    assert [item.submission_id for item in status.submissions] == [HIGH_ID, LOW_ID]
    assert status.state == "outcome_unknown"


def test_clock_rollback_does_not_reverse_attempt_outcomes(ready):
    service, application_id, _, _ = ready
    first = _dispatch(service, application_id, "rejection", NOW)
    second = _dispatch(service, application_id, "timeout", NOW - timedelta(hours=1))
    assert second.created_at < first.created_at

    status = service.get_submission_status(application_id)
    assert [(item.submission_id, item.attempt) for item in status.submissions] == [
        (first.submission_id, 1),
        (second.submission_id, 2),
    ]
    assert status.state == "outcome_unknown"


def test_attempt_order_survives_reopening_the_workspace(ready):
    service, application_id, workspace, directory = ready
    first = _dispatch(service, application_id, "rejection", NOW)
    second = _dispatch(service, application_id, "timeout", NOW - timedelta(hours=1))

    with open_workflow(workspace, directory, fixture_outcome="success") as reopened:
        status = reopened.get_submission_status(application_id)

    assert [(item.submission_id, item.attempt) for item in status.submissions] == [
        (first.submission_id, 1),
        (second.submission_id, 2),
    ]
    assert status.state == "outcome_unknown"


def test_status_version_and_blockers_come_from_one_snapshot(ready):
    service, application_id, _, _ = ready
    original_transaction = service.records.transaction
    edited = False

    def transaction(*, write=True):
        nonlocal edited
        if not edited:
            edited = True
            # This is the edit that used to land between the two reads: the
            # preparation status was loaded first, then readiness after it.
            with original_transaction(write=True) as tx:
                app = tx.application(application_id)
                state = tx.preparation(application_id)
                state.conflicts["grade"] = ["first value", "second value"]
                tx.save_preparation(state, app.version)
        return original_transaction(write=write)

    service.records.transaction = transaction
    status = service.get_application_status(application_id)
    current = service.get_application(application_id)

    assert edited
    assert status.version == current.version
    assert "Conflicting applicant facts require resolution." in status.blockers


def _legacy_payload(*, application_id, state, created_at):
    return Submission.model_validate(
        {
            "submission_id": uuid4(),
            "application_id": application_id,
            "package_id": uuid4(),
            "application_version": 1,
            "approval_id": uuid4(),
            "created_at": created_at,
            "state": state,
            "detail": "Synthetic legacy submission record.",
        }
    ).model_dump(mode="json", exclude={"attempt"})


def test_legacy_submissions_are_backfilled_from_sqlite_insertion_order(tmp_path, draft):
    workspace = tmp_path / "legacy-workspace"
    database = workspace / "applications.sqlite3"
    with open_workflow(workspace, FIXTURES) as service:
        application_id = service.save_application(draft)

    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
    command.downgrade(config, "0004")

    earlier = _legacy_payload(
        application_id=application_id,
        state="outcome_unknown",
        created_at=NOW - timedelta(hours=1),
    )
    later = _legacy_payload(
        application_id=application_id,
        state="failed",
        created_at=NOW,
    )
    assert Submission.model_validate(later).attempt == 0
    engine = create_sqlite_engine(database)
    try:
        with Session(engine) as session, session.begin():
            # The earlier timestamp belongs to the second insertion, so only
            # insertion order can recover the real application history.
            session.add(
                WorkflowRecordRow(
                    kind="submission",
                    record_id=UUID(later["submission_id"]),
                    application_id=application_id,
                    payload=later,
                )
            )
            session.add(
                WorkflowRecordRow(
                    kind="submission",
                    record_id=UUID(earlier["submission_id"]),
                    application_id=application_id,
                    payload=earlier,
                )
            )
    finally:
        engine.dispose()
    command.upgrade(config, "head")

    with open_workflow(workspace, FIXTURES) as service:
        status = service.get_submission_status(application_id)

    assert [item.submission_id for item in status.submissions] == [
        UUID(later["submission_id"]),
        UUID(earlier["submission_id"]),
    ]
    assert [item.attempt for item in status.submissions] == [1, 2]
    assert status.state == "outcome_unknown"


@pytest.mark.parametrize("direction", ["upgrade", "downgrade"])
def test_data_backfill_cannot_be_silently_skipped_in_offline_sql(tmp_path, direction):
    from io import StringIO

    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    database = tmp_path / "offline.sqlite3"
    config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
    config.output_buffer = StringIO()
    with pytest.raises(RuntimeError, match="online SQLite"):
        if direction == "upgrade":
            command.upgrade(config, "0004:0005", sql=True)
        else:
            command.downgrade(config, "0005:0004", sql=True)
    assert not database.exists()
