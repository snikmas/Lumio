"""Bounded, private local lifecycle history for terminal chats."""

import json
import sqlite3
from contextlib import closing

from study_abroad.infrastructure.local_activity import bounded, safe_text
from study_abroad.infrastructure.private_files import private_file, private_sidecars
from study_abroad.infrastructure.provider_usage import COUNTERS, validated_usage


def retained_event(event):
    # No raw args/results, provider payloads, diagnostics or duplicate messages.
    strings = (
        "kind",
        "phase",
        "name",
        "provider",
        "model",
        "span",
        "parent",
        "turn",
        "scope",
        "status",
        "role",
        "message_id",
        "after_message_id",
        "label",
        "text",
        "code",
    )
    result = {
        key: safe_text(event[key], limit=6000 if key == "text" else 200)
        for key in strings
        if isinstance(event.get(key), str)
    }
    for key in ("elapsed", "duration", "count", "block", "leaf", "display", "pending"):
        if key in event:
            result[key] = bounded(event[key])
    usage = event.get("usage")
    if isinstance(usage, dict):
        if event.get("kind") == "turn" and "calls" in usage:
            result["usage"] = {
                "calls": usage["calls"],
                **{
                    name: {key: usage[name][key] for key in COUNTERS}
                    for name in ("totals", "coverage")
                },
            }
        else:
            result["usage"] = validated_usage(usage)
    return result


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
            db.execute(
                "INSERT INTO events(chat,payload) VALUES(?,?)",
                (chat, json.dumps(retained_event(event), allow_nan=False)),
            )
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
                retained_event(json.loads(row[0]))
                for row in db.execute(
                    "SELECT payload FROM events WHERE chat=? ORDER BY id", (chat,)
                )
            ]
