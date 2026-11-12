from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from pydantic import ValidationError
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from study_abroad.domain.models import ApplicationDraft
from study_abroad.infrastructure.persistence.database import create_sqlite_engine
from study_abroad.infrastructure.persistence.mapping import draft_to_row, row_to_draft
from study_abroad.infrastructure.persistence.models import (
    ApplicationDraftRow,
    RequirementEvidenceRow,
)


@pytest.fixture
def migrated_database(tmp_path):
    path = tmp_path / "workspace" / "applications.sqlite3"
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    command.upgrade(config, "head")
    return path, config


def test_migrated_database_round_trip_after_engine_restart(migrated_database, draft):
    path, config = migrated_database
    draft.source_gaps = ["Portal-only reference instructions remain unverified."]
    engine = create_sqlite_engine(path)
    try:
        with Session(engine) as session, session.begin():
            session.add(draft_to_row(draft))
    finally:
        engine.dispose()

    reopened = create_sqlite_engine(path)
    try:
        with Session(reopened) as session:
            loaded = row_to_draft(session.get(ApplicationDraftRow, draft.draft_id))
            assert loaded == draft
            assert loaded.evidence[0].checked_at.utcoffset().total_seconds() == 0
    finally:
        reopened.dispose()
    command.upgrade(config, "head")
    command.check(config)
    with pytest.raises(RuntimeError, match="discard.*refused"):
        command.downgrade(config, "0006")


def test_provisional_draft_with_no_requirements_can_be_stored(migrated_database, draft):
    path, _ = migrated_database
    data = draft.model_dump()
    data["target"]["intake"] = None
    data["requirements"] = []
    data["evidence"] = []
    data["preparation_state"] = "needs_target_clarification"
    data["next_action"]["blocker"] = "Intake is unknown."
    provisional = ApplicationDraft.model_validate(data)
    engine = create_sqlite_engine(path)
    try:
        with Session(engine) as session, session.begin():
            session.add(draft_to_row(provisional))
        with Session(engine) as session:
            assert (
                row_to_draft(session.get(ApplicationDraftRow, provisional.draft_id)) == provisional
            )
    finally:
        engine.dispose()


def test_cross_draft_evidence_is_rejected_by_database(migrated_database, draft):
    path, _ = migrated_database
    other = ApplicationDraft.model_validate_json(draft.model_dump_json())
    other.draft_id = uuid4()
    other.target.target_id = uuid4()
    other.next_action.action_id = uuid4()
    replacement_ids = {item.evidence_id: uuid4() for item in other.evidence}
    for item in other.evidence:
        item.evidence_id = replacement_ids[item.evidence_id]
    for item in other.requirements:
        item.requirement_id = uuid4()
        item.evidence_ids = [replacement_ids[key] for key in item.evidence_ids]

    engine = create_sqlite_engine(path)
    try:
        with Session(engine) as session, session.begin():
            session.add_all([draft_to_row(draft), draft_to_row(other)])
        with pytest.raises(IntegrityError), Session(engine) as session, session.begin():
            session.execute(
                update(RequirementEvidenceRow)
                .where(
                    RequirementEvidenceRow.requirement_id == draft.requirements[0].requirement_id
                )
                .where(RequirementEvidenceRow.evidence_id == draft.evidence[1].evidence_id)
                .values(evidence_id=other.evidence[0].evidence_id)
            )
        with Session(engine) as session:
            assert row_to_draft(session.get(ApplicationDraftRow, draft.draft_id)) == draft
    finally:
        engine.dispose()


def test_failed_transaction_does_not_leave_partial_draft(migrated_database, draft):
    path, _ = migrated_database
    engine = create_sqlite_engine(path)
    row = draft_to_row(draft)
    try:
        with pytest.raises(IntegrityError), Session(engine) as session, session.begin():
            session.add(row)
            session.flush()
            session.execute(
                update(RequirementEvidenceRow)
                .where(
                    RequirementEvidenceRow.requirement_id == draft.requirements[0].requirement_id
                )
                .values(evidence_id=uuid4())
            )
        with Session(engine) as session:
            assert session.scalar(select(func.count()).select_from(ApplicationDraftRow)) == 0
    finally:
        engine.dispose()


def test_mapping_revalidates_mutated_domain_lists(draft):
    draft.requirements[0].evidence_ids.append(uuid4())
    with pytest.raises(ValidationError, match="outside this draft"):
        draft_to_row(draft)
