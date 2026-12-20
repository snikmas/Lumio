"""Private local writing revisions and transparent, deterministic structure feedback."""

import json
import re
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.application.writing_views import (
    WritingFeedback,
    WritingListing,
    WritingRevision,
    WritingSummary,
    WritingView,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.workflow import Opportunity
from study_abroad.domain.writing_brief import WritingBrief
from study_abroad.domain.writing_rich_text import RichText
from study_abroad.infrastructure.private_files import (
    private_directory,
    private_file,
    private_sidecars,
)


def normalization(text: str) -> str:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return re.sub(r"\n{3,}", "\n\n", "\n".join(line.rstrip() for line in lines)).strip()


def local_feedback(text: str, title: str = "") -> WritingFeedback:
    paragraphs = [part for part in re.split(r"\n\s*\n", text.strip()) if part.strip()]
    words = len(re.findall(r"\b[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*\b", text))
    han = len(re.findall(r"[\u3400-\u9fff]", text))
    checks = []
    inquiry = bool(
        re.search(
            r"\b(?:enquir(?:y|ies)|inquir(?:y|ies)|e-?mail)\b|咨询|询问|邮件|套磁", title, re.I
        )
        or re.match(
            r"\s*(?:dear\s+(?:professor|dr\.?|admissions)\b|[^，。\n]{1,12}(?:老师|教授)您好)",
            text,
            re.I,
        )
    )
    if len(paragraphs) < 2 and not inquiry:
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
            "收件人能否看出你想申请哪个项目、研究方向和入学批次？",
            "是否用一项具体经历说明你为什么联系这位老师或招生部门？",
            "对方能否直接回答你的问题，例如是否有名额、可申请哪些资助？",
        ]
        if inquiry
        else [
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
    def __init__(
        self, workspace: Path, *, resolve_opportunity: Callable[[UUID], Opportunity] | None = None
    ) -> None:
        self.resolve_opportunity = resolve_opportunity
        self.path = workspace / "writing.sqlite3"

    @contextmanager
    def database(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        try:
            private_directory(self.path.parent)
            private_file(self.path)
            private_sidecars(self.path)
            with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA foreign_keys=ON")
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                if not self.has_rich_text(db) or not self.has_brief(db):
                    if not write:
                        # Release the read snapshot before competing for the migration lock.
                        db.rollback()
                        db.execute("BEGIN IMMEDIATE")
                    self.initialize(db)
                yield db
            private_sidecars(self.path)
        except (OSError, sqlite3.Error, ValueError):
            raise ChatError(
                "writing_storage_error", "Writing records could not be accessed."
            ) from None

    @staticmethod
    def has_rich_text(db: sqlite3.Connection) -> bool:
        return any(
            column["name"] == "rich_text" for column in db.execute("PRAGMA table_info(revisions)")
        )

    @staticmethod
    def has_brief(db: sqlite3.Connection) -> bool:
        return any(
            column["name"] == "brief_version" for column in db.execute("PRAGMA table_info(drafts)")
        )

    def initialize(self, db: sqlite3.Connection) -> None:
        # All DDL runs within one write transaction, including the recheck after lock acquisition.
        db.execute("""
            CREATE TABLE IF NOT EXISTS drafts (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, version INTEGER NOT NULL,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL)
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS revisions (
                draft_id TEXT NOT NULL REFERENCES drafts(id), version INTEGER NOT NULL,
                text TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL,
                proposal_id TEXT, rich_text TEXT, PRIMARY KEY(draft_id,version))
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS proposals (
                id TEXT PRIMARY KEY, draft_id TEXT NOT NULL REFERENCES drafts(id),
                base_version INTEGER NOT NULL, text TEXT NOT NULL, feedback TEXT NOT NULL,
                status TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT)
        """)
        if not self.has_rich_text(db):
            db.execute("ALTER TABLE revisions ADD COLUMN rich_text TEXT")
        if not self.has_brief(db):
            db.execute("ALTER TABLE drafts ADD COLUMN brief TEXT")
            db.execute("ALTER TABLE drafts ADD COLUMN brief_version INTEGER NOT NULL DEFAULT 0")
        db.execute("""
            CREATE TABLE IF NOT EXISTS writing_briefs (
                draft_id TEXT NOT NULL REFERENCES drafts(id), version INTEGER NOT NULL,
                brief TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(draft_id,version))
        """)

    @staticmethod
    def now() -> str:
        return datetime.now(UTC).isoformat()

    @staticmethod
    def text(value: object, *, allow_empty: bool = False) -> str:
        if (
            not isinstance(value, str)
            or (not value.strip() and not allow_empty)
            or len(value) > 20000
        ):
            raise ChatError(
                "invalid_writing", "Enter a nonempty draft of at most 20000 characters."
            )
        return value

    @staticmethod
    def row(db: sqlite3.Connection, identifier: UUID | str) -> sqlite3.Row:
        row: sqlite3.Row | None = db.execute(
            "SELECT id,title,version,created_at,updated_at,brief,brief_version "
            "FROM drafts WHERE id=?",
            (str(identifier),),
        ).fetchone()
        if row is None:
            raise ChatError("writing_not_found", "This saved draft was not found.")
        return row

    def document(
        self, text: str, rich_text: RichText | JsonObject | None, *, allow_empty: bool = False
    ) -> tuple[str, RichText | None]:
        text = self.text(text, allow_empty=allow_empty)
        if rich_text is not None:
            try:
                rich_text = RichText.model_validate(rich_text)
            except ValueError:
                raise ChatError("invalid_writing", "Invalid rich text structure.") from None
            if rich_text.as_text() != text:
                raise ChatError("invalid_writing", "Draft text must match its rich text content.")
        return text, rich_text

    def current(self, db: sqlite3.Connection, identifier: UUID | str, expected: int) -> sqlite3.Row:
        row = self.row(db, identifier)
        if row["version"] != expected:
            raise ChatError(
                "writing_conflict",
                "The saved draft changed. Your editor was not saved; "
                "review the latest saved version before trying again.",
            )
        return row

    def listing(self, limit: int = 20, offset: int = 0) -> WritingListing:
        if not self.path.exists():
            return {"entries": [], "total_count": 0, "next_offset": None}
        with self.database() as db:
            total = db.execute("SELECT COUNT(*) FROM drafts").fetchone()[0]
            rows = db.execute(
                "SELECT id AS draft_id,title,version,updated_at,brief,brief_version FROM drafts "
                "ORDER BY updated_at DESC,id LIMIT ? OFFSET ?",
                (limit, offset),
            ).fetchall()
            return {
                "entries": [
                    TypeAdapter(WritingSummary).validate_python(
                        {**dict(row), "brief": json.loads(row["brief"]) if row["brief"] else None}
                    )
                    for row in rows
                ],
                "total_count": total,
                "next_offset": offset + limit if offset + limit < total else None,
            }

    def detail(self, identifier: UUID | str) -> WritingView:
        with self.database() as db:
            return self.view(db, identifier)

    def view(self, db: sqlite3.Connection, identifier: UUID | str) -> WritingView:
        draft = dict(self.row(db, identifier))
        draft["draft_id"] = draft.pop("id")
        draft["brief"] = json.loads(draft["brief"]) if draft["brief"] else None
        current = self.revision(db, identifier, draft["version"])
        draft["text"] = current["text"]
        draft["english_words"] = local_feedback(current["text"])["counts"]["english_words"]
        draft["rich_text"] = current["rich_text"]
        draft["original"] = current if draft["version"] == 1 else self.revision(db, identifier, 1)
        draft["versions"] = [
            dict(row)
            for row in db.execute(
                "SELECT version,kind,created_at,proposal_id FROM revisions WHERE draft_id=? "
                "ORDER BY version DESC",
                (str(identifier),),
            )
        ]
        proposal = db.execute(
            "SELECT id,draft_id,base_version,text,feedback,status,created_at,decided_at "
            "FROM proposals WHERE draft_id=? ORDER BY rowid DESC LIMIT 1",
            (str(identifier),),
        ).fetchone()
        if proposal:
            item = dict(proposal)
            item["proposal_id"] = item.pop("id")
            item["feedback"] = json.loads(item["feedback"])
            base = (
                current
                if item["base_version"] == draft["version"]
                else self.revision(db, identifier, item["base_version"])
            )
            item["before"] = base["text"]
            item["changed"] = item["before"] != item["text"]
            item["stale"] = (
                item["base_version"] != draft["version"] and item["status"] == "proposed"
            )
            draft["proposal"] = item
        else:
            draft["proposal"] = None
        return TypeAdapter(WritingView).validate_python(draft)

    @staticmethod
    def revision(db: sqlite3.Connection, identifier: UUID | str, version: int) -> WritingRevision:
        row = db.execute(
            "SELECT version,text,kind,created_at,proposal_id,rich_text FROM revisions "
            "WHERE draft_id=? AND version=?",
            (str(identifier), version),
        ).fetchone()
        if row is None:
            raise ChatError("writing_version_not_found", "This draft version was not found.")
        saved = dict(row)
        rich_text = (
            RichText.from_text(row["text"])
            if row["rich_text"] is None
            else RichText.model_validate_json(row["rich_text"])
        )
        if rich_text.as_text() != row["text"]:
            raise ChatError("writing_storage_error", "The saved draft text could not be matched.")
        saved["rich_text"] = rich_text.model_dump(exclude_unset=True)
        return TypeAdapter(WritingRevision).validate_python(saved)

    def version(self, identifier: UUID | str, selector: int | str) -> WritingRevision:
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

    def validate_brief(self, value: WritingBrief | JsonObject) -> WritingBrief:
        try:
            brief = WritingBrief.model_validate(value)
        except ValueError:
            raise ChatError(
                "invalid_writing", "Enter a valid writing target, prompt and limit."
            ) from None
        if brief.opportunity_id is not None:
            if self.resolve_opportunity is None:
                raise ChatError("invalid_writing", "Catalogue targets cannot be resolved.")
            item = self.resolve_opportunity(UUID(str(brief.opportunity_id)))
            brief = brief.model_copy(update={"kind": item.kind, "target_label": item.name[:200]})
        return brief

    @staticmethod
    def record_brief(
        db: sqlite3.Connection, identifier: UUID | str, brief: WritingBrief, version: int, now: str
    ) -> None:
        encoded = brief.model_dump_json(
            exclude={"limit_unit"} if brief.limit_unit is None else set()
        )
        db.execute(
            "INSERT INTO writing_briefs (draft_id,version,brief,created_at) VALUES(?,?,?,?)",
            (str(identifier), version, encoded, now),
        )
        db.execute(
            "UPDATE drafts SET brief=?,brief_version=?,updated_at=? WHERE id=?",
            (encoded, version, now, str(identifier)),
        )

    def update_brief(
        self, identifier: UUID | str, brief: WritingBrief | JsonObject, expected: int
    ) -> WritingView:
        brief = self.validate_brief(brief)
        with self.database(write=True) as db:
            row = self.row(db, identifier)
            if row["brief_version"] != expected:
                raise ChatError(
                    "writing_conflict",
                    "The saved prompt changed. Read the latest prompt before saving again.",
                )
            self.record_brief(db, identifier, brief, expected + 1, self.now())
            return self.view(db, identifier)

    def create(
        self,
        title: str,
        text: str,
        rich_text: RichText | JsonObject | None = None,
        brief: WritingBrief | JsonObject | None = None,
    ) -> WritingView:
        brief = self.validate_brief(brief) if brief is not None else None
        text, rich_text = self.document(text, rich_text, allow_empty=brief is not None)
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
            raise ChatError("invalid_writing", "Choose a title of at most 120 characters.")
        identifier, now = str(uuid4()), self.now()
        with self.database(write=True) as db:
            db.execute(
                "INSERT INTO drafts (id,title,version,created_at,updated_at) VALUES(?,?,1,?,?)",
                (identifier, title.strip(), now, now),
            )
            self.insert_revision(db, identifier, 1, text, rich_text, "original", now)
            if brief is not None:
                self.record_brief(db, identifier, brief, 1, now)
            return self.view(db, identifier)

    def revise(
        self,
        identifier: UUID | str,
        text: str,
        expected: int,
        rich_text: RichText | JsonObject | None = None,
        *,
        title: str | None = None,
    ) -> WritingView:
        text, rich_text = self.document(text, rich_text, allow_empty=True)
        if title is not None and not 1 <= len(title.strip()) <= 120:
            raise ChatError("invalid_writing", "Choose a title of at most 120 characters.")
        with self.database(write=True) as db:
            draft = self.current(db, identifier, expected)
            saved = self.revision(db, identifier, draft["version"])
            if not text.strip() and not draft["brief"]:
                raise ChatError("invalid_writing", "A blank draft needs a saved writing brief.")
            if (
                (title is None or title.strip() == draft["title"])
                and text == saved["text"]
                and (rich_text is None or rich_text == RichText.model_validate(saved["rich_text"]))
            ):
                raise ChatError("writing_no_changes", "The editor matches the saved draft.")
            self.add_revision(db, identifier, draft["version"] + 1, text, rich_text, "manual")
            if title is not None:
                db.execute("UPDATE drafts SET title=? WHERE id=?", (title.strip(), str(identifier)))
            return self.view(db, identifier)

    @staticmethod
    def insert_revision(
        db: sqlite3.Connection,
        identifier: UUID | str,
        version: int,
        text: str,
        rich_text: RichText | None,
        kind: str,
        now: str,
        proposal: str | None = None,
    ) -> None:
        db.execute(
            "INSERT INTO revisions (draft_id,version,text,kind,created_at,proposal_id,rich_text) "
            "VALUES(?,?,?,?,?,?,?)",
            (
                str(identifier),
                version,
                text,
                kind,
                now,
                proposal,
                rich_text.model_dump_json(exclude_unset=True) if rich_text is not None else None,
            ),
        )

    def add_revision(
        self,
        db: sqlite3.Connection,
        identifier: UUID | str,
        version: int,
        text: str,
        rich_text: RichText | None,
        kind: str,
        proposal: str | None = None,
    ) -> None:
        now = self.now()
        self.insert_revision(db, identifier, version, text, rich_text, kind, now, proposal)
        db.execute(
            "UPDATE drafts SET version=?,updated_at=? WHERE id=?", (version, now, str(identifier))
        )

    def propose(self, identifier: UUID | str, expected: int) -> WritingView:
        with self.database(write=True) as db:
            draft = self.current(db, identifier, expected)
            text = self.revision(db, identifier, draft["version"])["text"]
            db.execute(
                "INSERT INTO proposals (id,draft_id,base_version,text,feedback,status,created_at,"
                "decided_at) VALUES(?,?,?,?,?,'proposed',?,NULL)",
                (
                    str(uuid4()),
                    str(identifier),
                    draft["version"],
                    normalization(text),
                    json.dumps(local_feedback(text, draft["title"]), ensure_ascii=False),
                    self.now(),
                ),
            )
            return self.view(db, identifier)

    def decide(
        self, identifier: UUID | str, proposal_id: UUID | str, expected: int, decision: str
    ) -> WritingView:
        if decision not in {"accept", "reject"}:
            raise ChatError("invalid_writing", "Choose accept or reject explicitly.")
        with self.database(write=True) as db:
            draft = self.current(db, identifier, expected)
            proposal = db.execute(
                "SELECT base_version,text,status FROM proposals WHERE id=? AND draft_id=?",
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
                saved = self.revision(db, identifier, draft["version"])
                if proposal["text"] == saved["text"]:
                    raise ChatError(
                        "writing_no_changes",
                        "No formatting edits were proposed; "
                        "use the self-review prompts and revise manually.",
                    )
                rich_text = RichText.model_validate(saved["rich_text"]).normalized()
                if rich_text.as_text() != proposal["text"]:
                    raise ChatError(
                        "writing_storage_error", "The proposed text could not be matched."
                    )
                self.add_revision(
                    db,
                    identifier,
                    draft["version"] + 1,
                    proposal["text"],
                    rich_text,
                    "accepted",
                    str(proposal_id),
                )
            db.execute(
                "UPDATE proposals SET status=?,decided_at=? WHERE id=?",
                ("accepted" if decision == "accept" else "rejected", self.now(), str(proposal_id)),
            )
            return self.view(db, identifier)
