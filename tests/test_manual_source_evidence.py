"""Manual attribution survives storage without upgrading source or applicant trust."""

import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from langchain_core.messages import HumanMessage, ToolMessage
from sqlalchemy import select
from sqlalchemy.orm import Session

from study_abroad.agent.answer_citations import answer_citations
from study_abroad.application.preparation import build_application_status
from study_abroad.application.workflow import deadline_source_needs_review
from study_abroad.application.workspace_archive import backup, restore
from study_abroad.domain.models import Application, SourceMode
from study_abroad.domain.workflow import PreparationRecord
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.persistence.models import (
    ApplicationDraftRow,
    ApplicationRow,
    PreparationWorkflowRow,
    ResearchJobActionRow,
    ResearchJobRow,
)


def migration_config(path):
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    return config


def database_contents(path):
    with closing(sqlite3.connect(path)) as db:
        tables = [
            row[0]
            for row in db.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'alembic_version'"
            )
        ]
        return {name: db.execute(f'SELECT * FROM "{name}"').fetchall() for name in tables}


def test_populated_upgrade_preserves_sources_links_versions_and_job_policy(tmp_path, draft):
    path = tmp_path / "applications.sqlite3"
    config = migration_config(path)
    command.upgrade(config, "0014")
    engine = create_sqlite_engine(path)
    try:
        repository = SQLiteApplicationRepository(engine)
        identifier = repository.save(draft)
        app = repository.get(identifier)
        chat_id, workflow_id, job_id = uuid4(), uuid4(), uuid4()
        policy = {"provider": "fixture", "source_fingerprint": "historical-unchanged"}
        with Session(engine) as session, session.begin():
            row = session.get(ApplicationRow, identifier)
            row.current_draft = draft.model_dump(mode="json")
            row.version = 7
            session.add(
                PreparationWorkflowRow(
                    workflow_id=workflow_id,
                    chat_id=chat_id,
                    revision=3,
                    payload={"policy": policy, "source_mode": "live"},
                )
            )
            session.flush()
            session.add(
                ResearchJobRow(
                    job_id=job_id,
                    chat_id=chat_id,
                    workflow_id=workflow_id,
                    state="failed",
                    payload={"configuration": policy, "generation": 2},
                )
            )
            session.flush()
            session.add(
                ResearchJobActionRow(
                    chat_id=chat_id,
                    action_id="retained-action",
                    fingerprint="a" * 64,
                    job_id=job_id,
                )
            )
    finally:
        engine.dispose()
    before = database_contents(path)
    command.upgrade(config, "0015")
    assert database_contents(path) == before
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    reopened = create_sqlite_engine(path)
    try:
        loaded = SQLiteApplicationRepository(reopened).get(identifier)
        assert loaded.draft == app.draft
        assert loaded.version == 7
        with Session(reopened) as session:
            assert session.scalar(select(ApplicationDraftRow)).draft_id == draft.draft_id
    finally:
        reopened.dispose()
    command.downgrade(config, "0014")
    assert database_contents(path) == before
    command.upgrade(config, "head")
    command.check(config)


def test_manual_evidence_roundtrip_and_offline_backup_keep_explicit_mode(tmp_path, draft):
    source = tmp_path / "workspace"
    path = source / "applications.sqlite3"
    draft.evidence[0].mode = SourceMode.MANUAL
    draft.evidence[0].source_version = "manual-review:synthetic-ai-assisted"
    initialize_database(path)
    engine = create_sqlite_engine(path)
    try:
        repository = SQLiteApplicationRepository(engine)
        identifier = repository.save(draft)
        before = repository.get(identifier)
    finally:
        engine.dispose()
    archive = tmp_path / "backup.zip"
    backup(source, archive, stopped=True)
    destination = tmp_path / "restored"
    restore(archive, destination)
    reopened = create_sqlite_engine(destination / "applications.sqlite3")
    try:
        restored = SQLiteApplicationRepository(reopened).get(identifier)
        assert restored == before
        status = build_application_status(restored)
        assert status.source_modes == [SourceMode.FIXTURE, SourceMode.MANUAL]
        assert "readiness are unassessed" in status.progress
    finally:
        reopened.dispose()
    with pytest.raises(RuntimeError, match="Manual source evidence exists"):
        command.downgrade(migration_config(path), "0014")


def test_downgrade_protects_manual_evidence_in_evolved_application_json(tmp_path, draft):
    path = tmp_path / "applications.sqlite3"
    command.upgrade(migration_config(path), "0015")
    engine = create_sqlite_engine(path)
    try:
        identifier = SQLiteApplicationRepository(engine).save(draft)
        draft.evidence[0].mode = SourceMode.MANUAL
        with Session(engine) as session, session.begin():
            session.get(ApplicationRow, identifier).current_draft = draft.model_dump(mode="json")
    finally:
        engine.dispose()
    with pytest.raises(RuntimeError, match="Manual source evidence exists"):
        command.downgrade(migration_config(path), "0014")


@pytest.mark.parametrize("tool", ["inspect_programme", "get_application"])
@pytest.mark.parametrize(
    ("version", "method"),
    [
        (f"operator-review:{uuid4()}:human", "human_checked"),
        (f"operator-review:{uuid4()}:ai_assisted_operator", "ai_assisted"),
        ("manual-review:synthetic-human-checked", "unspecified"),
        ("operator-review:invalid-id:human", "unspecified"),
    ],
)
def test_manual_citations_and_deadline_status_never_claim_live_or_cache(
    draft, version, method, tool
):
    source = draft.evidence[0]
    source.mode = SourceMode.MANUAL
    source.checked_at = datetime.now(UTC)
    source.source_version = version
    result = ToolMessage(
        name=tool,
        tool_call_id="synthetic",
        content=json.dumps({"ok": True, "data": {"draft": draft.model_dump(mode="json")}}),
    )
    citations = answer_citations([HumanMessage(content="Show sources"), result])
    citation = next(item for item in citations if item["evidence_id"] == str(source.evidence_id))
    assert citation["provenance"] == "manual"
    assert citation["review_method"] == method
    assert citation["source_version"] == version
    assert citation["url"] == str(source.url)
    assert citation["excerpt"] == source.excerpt
    state = PreparationRecord(application_id=Application(draft=draft).application_id)
    assert deadline_source_needs_review(state, source, source.checked_at)
