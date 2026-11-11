"""Private chat metadata and process-safe single-turn ownership on Linux."""

import fcntl
import json
import sqlite3
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from study_abroad.agent.chat import ChatError
from study_abroad.infrastructure.private_files import (
    private_directory,
    private_file,
    private_sidecars,
)


def session_id(value: str) -> str:
    try:
        return str(UUID(value))
    except (ValueError, TypeError, AttributeError):
        raise ChatError("invalid_session", "A valid chat session ID is required.") from None


class SessionStore:
    def __init__(self, directory: Path):
        self.directory = Path(directory)
        self.database = self.directory / "sessions.sqlite3"
        self.checkpoints = self.directory / "checkpoints.sqlite3"

    @contextmanager
    def connection(self, *, create=False):
        if not create and not self.database.exists():
            raise ChatError("session_not_found", "No saved chat was found.")
        try:
            private_directory(self.directory)
            private_file(self.database)
            private_sidecars(self.database)
            with closing(sqlite3.connect(self.database, timeout=5)) as connection, connection:
                connection.row_factory = sqlite3.Row
                version = connection.execute("PRAGMA user_version").fetchone()[0]
                if version not in (0, 1):
                    raise ChatError("session_schema", "This chat store version is unsupported.")
                if create:
                    connection.execute("""CREATE TABLE IF NOT EXISTS chat_sessions (
                        session_id TEXT PRIMARY KEY, title TEXT NOT NULL,
                        route TEXT NOT NULL, policy TEXT NOT NULL,
                        cloud_consent INTEGER NOT NULL DEFAULT 0,
                        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                        status TEXT NOT NULL, error_code TEXT,
                        stop_requested INTEGER NOT NULL DEFAULT 0
                    )""")
                    connection.execute("PRAGMA user_version=1")
                yield connection
            private_sidecars(self.database)
        except (OSError, sqlite3.Error, ValueError):
            raise ChatError(
                "session_storage_error", "Chat storage could not be accessed."
            ) from None

    def create(self, *, title: str, route: str, policy: dict, cloud_consent=False) -> dict:
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
            raise ChatError("invalid_title", "Chat title must contain 1 to 120 characters.")
        identifier = str(uuid4())
        now = datetime.now(UTC).isoformat()
        with self.connection(create=True) as connection:
            connection.execute(
                "INSERT INTO chat_sessions VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    identifier,
                    title.strip(),
                    route,
                    json.dumps(policy, sort_keys=True),
                    int(cloud_consent),
                    now,
                    now,
                    "idle",
                    None,
                    0,
                ),
            )
        return self.get(identifier)

    def get(self, identifier: str) -> dict:
        identifier = session_id(identifier)
        with self.connection() as connection:
            row = connection.execute(
                "SELECT * FROM chat_sessions WHERE session_id=?", (identifier,)
            ).fetchone()
        if row is None:
            raise ChatError("session_not_found", "The selected chat was not found.")
        result = dict(row)
        result["policy"] = json.loads(result["policy"])
        return result

    def list(self, *, limit=50) -> list[dict]:
        if not self.database.exists():
            return []
        with self.connection() as connection:
            rows = connection.execute(
                "SELECT session_id,title,route,status,created_at,updated_at,error_code "
                "FROM chat_sessions ORDER BY updated_at DESC,session_id LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(row) for row in rows]

    def update(self, identifier: str, *, status: str, error_code=None, stop_requested=False):
        identifier = session_id(identifier)
        self.get(identifier)
        with self.connection() as connection:
            connection.execute(
                "UPDATE chat_sessions SET status=?,error_code=?,"
                "stop_requested=COALESCE(?,stop_requested),updated_at=? "
                "WHERE session_id=?",
                (
                    status,
                    error_code,
                    None if stop_requested is None else int(stop_requested),
                    datetime.now(UTC).isoformat(),
                    identifier,
                ),
            )

    @contextmanager
    def claim(self, identifier: str):
        identifier = session_id(identifier)
        self.get(identifier)
        try:
            locks = private_directory(self.directory / "locks")
            path = private_file(locks / f"{identifier}.lock")
            with path.open("r+b") as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    raise ChatError(
                        "session_busy", "Another process is working in this chat."
                    ) from None
                try:
                    yield
                finally:
                    fcntl.flock(lock, fcntl.LOCK_UN)
        except OSError:
            raise ChatError(
                "session_storage_error", "Chat ownership could not be acquired."
            ) from None
