"""Private permissions and failed-registration cleanup for synthetic storage."""

import os
import sqlite3
import stat
from contextlib import contextmanager
from pathlib import Path

import pytest
from sqlalchemy import event
from sqlalchemy.exc import OperationalError

from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.runtime import open_workflow
from study_abroad.infrastructure.documents import LocalDocumentStore
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)

FIXTURES = Path(__file__).parent / "fixtures" / "programmes"
POSIX_ONLY = pytest.mark.skipif(os.name != "posix", reason="POSIX file permissions")


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


@contextmanager
def permissive_umask():
    previous = os.umask(0)
    try:
        yield
    finally:
        os.umask(previous)


def inbox_file(store: LocalDocumentStore, name: str = "synthetic.pdf") -> Path:
    store.inbox.mkdir(parents=True, exist_ok=True)
    path = store.inbox / name
    path.write_bytes(b"%PDF-1.4 synthetic applicant fixture only\n")
    return path


@POSIX_ONLY
def test_database_directory_and_file_are_private_under_permissive_umask(tmp_path):
    outer = tmp_path / "outer"
    outer.mkdir()
    os.chmod(outer, 0o755)
    workspace = outer / "workspace"
    path = workspace / "applications.sqlite3"
    with permissive_umask():
        initialize_database(path)
        engine = create_sqlite_engine(path)
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql("CREATE TABLE sample (id INTEGER)")
        finally:
            engine.dispose()
    assert mode(workspace) == 0o700
    assert mode(path) == 0o600
    assert mode(outer) == 0o755


@POSIX_ONLY
def test_existing_permissive_database_is_tightened(tmp_path):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    os.chmod(workspace, 0o755)
    path = workspace / "applications.sqlite3"
    path.touch()
    os.chmod(path, 0o644)
    with permissive_umask():
        engine = create_sqlite_engine(path)
        engine.dispose()
    assert mode(workspace) == 0o700
    assert mode(path) == 0o600


@POSIX_ONLY
def test_originals_and_copies_are_private_under_permissive_umask(tmp_path):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    os.chmod(workspace, 0o755)
    store = LocalDocumentStore(workspace)
    store.inbox.mkdir()
    store.originals.mkdir()
    os.chmod(store.inbox, 0o755)
    os.chmod(store.originals, 0o755)
    source = inbox_file(store)
    with permissive_umask():
        document = store.register(source, kind="transcript", mode="fixture")
    original = workspace / document.relative_path
    assert mode(workspace) == 0o700
    assert mode(store.originals) == 0o700
    assert mode(original) == 0o600
    assert source.read_bytes() == b"%PDF-1.4 synthetic applicant fixture only\n"


@POSIX_ONLY
def test_symlinked_private_paths_are_rejected_before_permission_changes(tmp_path):
    target = tmp_path / "target"
    target.mkdir()
    os.chmod(target, 0o755)
    linked = tmp_path / "linked"
    linked.symlink_to(target, target_is_directory=True)
    with pytest.raises(ValueError, match="[Ss]ymlink"):
        LocalDocumentStore(linked)

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    store = LocalDocumentStore(workspace)
    source = inbox_file(store)
    store.originals.symlink_to(target, target_is_directory=True)
    with pytest.raises(ValueError, match="[Ss]ymlink"):
        store.register(source, kind="transcript", mode="fixture")
    assert mode(target) == 0o755
    assert list(target.iterdir()) == []

    outside = tmp_path / "outside.sqlite3"
    outside.write_bytes(b"synthetic")
    os.chmod(outside, 0o644)
    workspace.joinpath("applications.sqlite3").symlink_to(outside)
    with pytest.raises(ValueError, match="[Ss]ymlink"):
        initialize_database(workspace / "applications.sqlite3")
    assert mode(outside) == 0o644
    assert outside.read_bytes() == b"synthetic"

    linked_database_dir = tmp_path / "linked-database"
    linked_database_dir.symlink_to(target, target_is_directory=True)
    with pytest.raises(ValueError, match="[Ss]ymlink"):
        initialize_database(linked_database_dir / "applications.sqlite3")
    assert mode(target) == 0o755


@POSIX_ONLY
def test_delete_journal_is_private_while_transaction_is_open(tmp_path):
    path = tmp_path / "workspace" / "applications.sqlite3"
    with permissive_umask():
        initialize_database(path)
        engine = create_sqlite_engine(path)
        try:
            with engine.begin() as connection:
                connection.exec_driver_sql("CREATE TABLE notes (id INTEGER)")
                journal = Path(f"{path}-journal")
                assert journal.exists()
                assert mode(journal) == 0o600
        finally:
            engine.dispose()


@POSIX_ONLY
def test_sqlite_sidecars_are_private_while_present(tmp_path):
    path = tmp_path / "workspace" / "applications.sqlite3"
    with permissive_umask():
        initialize_database(path)
        connection = sqlite3.connect(path)
        try:
            assert connection.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
        finally:
            connection.close()
        engine = create_sqlite_engine(path)
        try:
            with engine.connect() as connection:
                connection.exec_driver_sql("SELECT count(*) FROM application_drafts").fetchone()
                sidecars = [
                    Path(f"{path}{suffix}")
                    for suffix in ("-journal", "-wal", "-shm")
                    if Path(f"{path}{suffix}").exists()
                ]
                assert sidecars
                assert all(mode(sidecar) == 0o600 for sidecar in sidecars)
        finally:
            engine.dispose()


def test_failed_registration_removes_only_the_new_copy(tmp_path):
    workspace = tmp_path / "workspace"
    with open_workflow(workspace, FIXTURES) as service:
        first_source = inbox_file(service.documents, "first.pdf")
        first = service.register_document(first_source, kind="transcript", mode="fixture")
        first_copy = workspace / first.relative_path
        second_source = inbox_file(service.documents, "second.pdf")

        def fail_commit(_connection):
            raise OperationalError("COMMIT", {}, sqlite3.OperationalError("controlled disk full"))

        event.listen(service.records.engine, "commit", fail_commit)
        try:
            with pytest.raises(ApplicationStorageError):
                service.register_document(second_source, kind="transcript", mode="fixture")
        finally:
            event.remove(service.records.engine, "commit", fail_commit)

        assert second_source.exists()
        assert first_copy.exists()
        assert [item.name for item in service.documents.originals.iterdir()] == [first_copy.name]
        service.documents.verify(first)
        third = service.register_document(second_source, kind="transcript", mode="fixture")
        assert third.document_id != first.document_id
        assert len(list(service.documents.originals.iterdir())) == 2


def test_failed_registration_does_not_consume_the_original_limit(tmp_path):
    workspace = tmp_path / "workspace"
    with open_workflow(workspace, FIXTURES) as service:
        originals = service.documents.originals
        originals.mkdir(parents=True, exist_ok=True)
        for index in range(99):
            (originals / f"existing-{index}.pdf").write_bytes(b"synthetic")
        source = inbox_file(service.documents)

        def fail_commit(_connection):
            raise OperationalError("COMMIT", {}, sqlite3.OperationalError("controlled disk full"))

        event.listen(service.records.engine, "commit", fail_commit)
        try:
            with pytest.raises(ApplicationStorageError):
                service.register_document(source, kind="transcript", mode="fixture")
        finally:
            event.remove(service.records.engine, "commit", fail_commit)

        assert len(list(originals.iterdir())) == 99
        service.register_document(source, kind="transcript", mode="fixture")
        assert len(list(originals.iterdir())) == 100


def test_copy_failure_leaves_no_partial_original(monkeypatch, tmp_path):
    workspace = tmp_path / "workspace"
    with open_workflow(workspace, FIXTURES) as service:
        source = inbox_file(service.documents)

        def fail_fdopen(_descriptor, *_args, **_kwargs):
            raise OSError("controlled copy failure")

        monkeypatch.setattr("study_abroad.infrastructure.documents.os.fdopen", fail_fdopen)
        with pytest.raises(OSError, match="controlled copy failure"):
            service.register_document(source, kind="transcript", mode="fixture")

        assert source.exists()
        assert service.documents.originals.exists()
        assert list(service.documents.originals.iterdir()) == []


@POSIX_ONLY
def test_database_does_not_chmod_project_source_directory(tmp_path):
    project = tmp_path / "project"
    project.mkdir(mode=0o755)
    project.chmod(0o755)
    (project / "pyproject.toml").write_text("# synthetic project marker\n")
    database = project / "applications.sqlite3"
    engine = create_sqlite_engine(database)
    engine.dispose()
    assert mode(project) == 0o755
    assert mode(database) == 0o600


@POSIX_ONLY
def test_symlink_ancestor_is_rejected_before_chmod_or_creation(tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir(mode=0o755)
    outside.chmod(0o755)
    existing = outside / "existing"
    existing.mkdir(mode=0o755)
    existing.chmod(0o755)
    alias = tmp_path / "alias"
    alias.symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError, match="[Ss]ymlink"):
        create_sqlite_engine(alias / "existing" / "applications.sqlite3")
    assert mode(existing) == 0o755
    assert not (existing / "applications.sqlite3").exists()


@pytest.mark.parametrize("actually_committed", [False, True])
def test_uncertain_registration_keeps_copy_and_recovers_on_next_registration(
    tmp_path, actually_committed
):
    from study_abroad.domain.workflow import Document

    workspace = tmp_path / "workspace"
    with open_workflow(workspace, FIXTURES) as service:
        source = inbox_file(service.documents)
        original_transaction = service.records.transaction

        @contextmanager
        def unavailable_transaction(*, write=True):
            if not write:
                raise ApplicationStorageError("Controlled recovery read unavailable.")
            with original_transaction(write=True) as tx:
                yield tx
                if not actually_committed:
                    raise ApplicationStorageError("Controlled failure before commit.")
            raise ApplicationStorageError("Controlled reported failure after real commit.")

        service.records.transaction = unavailable_transaction
        try:
            with pytest.raises(ApplicationStorageError):
                service.register_document(source, kind="transcript", mode="fixture")
        finally:
            service.records.transaction = original_transaction
        assert source.exists()
        pending = service.documents.registrations_to_recover()
        assert len(pending) == 1
        kept_copy = workspace / pending[0].relative_path
        assert kept_copy.exists()
        recovery = workspace / ".registration-recovery" / f"{pending[0].document_id}.json"
        assert mode(recovery) == 0o600
        with original_transaction(write=False) as tx:
            previous = tx.list("document", Document)
        assert len(previous) == int(actually_committed)

        replacement = service.register_document(source, kind="transcript", mode="fixture")
        assert kept_copy.exists() is actually_committed
        assert replacement.document_id != pending[0].document_id
        assert service.documents.registrations_to_recover() == []
        with original_transaction(write=False) as tx:
            saved = tx.list("document", Document)
        assert len(saved) == 1 + int(actually_committed)
        assert len(list(service.documents.originals.iterdir())) == len(saved)


def test_permission_checks_preserve_live_sqlite_writer_lock(tmp_path):
    import sqlite3
    import subprocess
    import sys

    from study_abroad.infrastructure.private_files import private_existing_file

    path = tmp_path / "locked.sqlite3"
    owner = sqlite3.connect(path, isolation_level=None)
    try:
        owner.execute("CREATE TABLE lock_proof (value INTEGER)")
        owner.execute("BEGIN IMMEDIATE")
        private_existing_file(path)
        assert owner.in_transaction
        child = subprocess.run(
            [
                sys.executable,
                "-c",
                """
import sqlite3, sys
connection = sqlite3.connect(sys.argv[1], timeout=0)
try:
    connection.execute("BEGIN IMMEDIATE")
except sqlite3.OperationalError as error:
    assert "locked" in str(error)
    print("writer remains locked")
else:
    raise SystemExit("permission check released another connection's lock")
""",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=10,
        )
        assert child.returncode == 0, child.stderr
        assert child.stdout.strip() == "writer remains locked"
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    finally:
        owner.close()
