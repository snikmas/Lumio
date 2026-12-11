"""Bounded, private local lifecycle history for terminal chats."""

import json
import sqlite3
from collections.abc import Mapping
from contextlib import closing

from pydantic import TypeAdapter

from study_abroad.agent.contracts import JsonObject
from study_abroad.application.sessions import ChatSessions
from study_abroad.clients.terminal.contracts import ActivityEvent, UsageSnapshot
from study_abroad.infrastructure.local_activity import bounded, safe_text
from study_abroad.infrastructure.private_files import private_file, private_sidecars
from study_abroad.infrastructure.provider_usage import COUNTERS, validated_usage


def retained_event(event: Mapping[str, object]) -> ActivityEvent:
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
    result: JsonObject = {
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
            snapshot = TypeAdapter(UsageSnapshot).validate_python(usage)
            result["usage"] = {
                "calls": snapshot["calls"],
                "totals": {key: snapshot["totals"][key] for key in COUNTERS},
                "coverage": {key: snapshot["coverage"][key] for key in COUNTERS},
            }
        else:
            result["usage"] = {key: value for key, value in validated_usage(usage).items()}
    return TypeAdapter(ActivityEvent).validate_python(result)


class ActivityHistory:
    def __init__(self, runtime: ChatSessions) -> None:
        self.path = runtime.store.directory / "terminal-activity.sqlite3"

    def _open(self) -> sqlite3.Connection:
        private_file(self.path)
        db = sqlite3.connect(self.path, timeout=5)
        db.execute(
            "CREATE TABLE IF NOT EXISTS events "
            "(id INTEGER PRIMARY KEY, chat TEXT NOT NULL, payload TEXT NOT NULL)"
        )
        private_sidecars(self.path)
        return db

    def append(self, chat: str, event: ActivityEvent) -> None:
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

    def read(self, chat: str) -> list[ActivityEvent]:
        if not self.path.exists():
            return []
        with closing(self._open()) as db:
            return [
                retained_event(json.loads(row[0]))
                for row in db.execute(
                    "SELECT payload FROM events WHERE chat=? ORDER BY id", (chat,)
                )
            ]
