"""Durable HTTP replay receipts; uncertain work is never automatically dispatched again."""

import fcntl
import hashlib
import json
import sqlite3
from contextlib import closing, contextmanager

from study_abroad.agent.chat import ChatError
from study_abroad.infrastructure.private_files import private_directory, private_file


class BrowserActions:
    def __init__(self, workspace):
        self.path = workspace / "browser-actions.sqlite3"

    @contextmanager
    def connection(self):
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

    def perform(self, action_id, scope, operation, payload, execute):
        with self.claim(action_id):
            return self._perform(action_id, scope, operation, payload, execute)

    @contextmanager
    def claim(self, action_id):
        directory = private_directory(self.path.parent / ".browser-action-locks")
        path = private_file(directory / (hashlib.sha256(action_id.encode()).hexdigest() + ".lock"))
        with path.open("r+b") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ChatError(
                    "outcome_unknown", "This request is still executing; inspect its saved state."
                ) from None
            try:
                yield
            finally:
                fcntl.flock(lock, fcntl.LOCK_UN)

    def interrupt_abandoned(self, scope):
        """Explicit stop can settle unowned intents without replaying their work."""
        if not self.path.exists():
            return
        with self.connection() as db:
            identifiers = [
                row[0]
                for row in db.execute(
                    "SELECT id FROM actions WHERE scope=? AND state='pending'", (scope,)
                )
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

    def _perform(self, action_id, scope, operation, payload, execute):
        digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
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
                if old["state"] == "pending":
                    raise ChatError(
                        "outcome_unknown",
                        "Action is running or was interrupted. "
                        "Inspect saved work; this request was not dispatched again.",
                    )
                return json.loads(old["result"])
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

    def list(self, scope):
        if not self.path.exists():
            return []
        with self.connection() as db:
            rows = db.execute(
                "SELECT id,operation,state,created_at,result FROM actions "
                "WHERE scope=? ORDER BY rowid DESC LIMIT 30",
                (scope,),
            ).fetchall()
        return [
            {**dict(row), "result": json.loads(row["result"]) if row["result"] else None}
            for row in rows
        ]
