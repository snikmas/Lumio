"""Bounded, private local lifecycle history for terminal chats."""

import json
import sqlite3
from contextlib import closing

from study_abroad.infrastructure.private_files import private_file, private_sidecars


class ActivityHistory:
    def __init__(self, runtime):
        self.path = runtime.store.directory / "terminal-activity.sqlite3"

    def _open(self):
        private_file(self.path)
        db = sqlite3.connect(self.path, timeout=5)
        db.execute(
            "CREATE TABLE IF NOT EXISTS events "
            "(id INTEGER PRIMARY KEY, chat TEXT NOT NULL, payload TEXT NOT NULL)"
        )
        private_sidecars(self.path)
        return db

    def append(self, chat, event):
        with closing(self._open()) as db, db:
            db.execute("INSERT INTO events(chat,payload) VALUES(?,?)", (chat, json.dumps(event)))
            db.execute(
                "DELETE FROM events WHERE chat=? AND id NOT IN "
                "(SELECT id FROM events WHERE chat=? ORDER BY id DESC LIMIT 200)",
                (chat, chat),
            )
        private_sidecars(self.path)

    def read(self, chat):
        if not self.path.exists():
            return []
        with closing(self._open()) as db:
            return [
                json.loads(row[0])
                for row in db.execute(
                    "SELECT payload FROM events WHERE chat=? ORDER BY id", (chat,)
                )
            ]
