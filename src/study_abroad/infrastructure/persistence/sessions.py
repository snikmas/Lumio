"""Private chat metadata and process-safe single-turn ownership on Linux."""

import fcntl
import json
import sqlite3
import time
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import TypedDict
from uuid import UUID, uuid4

from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.private_files import (
    private_directory,
    private_file,
    private_sidecars,
)


class SessionSummary(TypedDict):
    session_id: str
    title: str
    route: str
    status: str
    created_at: str
    updated_at: str
    error_code: str | None


class SessionInfo(SessionSummary):
    policy: JsonObject
    cloud_consent: int
    stop_requested: int
    consent_revision: int
    reservation: int
    turn_stop_requested: int
    title_source: str


_session_info = TypeAdapter(SessionInfo)
_session_summary = TypeAdapter(SessionSummary)
_PROJECTION_WAIT_SECONDS = 5.0


def session_id(value: str) -> str:
    try:
        return str(UUID(value))
    except (ValueError, TypeError, AttributeError):
        raise ChatError("invalid_session", "A valid chat session ID is required.") from None


class SessionStore:
    def __init__(self, directory: Path) -> None:
        self.directory = Path(directory)
        self.database = self.directory / "sessions.sqlite3"
        self.checkpoints = self.directory / "checkpoints.sqlite3"

    @contextmanager
    def connection(self, *, create: bool = False) -> Iterator[sqlite3.Connection]:
        if not create and not self.database.exists():
            raise ChatError("session_not_found", "No saved chat was found.")
        try:
            private_directory(self.directory)
            private_file(self.database)
            private_sidecars(self.database)
            with closing(sqlite3.connect(self.database, timeout=5)) as connection, connection:
                connection.row_factory = sqlite3.Row
                version = connection.execute("PRAGMA user_version").fetchone()[0]
                if version not in (0, 1, 2, 3, 4):
                    raise ChatError("session_schema", "This chat store version is unsupported.")
                if version < 4:
                    self._migrate(connection)
                yield connection
            private_sidecars(self.database)
        except (OSError, sqlite3.Error, ValueError):
            raise ChatError(
                "session_storage_error", "Chat storage could not be accessed."
            ) from None

    @staticmethod
    def _migrate(connection: sqlite3.Connection) -> None:
        connection.execute("BEGIN IMMEDIATE")
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version == 0:
            connection.execute("""CREATE TABLE IF NOT EXISTS chat_sessions (
                session_id TEXT PRIMARY KEY, title TEXT NOT NULL,
                route TEXT NOT NULL, policy TEXT NOT NULL,
                cloud_consent INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                status TEXT NOT NULL, error_code TEXT,
                stop_requested INTEGER NOT NULL DEFAULT 0,
                consent_revision INTEGER NOT NULL DEFAULT 0,
                reservation INTEGER NOT NULL DEFAULT 0
            )""")
        if version < 2:
            # A prior process may have initialized the original table without
            # committing its version marker.
            columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(chat_sessions)")
            }
            if "consent_revision" not in columns:
                connection.execute(
                    "ALTER TABLE chat_sessions ADD COLUMN "
                    "consent_revision INTEGER NOT NULL DEFAULT 0"
                )
            if "reservation" not in columns:
                connection.execute(
                    "ALTER TABLE chat_sessions ADD COLUMN reservation INTEGER NOT NULL DEFAULT 0"
                )
        if version < 3:
            columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(chat_sessions)")
            }
            if "turn_stop_requested" not in columns:
                connection.execute(
                    "ALTER TABLE chat_sessions ADD COLUMN "
                    "turn_stop_requested INTEGER NOT NULL DEFAULT 0"
                )
            connection.execute("PRAGMA user_version=3")
        if version < 4:
            columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(chat_sessions)")
            }
            if "title_source" not in columns:
                connection.execute(
                    "ALTER TABLE chat_sessions ADD COLUMN "
                    "title_source TEXT NOT NULL DEFAULT 'custom'"
                )
                connection.execute(
                    "UPDATE chat_sessions SET title_source='pending' "
                    "WHERE title IN ('New chat','新对话')"
                )
            connection.execute("PRAGMA user_version=4")
        connection.commit()

    def create(
        self,
        *,
        title: str,
        route: str,
        policy: JsonObject,
        cloud_consent: bool = False,
        reservation_id: str | None = None,
    ) -> SessionInfo:
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
            raise ChatError("invalid_title", "Chat title must contain 1 to 120 characters.")
        identifier = session_id(reservation_id) if reservation_id else str(uuid4())
        now = datetime.now(UTC).isoformat()
        with self.connection(create=True) as connection:
            connection.execute(
                "INSERT INTO chat_sessions "
                "(session_id,title,route,policy,cloud_consent,created_at,updated_at,"
                "status,reservation,title_source) "
                "VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    identifier,
                    title.strip(),
                    route,
                    json.dumps(policy, sort_keys=True),
                    int(cloud_consent),
                    now,
                    now,
                    "idle",
                    int(reservation_id is not None),
                    "pending" if title.strip() in {"New chat", "新对话"} else "custom",
                ),
            )
        return self.get(identifier)

    def get(self, identifier: str) -> SessionInfo:
        identifier = session_id(identifier)
        with self.connection() as connection:
            row = connection.execute(
                "SELECT * FROM chat_sessions WHERE session_id=?", (identifier,)
            ).fetchone()
        if row is None:
            raise ChatError("session_not_found", "The selected chat was not found.")
        result = dict(row)
        result["policy"] = json.loads(result["policy"])
        return _session_info.validate_python(result)

    def list(self, *, limit: int | None = 50) -> list[SessionSummary]:
        if not self.database.exists():
            return []
        with self.connection() as connection:
            rows = connection.execute(
                "SELECT session_id,title,route,status,created_at,updated_at,error_code "
                "FROM chat_sessions WHERE reservation=0 "
                "ORDER BY updated_at DESC,session_id LIMIT ?",
                (-1 if limit is None else limit,),
            ).fetchall()
        return [_session_summary.validate_python(dict(row)) for row in rows]

    def accept_reservation(self, identifier: str, label: str) -> None:
        plain = "".join(character if character.isprintable() else " " for character in label)
        title = " ".join(plain.split())[:80].rstrip()
        with self.connection() as connection:
            connection.execute(
                "UPDATE chat_sessions SET reservation=0, title=CASE "
                "WHEN title IN ('新对话','New chat') AND ? != '' THEN ? ELSE title END "
                "WHERE session_id=? AND (reservation=1 OR title IN ('New chat','新对话'))",
                (title, title, session_id(identifier)),
            )

    def save_generated_title(self, identifier: str, title: str) -> None:
        from study_abroad.domain.chat_metadata import conversation_title

        generated = conversation_title(title)
        if not generated:
            return
        with self.connection() as connection:
            connection.execute(
                "UPDATE chat_sessions SET title=?,title_source='generated' "
                "WHERE session_id=? AND title_source='pending'",
                (generated, session_id(identifier)),
            )

    def update(
        self,
        identifier: str,
        *,
        status: str,
        error_code: str | None = None,
        stop_requested: bool | None = False,
        expected_consent_revision: int | None = None,
    ) -> None:
        identifier = session_id(identifier)
        self.get(identifier)
        with self.connection() as connection:
            updated = connection.execute(
                "UPDATE chat_sessions SET status=?,error_code=?,"
                "stop_requested=COALESCE(?,stop_requested),updated_at=? "
                "WHERE session_id=? AND consent_revision=COALESCE(?,consent_revision)",
                (
                    status,
                    error_code,
                    None if stop_requested is None else int(stop_requested),
                    datetime.now(UTC).isoformat(),
                    identifier,
                    expected_consent_revision,
                ),
            )
            if updated.rowcount != 1:
                raise ChatError("consent_conflict", "Chat permission changed before dispatch.")

    def clear_stop(
        self, identifier: str, *, expected_updated_at: str, include_turn: bool = False
    ) -> bool:
        """Clear only the preexisting stop an explicit new action observed."""
        identifier = session_id(identifier)
        with self.connection() as connection:
            result = connection.execute(
                "UPDATE chat_sessions SET status='idle',error_code=NULL,stop_requested=0,"
                "turn_stop_requested=CASE WHEN ? THEN 0 ELSE turn_stop_requested END,"
                "updated_at=? WHERE session_id=? AND stop_requested=1 AND updated_at=?",
                (include_turn, datetime.now(UTC).isoformat(), identifier, expected_updated_at),
            )
            return result.rowcount == 1

    def finish_turn(self, identifier: str, *, pending: bool) -> None:
        with self.connection() as connection:
            connection.execute(
                "UPDATE chat_sessions SET status=CASE WHEN ? THEN 'pending' "
                "WHEN stop_requested OR turn_stop_requested OR status='stopped' "
                "THEN 'stopped' ELSE 'idle' END,"
                "error_code=NULL,stop_requested=CASE WHEN ? THEN stop_requested ELSE 0 END,"
                "turn_stop_requested=CASE WHEN ? THEN turn_stop_requested ELSE 0 END,updated_at=? "
                "WHERE session_id=?",
                (pending, pending, pending, datetime.now(UTC).isoformat(), session_id(identifier)),
            )

    def consent(
        self,
        identifier: str,
        *,
        route: str,
        policy: JsonObject,
        granted: bool,
        expected_revision: int | None = None,
    ) -> int:
        """A stale client cannot grant permission to a newly selected route."""
        with self.connection() as connection:
            result = connection.execute(
                "UPDATE chat_sessions SET cloud_consent=?,consent_revision=consent_revision+1,"
                "updated_at=? WHERE session_id=? AND route=? AND policy=? "
                "AND consent_revision=COALESCE(?,consent_revision) RETURNING consent_revision",
                (
                    int(granted),
                    datetime.now(UTC).isoformat(),
                    session_id(identifier),
                    route,
                    json.dumps(policy, sort_keys=True),
                    expected_revision,
                ),
            ).fetchone()
            if result is None:
                if expected_revision is not None:
                    raise ChatError("consent_conflict", "Chat permission changed; reload consent.")
                raise ChatError("session_mode_mismatch", "Chat route changed; reload consent.")
            return int(result["consent_revision"])

    def transition_route(self, info: SessionInfo, *, route: str, policy: JsonObject) -> None:
        """Atomically record explicit route consent, retaining all execution metadata.

        Caller owns the chat and workspace write locks. A concurrent revocation or
        Stop invalidates this snapshot rather than being overwritten.
        """
        now = datetime.now(UTC).isoformat()
        with self.connection() as connection:
            result = connection.execute(
                "UPDATE chat_sessions SET route=?,policy=?,cloud_consent=1,"
                "consent_revision=consent_revision+1,updated_at=? "
                "WHERE session_id=? AND route=? AND policy=? AND updated_at=? "
                "AND cloud_consent=? AND stop_requested=? AND status=? AND consent_revision=? "
                "AND error_code IS ?",
                (
                    route,
                    json.dumps(policy, sort_keys=True),
                    now,
                    info["session_id"],
                    info["route"],
                    json.dumps(info["policy"], sort_keys=True),
                    info["updated_at"],
                    info["cloud_consent"],
                    info["stop_requested"],
                    info["status"],
                    info["consent_revision"],
                    info["error_code"],
                ),
            )
            if result.rowcount != 1:
                raise ChatError(
                    "context_conflict", "Chat permission changed; inspect before switching."
                )
            connection.execute("""CREATE TABLE IF NOT EXISTS chat_route_transitions (
                transition_id INTEGER PRIMARY KEY,
                session_id TEXT NOT NULL,
                previous_route TEXT NOT NULL, previous_policy TEXT NOT NULL,
                route TEXT NOT NULL, policy TEXT NOT NULL,
                consent_granted_at TEXT NOT NULL
            )""")
            connection.execute(
                "INSERT INTO chat_route_transitions "
                "(session_id,previous_route,previous_policy,route,policy,consent_granted_at) "
                "VALUES (?,?,?,?,?,?)",
                (
                    info["session_id"],
                    info["route"],
                    json.dumps(info["policy"], sort_keys=True),
                    route,
                    json.dumps(policy, sort_keys=True),
                    now,
                ),
            )

    def clear_turn_stop(self, identifier: str, *, expected_updated_at: str) -> bool:
        with self.connection() as connection:
            cleared = connection.execute(
                "UPDATE chat_sessions SET turn_stop_requested=0,updated_at=? "
                "WHERE session_id=? AND turn_stop_requested=1 AND updated_at=?",
                (datetime.now(UTC).isoformat(), session_id(identifier), expected_updated_at),
            )
            return cleared.rowcount == 1

    def request_stop(
        self, identifier: str, *, route: str, policy: JsonObject, foreground: bool = False
    ) -> None:
        """Record cancellation intent before waiting for workspace/job locks."""
        update = (
            "turn_stop_requested=1"
            if foreground
            else "stop_requested=1,cloud_consent=0,consent_revision=consent_revision+1"
        )
        with self.connection() as connection:
            result = connection.execute(
                f"UPDATE chat_sessions SET status='stopping',{update},updated_at=? "
                "WHERE session_id=? AND route=? AND policy=?",
                (
                    datetime.now(UTC).isoformat(),
                    session_id(identifier),
                    route,
                    json.dumps(policy, sort_keys=True),
                ),
            )
            if result.rowcount != 1:
                raise ChatError(
                    "session_mode_mismatch", "Chat route changed; reload before stopping."
                )

    @contextmanager
    def claim(self, identifier: str) -> Iterator[None]:
        identifier = session_id(identifier)
        self.get(identifier)
        # Reject concurrent mutations immediately. An existing read projection
        # may finish before this owner starts; it must not reject a user turn.
        with self._lock(identifier), self._lock(identifier, projection=True, wait=True):
            yield

    @contextmanager
    def observe(self, identifier: str) -> Iterator[None]:
        """Project recovery availability without competing for turn ownership."""
        identifier = session_id(identifier)
        self.get(identifier)
        with self._lock(identifier, projection=True, shared=True):
            yield

    @contextmanager
    def _lock(
        self, identifier: str, *, projection: bool = False, shared: bool = False, wait: bool = False
    ) -> Iterator[None]:
        try:
            locks = private_directory(self.directory / "locks")
            suffix = ".projection" if projection else ""
            path = private_file(locks / f"{identifier}{suffix}.lock")
            with path.open("r+b") as lock:
                deadline = time.monotonic() + _PROJECTION_WAIT_SECONDS
                while True:
                    try:
                        mode = fcntl.LOCK_SH if shared else fcntl.LOCK_EX
                        fcntl.flock(lock, mode | fcntl.LOCK_NB)
                        break
                    except BlockingIOError:
                        if not wait or time.monotonic() >= deadline:
                            raise ChatError(
                                "session_busy", "Another process is working in this chat."
                            ) from None
                        time.sleep(0.01)
                try:
                    yield
                finally:
                    fcntl.flock(lock, fcntl.LOCK_UN)
        except OSError:
            raise ChatError(
                "session_storage_error", "Chat ownership could not be acquired."
            ) from None
