"""Explicit SQLite engine creation; importing this module creates no files."""

import sqlite3
from contextlib import closing
from pathlib import Path
from threading import Lock

from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import URL, Connection, Engine, create_engine, event

from study_abroad.infrastructure.private_files import (
    private_directory,
    private_existing_file,
    private_file,
    private_sidecars,
)

# Alembic installs process-global context proxies even for a no-op upgrade.
_migration_lock = Lock()


def sqlite_storage_busy(error: Exception) -> bool:
    """Classify SQLite BUSY by code without exposing database statements."""
    original = getattr(error, "orig", error)
    code = getattr(original, "sqlite_errorcode", None)
    return isinstance(original, sqlite3.OperationalError) and (
        isinstance(code, int) and code & 0xFF == sqlite3.SQLITE_BUSY
    )


def _secure_database(path: Path) -> Path:
    path = Path(path)
    if path.is_symlink():
        raise ValueError("Symlink database paths are not accepted.")
    parent = path.parent
    if parent != Path(".") and parent != Path(parent.anchor):
        if parent.is_symlink():
            raise ValueError("Symlink database directories are not accepted.")
        private_directory(parent)
    private_file(path)
    private_sidecars(path)
    return path


def initialize_database(path: Path, *, require_existing: bool = False) -> None:
    """Explicitly apply packaged additive migrations; never load runtime secrets."""
    from alembic import command

    if require_existing and not path.is_file():
        raise ValueError("No existing workspace database is available.")
    _secure_database(path)
    if require_existing:
        # A read may upgrade a known workspace, but must not initialize an empty
        # or unrelated file and misreport lost application data as an empty list.
        try:
            with closing(sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True)) as db:
                revision = db.execute("SELECT version_num FROM alembic_version").fetchone()
            if revision is None:
                raise ValueError("Existing workspace has no schema revision.")
        except sqlite3.DatabaseError:
            raise ValueError("Existing workspace has no valid schema revision.") from None
    config = Config()
    config.set_main_option("script_location", str(Path(__file__).with_name("migrations")))
    head = ScriptDirectory.from_config(config).get_current_head()
    try:
        with closing(sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True)) as db:
            revisions = db.execute("SELECT version_num FROM alembic_version").fetchall()
        if revisions == [(head,)]:
            return
    except sqlite3.DatabaseError:
        if require_existing:
            raise ValueError("Existing workspace has no valid schema revision.") from None
    url = URL.create("sqlite", database=str(path)).render_as_string(hide_password=False)
    config.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    with _migration_lock:
        command.upgrade(config, "head")


def create_sqlite_engine(path: Path) -> Engine:
    path = _secure_database(path)
    engine = create_engine(URL.create("sqlite", database=str(path)), connect_args={"timeout": 5})

    @event.listens_for(engine, "connect")
    def configure_connection(connection: sqlite3.Connection, _record: object) -> None:
        # SQLAlchemy owns BEGIN, including DDL transactions on Python 3.12 SQLite.
        connection.isolation_level = None
        connection.execute("PRAGMA foreign_keys=ON")

    def secure_database_files(*_args: object) -> None:
        private_existing_file(path)
        private_sidecars(path)

    def secure_sidecar_files(*_args: object) -> None:
        private_sidecars(path)

    for name in ("connect", "begin", "commit", "rollback", "close"):
        event.listen(engine, name, secure_database_files)
    event.listen(engine, "after_cursor_execute", secure_sidecar_files)

    @event.listens_for(engine, "begin")
    def begin_transaction(connection: Connection) -> None:
        immediate = connection.get_execution_options().get("sqlite_immediate", False)
        connection.exec_driver_sql("BEGIN IMMEDIATE" if immediate else "BEGIN")

    return engine
