"""Durable HTTP replay receipts; uncertain work is never automatically dispatched again."""

import fcntl
import hashlib
import json
import sqlite3
from collections.abc import Callable, Collection, Iterator
from contextlib import closing, contextmanager
from pathlib import Path

from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.domain.chat_records import ActionReceipt as ActionReceipt
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.private_files import (
    private_directory,
    private_existing_file,
    private_file,
    private_sidecars,
)

_receipt = TypeAdapter(ActionReceipt)


def action_fingerprint(payload: JsonObject) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


class BrowserActions:
    def __init__(self, workspace: Path) -> None:
        self.path = workspace / "browser-actions.sqlite3"

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        private_directory(self.path.parent)
        private_file(self.path)
        with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute(
                "CREATE TABLE IF NOT EXISTS actions (id TEXT PRIMARY KEY, "
                "scope TEXT NOT NULL, operation TEXT NOT NULL, fingerprint TEXT NOT NULL, "
                "state TEXT NOT NULL, result TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)"
            )
            yield db

    def perform(
        self,
        action_id: str,
        scope: str,
        operation: str,
        payload: JsonObject,
        execute: Callable[[], JsonObject],
        *,
        recover_pending: bool = False,
    ) -> JsonObject:
        # Only operations with a separate durable idempotency key may resume pending work.
        with self.claim(action_id):
            return self._perform(action_id, scope, operation, payload, execute, recover_pending)

    @contextmanager
    def claim(self, action_id: str, *, wait: bool = False) -> Iterator[None]:
        directory = private_directory(self.path.parent / ".browser-action-locks")
        path = private_file(directory / (hashlib.sha256(action_id.encode()).hexdigest() + ".lock"))
        with path.open("r+b") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ChatError(
                    "outcome_unknown", "This request is still executing; inspect its saved state."
                ) from None
            try:
                yield
            finally:
                fcntl.flock(lock, fcntl.LOCK_UN)

    def interrupt_abandoned(self, scope: str, *, operations: Collection[str] | None = None) -> None:
        """Explicit stop can settle unowned intents without replaying their work."""
        if not self.path.exists():
            return
        with self.connection() as db:
            identifiers = [
                row["id"]
                for row in db.execute(
                    "SELECT id,operation FROM actions WHERE scope=? AND state='pending'", (scope,)
                )
                if operations is None or row["operation"] in operations
            ]
        for identifier in identifiers:
            try:
                with self.claim(identifier), self.connection() as db:
                    result = {
                        "ok": False,
                        "error": {
                            "code": "outcome_unknown",
                            "message": (
                                "The abandoned request was stopped. Its outcome may be "
                                "recorded in saved work; it was not repeated."
                            ),
                        },
                    }
                    db.execute(
                        "UPDATE actions SET state='interrupted', result=? "
                        "WHERE id=? AND state='pending'",
                        (json.dumps(result), identifier),
                    )
            except ChatError as error:
                if error.code != "outcome_unknown":
                    raise

    def _perform(
        self,
        action_id: str,
        scope: str,
        operation: str,
        payload: JsonObject,
        execute: Callable[[], JsonObject],
        recover_pending: bool,
    ) -> JsonObject:
        digest = action_fingerprint(payload)
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute("SELECT * FROM actions WHERE id=?", (action_id,)).fetchone()
            if old:
                if (old["scope"], old["operation"], old["fingerprint"]) != (
                    scope,
                    operation,
                    digest,
                ):
                    raise ChatError("action_conflict", "Action ID belongs to another request.")
                if old["state"] != "pending":
                    return json_object(json.loads(old["result"]))
                if not recover_pending:
                    raise ChatError(
                        "outcome_unknown",
                        "Action is running or was interrupted. "
                        "Inspect saved work; this request was not dispatched again.",
                    )
            else:
                db.execute(
                    "INSERT INTO actions(id,scope,operation,fingerprint,state) VALUES(?,?,?,?,?)",
                    (action_id, scope, operation, digest, "pending"),
                )
        # Commit the intent before any application/model dispatch. Never hold a DB
        # transaction during work, including network requests and document copying.
        result = execute()
        with self.connection() as db:
            db.execute(
                "UPDATE actions SET state='done',result=? WHERE id=?",
                (json.dumps(result, ensure_ascii=False), action_id),
            )
        return result

    def lookup(self, action_id: str, scope: str) -> ActionReceipt | None:
        try:
            private_existing_file(self.path)
            if not self.path.exists():
                return None
            private_sidecars(self.path)
            with closing(
                sqlite3.connect(f"{self.path.absolute().as_uri()}?mode=ro", uri=True)
            ) as db:
                db.row_factory = sqlite3.Row
                if not db.execute(
                    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='actions'"
                ).fetchone():
                    return None
                row = db.execute(
                    "SELECT id,operation,state,created_at,result FROM actions "
                    "WHERE id=? AND scope=?",
                    (action_id, scope),
                ).fetchone()
            private_sidecars(self.path)
            if row is None:
                return None
            return _receipt.validate_python(
                {**dict(row), "result": json.loads(row["result"]) if row["result"] else None}
            )
        except (OSError, sqlite3.Error, ValueError):
            raise ChatError(
                "action_storage_error", "Saved request receipts could not be accessed."
            ) from None

    def list(self, scope: str) -> list[ActionReceipt]:
        if not self.path.exists():
            return []
        with self.connection() as db:
            rows = db.execute(
                "SELECT id,operation,state,created_at,result FROM actions "
                "WHERE scope=? ORDER BY rowid DESC LIMIT 30",
                (scope,),
            ).fetchall()
        return [
            _receipt.validate_python(
                {**dict(row), "result": json.loads(row["result"]) if row["result"] else None}
            )
            for row in rows
        ]
