"""Exercise local store reopening against disposable archive copies only."""

import json
import shutil
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

from langgraph.checkpoint.sqlite import SqliteSaver
from pydantic import TypeAdapter, ValidationError

from study_abroad.agent.chat import ChatError
from study_abroad.application.ai_settings import SettingsDefault
from study_abroad.application.assessments import Assessments
from study_abroad.application.writing import Writing
from study_abroad.clients.terminal.activity import retained_event
from study_abroad.domain.json_data import json_object
from study_abroad.infrastructure.browser_actions import BrowserActions
from study_abroad.infrastructure.persistence.sessions import SessionStore

# Fields queried by each supported reader, including fields introduced by local migrations.
SCHEMAS: dict[str, dict[str, set[str]]] = {
    "browser-actions.sqlite3": {
        "actions": {"id", "scope", "operation", "fingerprint", "state", "result", "created_at"}
    },
    "ai-settings.sqlite3": {"defaults": {"id", "route", "version"}},
    "writing.sqlite3": {
        "drafts": {"id", "title", "version", "created_at", "updated_at", "brief", "brief_version"},
        "revisions": {
            "draft_id",
            "version",
            "text",
            "kind",
            "created_at",
            "proposal_id",
            "rich_text",
        },
        "proposals": {
            "id",
            "draft_id",
            "base_version",
            "text",
            "feedback",
            "status",
            "created_at",
            "decided_at",
        },
        "writing_briefs": {"draft_id", "version", "brief", "created_at"},
    },
    "assessments.sqlite3": {
        "assessments": {"id", "kind", "draft_id", "status", "created_at", "record"}
    },
    "chats/sessions.sqlite3": {
        "chat_sessions": {
            "session_id",
            "title",
            "route",
            "policy",
            "cloud_consent",
            "created_at",
            "updated_at",
            "status",
            "error_code",
            "stop_requested",
            "consent_revision",
            "reservation",
            "turn_stop_requested",
            "title_source",
        }
    },
    "chats/terminal-activity.sqlite3": {"events": {"id", "chat", "payload"}},
    "chats/checkpoints.sqlite3": {
        "checkpoints": {
            "thread_id",
            "checkpoint_ns",
            "checkpoint_id",
            "parent_checkpoint_id",
            "type",
            "checkpoint",
            "metadata",
        },
        "writes": {
            "thread_id",
            "checkpoint_ns",
            "checkpoint_id",
            "task_id",
            "task_path",
            "idx",
            "channel",
            "type",
            "value",
        },
    },
}
SCHEMAS["preparation-checkpoints.sqlite3"] = SCHEMAS["chats/checkpoints.sqlite3"]


def validate_store(path: Path, name: str) -> None:
    """Never migrate, repair, or create sidecars alongside the original snapshot."""
    with tempfile.TemporaryDirectory(prefix="lumio-validate-store-") as directory:
        workspace = Path(directory)
        copied = workspace / name
        copied.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, copied)
        try:
            with closing(sqlite3.connect(copied)) as db:
                version = db.execute("PRAGMA user_version").fetchone()[0]
                supported = (0, 1, 2, 3, 4) if name == "chats/sessions.sqlite3" else (0,)
                if version not in supported:
                    raise ValueError("The saved store version is unsupported.")
            _reopen(workspace, copied, name)
            with closing(sqlite3.connect(copied)) as db:
                for table, required in SCHEMAS[name].items():
                    columns = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
                    if not required <= columns:
                        raise ValueError("The saved store does not support its reader contract.")
        except (ChatError, ValidationError):
            raise ValueError("The saved store cannot be reopened safely.") from None


def _reopen(workspace: Path, copied: Path, name: str) -> None:
    if name == "chats/sessions.sqlite3":
        sessions = SessionStore(copied.parent)
        sessions.list(limit=None)
        with sessions.connection() as db:
            identifiers = [row[0] for row in db.execute("SELECT session_id FROM chat_sessions")]
        for identifier in identifiers:
            sessions.get(identifier)
    elif name == "writing.sqlite3":
        writing = Writing(workspace)
        for entry in writing.listing(limit=-1)["entries"]:
            writing.detail(entry["draft_id"])
        with writing.database() as db:
            revisions = db.execute("SELECT draft_id,version FROM revisions").fetchall()
            for row in revisions:
                writing.revision(db, row["draft_id"], row["version"])
    elif name == "browser-actions.sqlite3":
        actions = BrowserActions(workspace)
        with actions.connection() as db:
            requests = db.execute("SELECT id,scope FROM actions").fetchall()
        for identifier, scope in requests:
            actions.lookup(identifier, scope)
    elif name in {"chats/checkpoints.sqlite3", "preparation-checkpoints.sqlite3"}:
        # Exercise the installed adapter's migrations without deserializing arbitrary
        # checkpoint objects during archive validation. Its SQL columns are checked above.
        with SqliteSaver.from_conn_string(str(copied)) as saver:
            saver.setup()
        with closing(sqlite3.connect(copied)) as db:
            for row in db.execute("SELECT metadata FROM checkpoints WHERE metadata IS NOT NULL"):
                json_object(json.loads(row[0]))
    else:
        with closing(sqlite3.connect(copied)) as db:
            db.row_factory = sqlite3.Row
            if name == "ai-settings.sqlite3":
                for row in db.execute("SELECT version,route FROM defaults"):
                    TypeAdapter(SettingsDefault).validate_python(dict(row))
            elif name == "assessments.sqlite3":
                for row in db.execute("SELECT id FROM assessments"):
                    Assessments.row(db, row["id"])
            elif name == "chats/terminal-activity.sqlite3":
                for row in db.execute("SELECT payload FROM events ORDER BY id"):
                    retained_event(json_object(json.loads(row["payload"])))
