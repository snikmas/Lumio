"""Explicit SQLite engine creation; importing this module creates no files."""

import sqlite3
from pathlib import Path

from sqlalchemy import URL, Connection, Engine, create_engine, event

from study_abroad.infrastructure.private_files import (
    private_directory,
    private_existing_file,
    private_file,
    private_sidecars,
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


def initialize_database(path: Path) -> None:
    """Explicitly apply packaged additive migrations; never load runtime secrets."""
    from alembic import command
    from alembic.config import Config

    _secure_database(path)
    config = Config()
    config.set_main_option("script_location", str(Path(__file__).with_name("migrations")))
    url = URL.create("sqlite", database=str(path)).render_as_string(hide_password=False)
    config.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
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
