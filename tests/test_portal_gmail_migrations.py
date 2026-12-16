"""The combined pilot upgrades and restores synthetic pre-pilot workspaces."""

import json
import sqlite3
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

from study_abroad.application.workspace_archive import backup, restore
from study_abroad.infrastructure.persistence.database import initialize_database


@pytest.mark.parametrize("previous_revision", ["0018", "0019_portal_pilot"])
def test_combined_pilots_keep_prior_records_and_restored_evidence(tmp_path, previous_revision):
    source = tmp_path / "synthetic-workspace"
    source.mkdir()
    database = source / "applications.sqlite3"
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
    assert ScriptDirectory.from_config(config).get_heads() == ["0021_funding_comparisons"]
    command.upgrade(config, previous_revision)
    records = [
        ("deadline_notification_settings", "00000000000040008000000000000001", '{"retained":true}')
    ]
    if previous_revision == "0019_portal_pilot":
        records.append(("portal_action", "00000000000040008000000000000002", '{"version":3}'))
    with sqlite3.connect(database) as db:
        db.executemany(
            "INSERT INTO workflow_records (kind, record_id, payload) VALUES (?, ?, ?)", records
        )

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
