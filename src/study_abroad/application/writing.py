"""Private local writing revisions and transparent, deterministic structure feedback."""

import json
import re
import sqlite3
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from uuid import uuid4

from study_abroad.agent.chat import ChatError
from study_abroad.infrastructure.private_files import (
    private_directory,
    private_file,
    private_sidecars,
)


def normalization(text):
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return re.sub(r"\n{3,}", "\n\n", "\n".join(line.rstrip() for line in lines)).strip()


def local_feedback(text):
    paragraphs = [part for part in re.split(r"\n\s*\n", text.strip()) if part.strip()]
    words = len(re.findall(r"\b[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*\b", text))
    han = len(re.findall(r"[\u3400-\u9fff]", text))
    checks = []
    if len(paragraphs) < 2:
        checks.append(
            "目前只识别到一个段落。可考虑用段落区分动机、经历与项目契合；不会自动拆分句子。"
        )
    if re.search(r"\b(?:TODO|TBD)\b|待补充|待填写", text, flags=re.I):
        checks.append("检测到待补充标记。提交前请用你能确认的真实信息补充或删除这些标记。")
    if normalization(text) != text:
        checks.append(
            "存在首尾空白、行尾空格或连续空行；可在下方预览格式整理，不会增加经历或观点。"
        )
    return {
        "method": "local_structure_checks",
        "model_used": False,
        "cloud_processing": False,
        "counts": {"paragraphs": len(paragraphs), "english_words": words, "han_characters": han},
        "checks": checks,
        "review_prompts": [
            "动机：读者能否理解你为什么选择这条学习路径？这是一条自查问题，不是语义评分。",
            "经历：是否用具体行动、自己的贡献和可核实结果支持主要观点？请自行补充真实事例。",
            "契合与目标：是否解释这个项目与你的目标如何相连，以及你希望下一步做什么？",
        ],
        "limitations": (
            "仅提供本地计数、格式检查与结构自查问题；不判断事实、申请竞争力、语言质量或院校要求。"
            "没有默认作文长度要求。"
        ),
    }


class Writing:
    def __init__(self, workspace):
        self.path = workspace / "writing.sqlite3"

    @contextmanager
    def database(self, *, write=False):
        try:
            private_directory(self.path.parent)
            private_file(self.path)
            private_sidecars(self.path)
            with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA foreign_keys=ON")
                db.executescript("""
                    CREATE TABLE IF NOT EXISTS drafts (
                        id TEXT PRIMARY KEY, title TEXT NOT NULL, version INTEGER NOT NULL,
                        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                    CREATE TABLE IF NOT EXISTS revisions (
                        draft_id TEXT NOT NULL REFERENCES drafts(id), version INTEGER NOT NULL,
                        text TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL,
                        proposal_id TEXT, PRIMARY KEY(draft_id,version));
                    CREATE TABLE IF NOT EXISTS proposals (
                        id TEXT PRIMARY KEY, draft_id TEXT NOT NULL REFERENCES drafts(id),
                        base_version INTEGER NOT NULL, text TEXT NOT NULL, feedback TEXT NOT NULL,
                        status TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT);
                """)
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield db
            private_sidecars(self.path)
        except (OSError, sqlite3.Error, ValueError):
            raise ChatError(
                "writing_storage_error", "Writing records could not be accessed."
            ) from None

    @staticmethod
    def now():
        return datetime.now(UTC).isoformat()

    @staticmethod
    def text(value):
        if not isinstance(value, str) or not value.strip() or len(value) > 20000:
            raise ChatError(
                "invalid_writing", "Enter a nonempty draft of at most 20000 characters."
            )
        return value

    @staticmethod
    def row(db, identifier):
        row = db.execute("SELECT * FROM drafts WHERE id=?", (str(identifier),)).fetchone()
        if row is None:
            raise ChatError("writing_not_found", "This saved draft was not found.")
        return row

    def current(self, db, identifier, expected):
        row = self.row(db, identifier)
        if row["version"] != expected:
            raise ChatError(
                "writing_conflict",
                "The saved draft changed. Your editor was not saved; "
                "review the latest saved version before trying again.",
            )
        return row

    def listing(self, limit=20, offset=0):
        if not self.path.exists():
            return {"entries": [], "total_count": 0, "next_offset": None}
        with self.database() as db:
            total = db.execute("SELECT COUNT(*) FROM drafts").fetchone()[0]
            rows = db.execute(
                "SELECT id AS draft_id,title,version,updated_at FROM drafts "
                "ORDER BY updated_at DESC,id LIMIT ? OFFSET ?",
                (limit, offset),
            ).fetchall()
            return {
                "entries": [dict(row) for row in rows],
                "total_count": total,
                "next_offset": offset + limit if offset + limit < total else None,
            }

    def detail(self, identifier):
        with self.database() as db:
            return self.view(db, identifier)

    def view(self, db, identifier):
        draft = dict(self.row(db, identifier))
        draft["draft_id"] = draft.pop("id")
        draft["text"] = self.revision(db, identifier, draft["version"])["text"]
        draft["original"] = self.revision(db, identifier, 1)
        draft["versions"] = [
            dict(row)
            for row in db.execute(
                "SELECT version,kind,created_at,proposal_id FROM revisions WHERE draft_id=? "
                "ORDER BY version DESC",
                (str(identifier),),
            )
        ]
        proposal = db.execute(
            "SELECT * FROM proposals WHERE draft_id=? ORDER BY rowid DESC LIMIT 1",
            (str(identifier),),
        ).fetchone()
        if proposal:
            item = dict(proposal)
            item["proposal_id"] = item.pop("id")
            item["feedback"] = json.loads(item["feedback"])
            item["before"] = self.revision(db, identifier, item["base_version"])["text"]
            item["changed"] = item["before"] != item["text"]
            item["stale"] = (
                item["base_version"] != draft["version"] and item["status"] == "proposed"
            )
            draft["proposal"] = item
        else:
            draft["proposal"] = None
        return draft

    @staticmethod
    def revision(db, identifier, version):
        row = db.execute(
            "SELECT version,text,kind,created_at,proposal_id FROM revisions "
            "WHERE draft_id=? AND version=?",
            (str(identifier), version),
        ).fetchone()
        if row is None:
            raise ChatError("writing_version_not_found", "This draft version was not found.")
        return dict(row)

    def version(self, identifier, selector):
        with self.database() as db:
            draft = self.row(db, identifier)
            version = (
                1
                if selector == "original"
                else draft["version"]
                if selector == "current"
                else int(selector)
            )
            return self.revision(db, identifier, version)

    def create(self, title, text):
        text = self.text(text)
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
            raise ChatError("invalid_writing", "Choose a title of at most 120 characters.")
        identifier, now = str(uuid4()), self.now()
        with self.database(write=True) as db:
            db.execute(
                "INSERT INTO drafts VALUES(?,?,1,?,?)", (identifier, title.strip(), now, now)
            )
            db.execute(
                "INSERT INTO revisions VALUES(?,1,?,'original',?,NULL)", (identifier, text, now)
            )
            return self.view(db, identifier)

    def revise(self, identifier, text, expected):
        text = self.text(text)
        with self.database(write=True) as db:
            draft = self.current(db, identifier, expected)
            if text == self.revision(db, identifier, draft["version"])["text"]:
                raise ChatError("writing_no_changes", "The editor matches the saved draft.")
            self.add_revision(db, identifier, draft["version"] + 1, text, "manual", None)
            return self.view(db, identifier)

    def add_revision(self, db, identifier, version, text, kind, proposal):
        now = self.now()
        db.execute(
            "INSERT INTO revisions VALUES(?,?,?,?,?,?)",
            (str(identifier), version, text, kind, now, proposal),
        )
        db.execute(
            "UPDATE drafts SET version=?,updated_at=? WHERE id=?", (version, now, str(identifier))
        )

    def propose(self, identifier, expected):
        with self.database(write=True) as db:
            draft = self.current(db, identifier, expected)
            text = self.revision(db, identifier, draft["version"])["text"]
            db.execute(
                "INSERT INTO proposals VALUES(?,?,?,?,?,'proposed',?,NULL)",
                (
                    str(uuid4()),
                    str(identifier),
                    draft["version"],
                    normalization(text),
                    json.dumps(local_feedback(text), ensure_ascii=False),
                    self.now(),
                ),
            )
            return self.view(db, identifier)

    def decide(self, identifier, proposal_id, expected, decision):
        if decision not in {"accept", "reject"}:
            raise ChatError("invalid_writing", "Choose accept or reject explicitly.")
        with self.database(write=True) as db:
            draft = self.current(db, identifier, expected)
            proposal = db.execute(
                "SELECT * FROM proposals WHERE id=? AND draft_id=?",
                (str(proposal_id), str(identifier)),
            ).fetchone()
            if proposal is None or proposal["status"] != "proposed":
                raise ChatError("writing_proposal_conflict", "This proposal is no longer pending.")
            if decision == "accept":
                if proposal["base_version"] != draft["version"]:
                    raise ChatError(
                        "writing_conflict",
                        "This proposal was based on an older draft. "
                        "Request feedback for the current saved version first.",
                    )
                if proposal["text"] == self.revision(db, identifier, draft["version"])["text"]:
                    raise ChatError(
                        "writing_no_changes",
                        "No formatting edits were proposed; "
                        "use the self-review prompts and revise manually.",
                    )
                self.add_revision(
                    db,
                    identifier,
                    draft["version"] + 1,
                    proposal["text"],
                    "accepted",
                    str(proposal_id),
                )
            db.execute(
                "UPDATE proposals SET status=?,decided_at=? WHERE id=?",
                ("accepted" if decision == "accept" else "rejected", self.now(), str(proposal_id)),
            )
            return self.view(db, identifier)
