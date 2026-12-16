"""Recovery rejects stores their normal local readers cannot reopen."""

import hashlib
import json
import sqlite3
import zipfile
from contextlib import closing

import pytest
from test_preparation_graph import FIXTURES

from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.workspace_archive import ArchiveError, backup, restore
from study_abroad.application.writing import Writing
from study_abroad.infrastructure.persistence.sessions import SessionStore


def synthetic_workspace(path):
    runtime = create_chat_runtime(workspace=path, provider="fixture", fixtures=FIXTURES)
    runtime.create("Synthetic recovery chat")
    Writing(path).create("Synthetic recovery draft", "An original synthetic statement.")
    return path


@pytest.mark.parametrize("store", ["chats/sessions.sqlite3", "writing.sqlite3"])
def test_unsupported_store_cannot_be_backed_up_or_published_from_archive(tmp_path, store):
    source = synthetic_workspace(tmp_path / "source")
    valid = tmp_path / "valid.zip"
    backup(source, valid, stopped=True)
    database = source / store
    with closing(sqlite3.connect(database)) as db, db:
        if store == "chats/sessions.sqlite3":
            db.execute("PRAGMA user_version=99")
        else:
            # Keep brief_version and every old allowlisted column: this disables
            # the writer's migration yet leaves its listing contract unusable.
            db.execute("ALTER TABLE drafts DROP COLUMN brief")
    corrupted = database.read_bytes()
    before = hashlib.sha256(corrupted).hexdigest()
    with pytest.raises(ArchiveError, match="invalid saved records"):
        backup(source, tmp_path / "invalid.zip", stopped=True)
    assert not (tmp_path / "invalid.zip").exists()
    assert hashlib.sha256(database.read_bytes()).hexdigest() == before

    with zipfile.ZipFile(valid) as archive:
        files = {entry.filename: archive.read(entry) for entry in archive.infolist()}
    metadata = json.loads(files["manifest.json"])
    metadata["files"][store].update(size=len(corrupted), sha256=before)
    files[store] = corrupted
    files["manifest.json"] = json.dumps(metadata).encode()
    invalid = tmp_path / "forged.zip"
    with zipfile.ZipFile(invalid, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    with pytest.raises(ArchiveError, match="invalid saved records"):
        restore(invalid, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()
    assert hashlib.sha256(database.read_bytes()).hexdigest() == before


def test_supported_store_migrations_run_only_on_validation_copy(tmp_path):
    source = synthetic_workspace(tmp_path / "source")
    database = source / "chats/sessions.sqlite3"
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("PRAGMA user_version=3")
    before = hashlib.sha256(database.read_bytes()).hexdigest()
    archive = tmp_path / "legacy.zip"
    backup(source, archive, stopped=True)
    assert hashlib.sha256(database.read_bytes()).hexdigest() == before
    destination = tmp_path / "restored"
    restore(archive, destination)
    with zipfile.ZipFile(archive) as saved:
        assert (destination / "chats/sessions.sqlite3").read_bytes() == saved.read(
            "chats/sessions.sqlite3"
        )
    with closing(sqlite3.connect(destination / "chats/sessions.sqlite3")) as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == 3
    assert len(SessionStore(destination / "chats").list()) == 1
    assert Writing(destination).listing()["total_count"] == 1
