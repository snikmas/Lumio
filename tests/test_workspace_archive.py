"""Offline restore uses real SQLite/app records and synthetic originals only."""

import fcntl
import hashlib
import json
import sqlite3
import stat
import zipfile
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from study_abroad.application import workspace_archive
from study_abroad.application.workspace_archive import (
    ArchiveError,
    backup,
    restore,
    workspace_lock,
)


def workspace(path):
    path.mkdir()
    from study_abroad.infrastructure.persistence.database import initialize_database

    initialize_database(path / "applications.sqlite3")
    with sqlite3.connect(path / "applications.sqlite3") as db:
        db.execute("CREATE TABLE synthetic_versions(version INTEGER, body TEXT)")
        db.execute("INSERT INTO synthetic_versions VALUES (3, 'synthetic retained state')")
    return path


def archive(path):
    source = workspace(path / "source")
    target = path / "backup.zip"
    backup(source, target, stopped=True)
    return source, target


def test_interruption_before_restore_publish_leaves_no_destination(tmp_path, monkeypatch):
    _, target = archive(tmp_path)
    destination = tmp_path / "restored"

    def interrupt(staging, received_destination):
        assert (staging / "applications.sqlite3").is_file()
        assert received_destination == destination
        assert not destination.exists()
        raise KeyboardInterrupt

    with monkeypatch.context() as context:
        context.setattr(workspace_archive, "_publish_restore", interrupt)
        with pytest.raises(KeyboardInterrupt):
            restore(target, destination)
    assert not destination.exists()
    assert not list(tmp_path.glob(".lumio-restore-*"))
    retry = tmp_path / "restore-retry"
    restore(target, retry)
    assert (retry / "applications.sqlite3").is_file()


@pytest.mark.parametrize("occupied", [False, True])
def test_restore_does_not_replace_racing_destination(tmp_path, monkeypatch, occupied):
    _, target = archive(tmp_path)
    destination = tmp_path / "restored"
    publish = workspace_archive._publish_restore

    def race(staging, received_destination):
        assert received_destination == destination
        destination.mkdir()
        if occupied:
            (destination / "sentinel").write_text("competing data")
        publish(staging, destination)

    monkeypatch.setattr(workspace_archive, "_publish_restore", race)
    with pytest.raises(ArchiveError, match="destination now exists"):
        restore(target, destination)
    assert destination.is_dir()
    assert sorted(path.name for path in destination.iterdir()) == (["sentinel"] if occupied else [])
    if occupied:
        assert (destination / "sentinel").read_text() == "competing data"
    assert not list(tmp_path.glob(".lumio-restore-*"))


def rewrite(path, *, modify=None, extra=None):
    with zipfile.ZipFile(path) as existing:
        entries = {item.filename: existing.read(item) for item in existing.infolist()}
    if modify:
        modify(entries)
    with zipfile.ZipFile(path, "w") as output:
        for name, data in entries.items():
            output.writestr(name, data)
        if extra:
            output.writestr(*extra)


def replace_archive_database(archive, database, name="applications.sqlite3"):
    """Preserve the manifest checksum when testing validation beyond the byte level."""

    def replace(entries):
        data = database.read_bytes()
        entries[name] = data
        manifest = json.loads(entries["manifest.json"])
        manifest["files"][name].update(size=len(data), sha256=hashlib.sha256(data).hexdigest())
        entries["manifest.json"] = json.dumps(manifest).encode()

    rewrite(archive, modify=replace)


def test_offline_acknowledgement_and_launcher_lock_are_required(tmp_path):
    source = workspace(tmp_path / "source")
    with pytest.raises(ArchiveError, match="ALL Lumio"):
        backup(source, tmp_path / "backup.zip")
    with workspace_lock(source), pytest.raises(ArchiveError, match="in use"):
        backup(source, tmp_path / "backup.zip", stopped=True)
    assert not (tmp_path / "backup.zip").exists()


def test_observed_manual_worker_lock_refuses_backup_even_with_acknowledgement(tmp_path):
    source = workspace(tmp_path / "source")
    with (source / "research-worker.lock").open("wb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with pytest.raises(ArchiveError, match="manual worker"):
            backup(source, tmp_path / "backup.zip", stopped=True)
    assert not (tmp_path / "backup.zip").exists()


def test_wal_commits_are_snapshotted_without_copying_sidecars(tmp_path):
    source = workspace(tmp_path / "source")
    db = sqlite3.connect(source / "applications.sqlite3")
    try:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA wal_autocheckpoint=0")
        db.execute("INSERT INTO synthetic_versions VALUES (4, 'committed WAL value')")
        db.commit()
        # This synthetic idle handle retains WAL; it never writes during backup.
        assert Path(str(source / "applications.sqlite3") + "-wal").exists()
        target = tmp_path / "backup.zip"
        backup(source, target, stopped=True)
    finally:
        db.close()
    restored = tmp_path / "restored"
    restore(target, restored)
    with sqlite3.connect(restored / "applications.sqlite3") as check:
        assert check.execute(
            "SELECT version FROM synthetic_versions ORDER BY version"
        ).fetchall() == [(3,), (4,)]
    with zipfile.ZipFile(target) as check:
        assert not any(name.endswith(("-wal", "-shm")) for name in check.namelist())


def test_archive_covers_settings_writing_checkpoints_and_excludes_unregistered_data(
    tmp_path, monkeypatch
):
    source = workspace(tmp_path / "source")
    from langgraph.checkpoint.sqlite import SqliteSaver
    from test_chat_sessions import FIXTURES

    from study_abroad.application.ai_settings import RuntimeSettings
    from study_abroad.application.chat_runtime import create_chat_runtime
    from study_abroad.application.writing import Writing

    runtime = create_chat_runtime(workspace=source, provider="fixture", fixtures=FIXTURES)
    runtime.create("Synthetic archive chat")
    with RuntimeSettings(runtime)._database():
        pass
    with Writing(source).database():
        pass
    with SqliteSaver.from_conn_string(str(source / "chats/checkpoints.sqlite3")) as saver:
        saver.setup()
    (source / ".env").write_text("synthetic file that must not be opened")
    (source / "auth.json").write_text("synthetic excluded authentication placeholder")
    (source / "inbox").mkdir()
    (source / "inbox/unregistered.pdf").write_bytes(b"synthetic unregistered content")
    original_open = Path.open

    def guarded_open(path, *args, **kwargs):
        assert path.name not in {".env", "auth.json", "unregistered.pdf"}
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", guarded_open)
    target = tmp_path / "backup.zip"
    result = backup(source, target, stopped=True)
    assert result["files"] == 5
    restored = tmp_path / "restored"
    restore(target, restored)
    assert sorted(
        p.relative_to(restored).as_posix() for p in restored.rglob("*") if p.is_file()
    ) == [
        "ai-settings.sqlite3",
        "applications.sqlite3",
        "chats/checkpoints.sqlite3",
        "chats/sessions.sqlite3",
        "writing.sqlite3",
    ]
    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    assert stat.S_IMODE(restored.stat().st_mode) == 0o700
    assert all(stat.S_IMODE(p.stat().st_mode) == 0o600 for p in restored.rglob("*") if p.is_file())


def test_registered_original_checksum_and_version_survive_real_app_restore(tmp_path):
    from test_chat_sessions import FIXTURES

    from study_abroad.application.browser import BrowserWorkspace
    from study_abroad.application.chat_runtime import create_chat_runtime
    from study_abroad.domain.models import ApplicationDraft

    source = tmp_path / "synthetic-app"
    rt = create_chat_runtime(workspace=source, provider="fixture", fixtures=FIXTURES)
    browser = BrowserWorkspace(rt)
    draft = ApplicationDraft.model_validate_json((FIXTURES / "manchester.json").read_text())
    identifier = rt.applications.save(draft)
    uploaded = browser.register_upload(
        str(uuid4()), b"%PDF synthetic original", "synthetic.pdf", "transcript"
    )
    assert uploaded["ok"]
    document = uploaded["data"]
    with browser.workflow(initialize=True) as service:
        service.attach_document(identifier, document["document_id"], expected_version=1)
    browser.profile.save({"education": "Synthetic BSc", "destinations": ["Canada"]}, 0)
    profile = browser.profile.attach(UUID(document["document_id"]), document["version"], 1)
    preview = browser.profile.preview(identifier)
    browser.profile.apply(
        identifier, preview["expected_profile_version"], preview["expected_application_version"]
    )
    chat = rt.create("Synthetic restore chat")["session_id"]
    before_chat = rt.send(chat, "help")
    before = browser.application_detail(str(identifier))
    target = tmp_path / "backup.zip"
    backup(source, target, stopped=True)
    destination = tmp_path / "restored-app"
    restore(target, destination)
    reopened = create_chat_runtime(workspace=destination, provider="fixture", fixtures=FIXTURES)
    restored_browser = BrowserWorkspace(reopened)
    assert restored_browser.application_detail(str(identifier)) == before
    assert reopened.view(chat)["messages"] == before_chat["messages"]
    assert restored_browser.profile.get() == profile
    assert restored_browser.document_list() == browser.document_list()
    resumed = reopened.send(chat, f"get {identifier}")
    assert resumed["selected_application_id"] == str(identifier)
    assert resumed["messages"][: len(before_chat["messages"])] == before_chat["messages"]
    originals = list((destination / "originals").iterdir())
    assert len(originals) == 1
    assert originals[0].read_bytes() == b"%PDF synthetic original"


def test_missing_registered_original_refuses_backup(tmp_path):
    source = workspace(tmp_path / "source")
    identifier = uuid4()
    record = {
        "document_id": str(identifier),
        "relative_path": f"originals/{uuid4()}.pdf",
        "sha256": "0" * 64,
        "size": 12,
    }
    with sqlite3.connect(source / "applications.sqlite3") as db:
        db.execute(
            "INSERT INTO workflow_records(kind, record_id, payload) VALUES ('document', ?, ?)",
            (identifier.hex, json.dumps(record)),
        )
    with pytest.raises(ArchiveError, match="registered original"):
        backup(source, tmp_path / "backup.zip", stopped=True)
    assert not (tmp_path / "backup.zip").exists()


def test_invalid_stored_document_metadata_has_a_safe_error(tmp_path):
    source = workspace(tmp_path / "source")
    with sqlite3.connect(source / "applications.sqlite3") as db:
        db.execute(
            "INSERT INTO workflow_records(kind, record_id, payload) "
            "VALUES ('document', ?, 'broken JSON')",
            (uuid4().hex,),
        )
    with pytest.raises(ArchiveError, match="metadata cannot be validated"):
        backup(source, tmp_path / "backup.zip", stopped=True)
    assert not (tmp_path / "backup.zip").exists()


@pytest.mark.parametrize("existing", ["file", "directory", "symlink"])
def test_restore_never_replaces_existing_destination(tmp_path, existing):
    _, target = archive(tmp_path)
    destination = tmp_path / "restored"
    if existing == "file":
        destination.write_bytes(b"synthetic prior data")
    elif existing == "directory":
        destination.mkdir()
    else:
        destination.symlink_to(tmp_path / "source", target_is_directory=True)
    with pytest.raises(ArchiveError):
        restore(target, destination)
    assert destination.exists()


@pytest.mark.parametrize(
    "name", ["../escape", "/absolute", "originals/../../escape", "chats\\escape", "chats//escape"]
)
def test_restore_rejects_traversal_before_destination_creation(tmp_path, name):
    _, target = archive(tmp_path)
    rewrite(target, extra=(name, b"synthetic"))
    with pytest.raises(ArchiveError):
        restore(target, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()
    assert not (tmp_path / "escape").exists()


def test_restore_rejects_symlink_members_and_duplicate_names(tmp_path):
    _, target = archive(tmp_path)
    link = zipfile.ZipInfo("originals/synthetic.pdf")
    link.create_system = 3
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    rewrite(target, extra=(link, b"../outside"))
    with pytest.raises(ArchiveError, match="links"):
        restore(target, tmp_path / "restored")
    target.unlink()
    backup(tmp_path / "source", target, stopped=True)
    with pytest.warns(UserWarning), zipfile.ZipFile(target, "a") as output:
        output.writestr("applications.sqlite3", b"duplicate")
    with pytest.raises(ArchiveError, match="duplicate"):
        restore(target, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()


def test_tamper_and_oversize_refuse_restore_without_publishing(tmp_path, monkeypatch):
    _, target = archive(tmp_path)
    rewrite(target, modify=lambda data: data.__setitem__("applications.sqlite3", b"tampered"))
    with pytest.raises(ArchiveError):
        restore(target, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()
    monkeypatch.setattr("study_abroad.application.workspace_archive.MAX_BYTES", 1)
    with pytest.raises(ArchiveError, match="bounded"):
        restore(target, tmp_path / "restored")


def test_backup_includes_manifest_in_limit_and_every_successful_boundary_backup_restores(
    tmp_path, monkeypatch
):
    source, first = archive(tmp_path)
    with zipfile.ZipFile(first) as saved:
        full_size = sum(info.file_size for info in saved.infolist())
    monkeypatch.setattr("study_abroad.application.workspace_archive.MAX_BYTES", full_size)
    target = tmp_path / "boundary.zip"
    backup(source, target, stopped=True)
    restore(target, tmp_path / "restored")
    assert (tmp_path / "restored/applications.sqlite3").exists()
    monkeypatch.setattr("study_abroad.application.workspace_archive.MAX_BYTES", full_size - 1)
    with pytest.raises(ArchiveError, match="size limit"):
        backup(source, tmp_path / "too-large.zip", stopped=True)
    assert not (tmp_path / "too-large.zip").exists()


def test_source_symlinks_and_unknown_state_fail_without_copying(tmp_path):
    source = workspace(tmp_path / "source")
    (source / "originals").symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(ArchiveError, match="Symlink"):
        backup(source, tmp_path / "backup.zip", stopped=True)
    (source / "originals").unlink()
    (source / "unrecognized-state.json").write_text("synthetic future state")
    with pytest.raises(ArchiveError, match="Unsupported"):
        backup(source, tmp_path / "backup.zip", stopped=True)


def test_backup_archive_is_exclusive_and_outside_source(tmp_path):
    source, target = archive(tmp_path)
    before = hashlib.sha256(target.read_bytes()).hexdigest()
    with pytest.raises(ArchiveError, match="new archive"):
        backup(source, target, stopped=True)
    assert hashlib.sha256(target.read_bytes()).hexdigest() == before
    with pytest.raises(ArchiveError, match="outside"):
        backup(source, source / "bad.zip", stopped=True)


def test_sqlite_sidecar_symlink_is_refused_before_sqlite_opens_it(tmp_path):
    source = workspace(tmp_path / "source")
    (source / "applications.sqlite3-wal").symlink_to(source / "applications.sqlite3")
    with pytest.raises(ArchiveError, match="Symlink"):
        backup(source, tmp_path / "backup.zip", stopped=True)


def test_archive_file_count_is_checked_before_writing_destination(tmp_path, monkeypatch):
    _, target = archive(tmp_path)
    monkeypatch.setattr("study_abroad.application.workspace_archive.MAX_FILES", 0)
    with pytest.raises(ArchiveError, match="file-count"):
        restore(target, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()
