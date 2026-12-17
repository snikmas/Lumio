"""The combined pilot upgrades and restores synthetic pre-pilot workspaces."""

import json
import sqlite3
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

from study_abroad.application.deadline_notifications import (
    SETTINGS_ID,
    SETTINGS_KIND,
    NotificationSettings,
)
from study_abroad.application.portal_pilot import PortalPilot, StartPreparation
from study_abroad.application.runtime import open_workflow
from study_abroad.application.workflow import WorkflowService
from study_abroad.application.workspace_archive import backup, restore
from study_abroad.infrastructure.documents import LocalDocumentStore
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.persistence.workflow import SQLiteWorkflowRepository


def seed_prior_records(database, previous_revision, settings):
    # Open the historical schema directly. The normal runtime upgrades on open.
    engine = create_sqlite_engine(database)
    try:
        workflow = WorkflowService(
            applications=SQLiteApplicationRepository(engine),
            workflow_repository=SQLiteWorkflowRepository(engine),
            catalogue=None,
            source_adapter=None,
            document_store=LocalDocumentStore(database.parent),
            submission_adapter=None,
        )
        with workflow.records.transaction() as tx:
            tx.put(SETTINGS_KIND, SETTINGS_ID, settings)
        if previous_revision == "0019_portal_pilot":
            request = StartPreparation(
                action_id=uuid4(),
                application_kind="admission",
                instruction_language="English",
                confirmed_exact_route=True,
            )
            return request, PortalPilot(workflow).start(request)
        return None
    finally:
        engine.dispose()


@pytest.mark.parametrize("previous_revision", ["0018", "0019_portal_pilot"])
def test_combined_pilots_keep_prior_records_and_restored_evidence(tmp_path, previous_revision):
    source = tmp_path / "synthetic-workspace"
    source.mkdir()
    database = source / "applications.sqlite3"
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
    assert ScriptDirectory.from_config(config).get_heads() == ["0021_funding_comparisons"]
    command.upgrade(config, previous_revision)
    settings = NotificationSettings(timezone="Asia/Shanghai", urgent_override=True)
    portal = seed_prior_records(database, previous_revision, settings)
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT version_num FROM alembic_version").fetchone() == (
            previous_revision,
        )
        records = db.execute("SELECT kind, record_id, payload FROM workflow_records").fetchall()
        expected = {SETTINGS_KIND}
        if previous_revision == "0019_portal_pilot":
            expected.update({"portal_preparation", "portal_action"})
        assert {kind for kind, _, _ in records} == expected

    initialize_database(database, require_existing=True)
    initialize_database(database, require_existing=True)
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT version_num FROM alembic_version").fetchone() == (
            "0021_funding_comparisons",
        )
        assert sorted(db.execute("SELECT kind, record_id, payload FROM workflow_records")) == (
            sorted(records)
        )
        db.execute(
            "INSERT INTO gmail_pilot (key, payload) VALUES (?, ?)",
            ("synthetic-evidence", json.dumps({"outcome": "unknown", "version": 2})),
        )

    # A populated Gmail table must stop downgrade before either pilot history is lost.
    with pytest.raises(RuntimeError, match="Gmail evidence exists"):
        command.downgrade(config, "0018")
    archive = tmp_path / "synthetic-backup.zip"
    backup(source, archive, stopped=True)
    destination = tmp_path / "synthetic-restored"
    restore(archive, destination)
    restored = destination / "applications.sqlite3"
    initialize_database(restored, require_existing=True)
    with sqlite3.connect(restored) as db:
        assert sorted(db.execute("SELECT kind, record_id, payload FROM workflow_records")) == (
            sorted(records)
        )
        assert json.loads(
            db.execute(
                "SELECT payload FROM gmail_pilot WHERE key = 'synthetic-evidence'"
            ).fetchone()[0]
        ) == {"outcome": "unknown", "version": 2}
        assert db.execute("SELECT version_num FROM alembic_version").fetchone() == (
            "0021_funding_comparisons",
        )
    with open_workflow(destination, Path(__file__).parent / "fixtures/programmes") as workflow:
        with workflow.records.transaction(write=False) as tx:
            assert tx.get(SETTINGS_KIND, SETTINGS_ID, NotificationSettings) == settings
        if portal is not None:
            request, receipt = portal
            assert PortalPilot(workflow).start(request) == receipt
